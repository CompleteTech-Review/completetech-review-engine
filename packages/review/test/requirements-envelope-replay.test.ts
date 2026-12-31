import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type {
  SharedPrContextArtifact,
  SharedPrContextArtifactRepository,
  SharedPrContextRunBinding,
} from '../src/shared-pr-context-artifact.js';
import type {
  TrustedSharedContextReader,
  TrustedSharedContextRequirementsLoader,
} from '../src/shared-pr-context-consumer.js';

const DOMAIN = 'ctr-shared-pr-context-v1\n';
const id = '00000000-0000-0000-0000-000000000011';
const headSha = 'c'.repeat(40);
const binding: SharedPrContextRunBinding = {
  tenantId: id,
  runId: id,
  snapshotId: id,
  repositoryId: id,
  pullNumber: 42,
  headSha,
  app: 'review',
  installationId: id,
  githubAppId: 10,
  githubInstallationId: 20,
  githubRepositoryId: 30,
  owner: 'owner',
  repo: 'repo',
};

const sectionBinding = {
  formatVersion: 1 as const,
  tenantId: binding.tenantId,
  runId: binding.runId,
  snapshotId: binding.snapshotId,
  headSha: binding.headSha,
};

function makeAdmittedFile(filename: string, status: 'added' | 'modified', content: string) {
  const bytes = Buffer.from(content, 'utf8');
  const lines = content.split('\n').length - (content.endsWith('\n') ? 1 : 0);
  return {
    filename,
    status,
    sha: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),
    additions: lines,
    deletions: 0,
    changes: lines,
    content,
  };
}

function makeCapture() {
  // Files are strictly sorted by filename to satisfy canonical v1 capture validation.
  const files = [
    makeAdmittedFile(
      'src/alpha.ts',
      'added',
      'export function computeTotal(amount: number): number {\n  return amount;\n}\n',
    ),
    makeAdmittedFile(
      'src/beta.ts',
      'modified',
      'export interface ReviewNote {\n  title: string;\n}\nexport const defaultRate = 2;\n',
    ),
  ];
  const diff = [
    'diff --git a/src/alpha.ts b/src/alpha.ts',
    '+++ b/src/alpha.ts',
    '+export function computeTotal(amount: number): number { return amount; }',
    'diff --git a/src/beta.ts b/src/beta.ts',
    '+++ b/src/beta.ts',
    '+export const defaultRate = 2;',
    '',
  ].join('\n');
  const document = JSON.stringify({
    schemaVersion: 1,
    app: binding.app,
    installationId: binding.githubInstallationId,
    repositoryId: binding.githubRepositoryId,
    owner: binding.owner,
    repo: binding.repo,
    pullNumber: binding.pullNumber,
    headSha: binding.headSha,
    baseSha: binding.headSha,
    mergeBaseSha: binding.headSha,
    files,
    diff,
  });
  return {
    tenantId: binding.tenantId,
    runId: binding.runId,
    snapshotId: binding.snapshotId,
    repositoryId: binding.repositoryId,
    pullNumber: binding.pullNumber,
    headSha: binding.headSha,
    app: binding.app,
    installationId: binding.installationId,
    githubAppId: binding.githubAppId,
    document,
    contentHash: createHash('sha256').update(document, 'utf8').digest('hex'),
  };
}

const admittedCapture = makeCapture();
const baseRequest = {
  tenantId: binding.tenantId,
  runId: binding.runId,
  expectedHeadSha: binding.headSha,
  budgetBytes: 4 * 1024 * 1024,
};

function makeRequirementsItems(extraPadding = '') {
  // Supplied out of ID order to confirm canonical ID sorting in the v1 encoding.
  // Contains 2-byte (é), 3-byte (要件), and 4-byte (🔒) UTF-8 sequences plus JSON escapes.
  return [
    {
      id: 'REQ-B',
      text: `Verify "quoted" paths\\names and tabs\tplus line breaks\nfor café 要件 🔒${extraPadding}`,
    },
    {
      id: 'REQ-A',
      text: 'Preserve "escaped\\text"\nwith multibyte markers: naïve 境界 ✅',
    },
  ];
}

function makePinnedRequirementsSection(items: Array<{ id: string; text: string }>) {
  const canonical = [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    ...sectionBinding,
    status: 'complete' as const,
    sourceId: 'pinned-requirements-fixture-v1',
    sourceDigest: createHash('sha256').update(JSON.stringify(canonical), 'utf8').digest('hex'),
    items,
  };
}

function makeTrackingRepository() {
  let stored: SharedPrContextArtifact | undefined;
  let getOrCreateCalls = 0;
  let createCalls = 0;
  const repo: SharedPrContextArtifactRepository = {
    async getOrCreate(_key, create) {
      getOrCreateCalls += 1;
      if (stored) return stored;
      createCalls += 1;
      const created = await create();
      stored = created;
      return created;
    },
  };
  return {
    repo,
    hasStored: () => stored !== undefined,
    getOrCreateCalls: () => getOrCreateCalls,
    createCalls: () => createCalls,
  };
}

function makeReader(): {
  reader: TrustedSharedContextReader;
  readSpy: ReturnType<typeof vi.fn<TrustedSharedContextReader['read']>>;
} {
  const readSpy = vi.fn<TrustedSharedContextReader['read']>(async () => ({
    binding,
    capture: admittedCapture,
  }));
  return { reader: { read: readSpy }, readSpy };
}

function parseEnvelope(encodedContext: string) {
  expect(encodedContext.startsWith(DOMAIN)).toBe(true);
  return JSON.parse(encodedContext.slice(DOMAIN.length)) as {
    formatVersion: number;
    captureContentHash: string;
    diff: string;
    headFiles: Array<{ filename: string; status: string; availability: string; content: string }>;
    auxiliary: {
      symbols: {
        status: string;
        sourceDigest: string;
        items: Array<{
          id: string;
          file: string;
          label: string;
          startLine: number;
          endLine: number;
        }>;
      };
      requirements: {
        status: string;
        sourceId: string;
        sourceDigest: string;
        items: Array<{ id: string; text: string }>;
      };
      evidence: {
        status: string;
      };
    };
  };
}

describe('linked requirements and envelope byte limit replay', () => {
  it('enforces the exact v1 byte limit across admitted files, symbols, and multibyte requirements', async () => {
    // Use the built entry point so observeSymbolFile executes its real owned Node worker.
    const { consumeSharedPrContext } = await import('../dist/shared-pr-context-consumer.js');

    const exactItems = makeRequirementsItems();
    const exactSection = makePinnedRequirementsSection(exactItems);

    const measureReader = makeReader();
    const measureRepo = makeTrackingRepository();
    const measureLoader: TrustedSharedContextRequirementsLoader = {
      load: vi.fn(async () => exactSection),
    };

    const baseline = await consumeSharedPrContext(
      measureReader.reader,
      measureRepo.repo,
      baseRequest,
      undefined,
      measureLoader,
    );

    const actualBytes = Buffer.byteLength(baseline.encodedContext, 'utf8');
    expect(baseline.byteLength).toBe(actualBytes);
    // Multibyte UTF-8 text guarantees encoded byte length exceeds UTF-16 code unit length.
    expect(actualBytes).toBeGreaterThan(baseline.encodedContext.length);
    expect(baseline.contextHash).toBe(
      createHash('sha256').update(baseline.encodedContext, 'utf8').digest('hex'),
    );

    const payload = parseEnvelope(baseline.encodedContext);
    expect(payload.formatVersion).toBe(1);
    expect(payload.captureContentHash).toBe(admittedCapture.contentHash);
    expect(payload.headFiles.map((file) => file.filename)).toEqual(['src/alpha.ts', 'src/beta.ts']);
    expect(payload.auxiliary.symbols.status).toBe('partial');
    expect(payload.auxiliary.symbols.sourceDigest).toBe(admittedCapture.contentHash);
    const observedSymbols = payload.auxiliary.symbols.items
      .map(({ file, label, startLine, endLine }) => ({ file, label, startLine, endLine }))
      .sort((a, b) =>
        a.file === b.file ? a.startLine - b.startLine : a.file.localeCompare(b.file),
      );
    expect(observedSymbols).toEqual([
      { file: 'src/alpha.ts', label: 'computeTotal', startLine: 1, endLine: 3 },
      { file: 'src/beta.ts', label: 'ReviewNote', startLine: 1, endLine: 3 },
      { file: 'src/beta.ts', label: 'defaultRate', startLine: 4, endLine: 4 },
    ]);
    expect(payload.auxiliary.requirements).toEqual({
      ...sectionBinding,
      status: 'complete',
      sourceId: exactSection.sourceId,
      sourceDigest: exactSection.sourceDigest,
      items: [exactItems[1], exactItems[0]],
    });
    expect(payload.auxiliary.evidence).toEqual({ ...sectionBinding, status: 'unknown' });

    // Confirm an exact-fit request commits identical bytes and digest.
    const exactReader = makeReader();
    const exactRepo = makeTrackingRepository();
    const exactLoader = { load: vi.fn(async () => exactSection) };
    const exactArtifact = await consumeSharedPrContext(
      exactReader.reader,
      exactRepo.repo,
      { ...baseRequest, budgetBytes: actualBytes },
      undefined,
      exactLoader,
    );
    expect(exactArtifact).toEqual(baseline);
    expect(exactRepo.hasStored()).toBe(true);
    expect(exactLoader.load).toHaveBeenCalledTimes(1);

    // One encoded byte over the shared limit fails with no partial commit.
    // Retry with corrected input (1 ASCII byte shorter) at the same fixed budget.
    const oversizedSection = makePinnedRequirementsSection(makeRequirementsItems('x'));
    const retryReader = makeReader();
    const retryRepo = makeTrackingRepository();
    const retryLoader: TrustedSharedContextRequirementsLoader = {
      load: vi
        .fn<TrustedSharedContextRequirementsLoader['load']>()
        .mockResolvedValueOnce(oversizedSection)
        .mockResolvedValueOnce(exactSection),
    };

    const fixedBudgetRequest = { ...baseRequest, budgetBytes: actualBytes };
    await expect(
      consumeSharedPrContext(
        retryReader.reader,
        retryRepo.repo,
        fixedBudgetRequest,
        undefined,
        retryLoader,
      ),
    ).rejects.toMatchObject({ reason: 'budget_exceeded' });
    expect(retryRepo.hasStored()).toBe(false);
    expect(retryRepo.createCalls()).toBe(1);
    expect(retryLoader.load).toHaveBeenCalledTimes(1);

    // Retry succeeds with corrected input and commits the exact digest and bytes.
    const committed = await consumeSharedPrContext(
      retryReader.reader,
      retryRepo.repo,
      fixedBudgetRequest,
      undefined,
      retryLoader,
    );
    expect(committed).toEqual(baseline);
    expect(retryRepo.hasStored()).toBe(true);
    expect(retryRepo.createCalls()).toBe(2);
    expect(retryLoader.load).toHaveBeenCalledTimes(2);

    // Replay returns the committed digest and bytes without a second requirements source read.
    const replayed = await consumeSharedPrContext(
      retryReader.reader,
      retryRepo.repo,
      fixedBudgetRequest,
      undefined,
      retryLoader,
    );
    expect(replayed).toEqual(committed);
    expect(retryReader.readSpy).toHaveBeenCalledTimes(3);
    expect(retryLoader.load).toHaveBeenCalledTimes(2);
    expect(retryRepo.getOrCreateCalls()).toBe(3);

    // Revoking capture access blocks reuse before touching the repository or loader.
    const revoked = new Error('capture access revoked');
    retryReader.readSpy.mockRejectedValueOnce(revoked);
    await expect(
      consumeSharedPrContext(
        retryReader.reader,
        retryRepo.repo,
        fixedBudgetRequest,
        undefined,
        retryLoader,
      ),
    ).rejects.toBe(revoked);
    expect(retryReader.readSpy).toHaveBeenCalledTimes(4);
    expect(retryLoader.load).toHaveBeenCalledTimes(2);
    expect(retryRepo.getOrCreateCalls()).toBe(3);

    // Restoring capture access still returns the same committed bytes without reloading.
    const restored = await consumeSharedPrContext(
      retryReader.reader,
      retryRepo.repo,
      fixedBudgetRequest,
      undefined,
      retryLoader,
    );
    expect(restored).toEqual(committed);
    expect(retryReader.readSpy).toHaveBeenCalledTimes(5);
    expect(retryLoader.load).toHaveBeenCalledTimes(2);
    expect(retryRepo.getOrCreateCalls()).toBe(4);
  }, 30_000);
});
