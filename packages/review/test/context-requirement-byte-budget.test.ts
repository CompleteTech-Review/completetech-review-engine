import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type {
  SharedPrContextArtifact,
  SharedPrContextArtifactRepository,
  SharedPrContextRunBinding,
} from '../src/shared-pr-context-artifact.js';
import {
  consumeSharedPrContext,
  type TrustedSharedContextReader,
  type TrustedSharedContextRequirementsLoader,
} from '../src/shared-pr-context-consumer.js';

const DOMAIN = 'ctr-shared-pr-context-v1\n';
const DEFAULT_BUDGET_BYTES = 4 * 1024 * 1024;
const MAX_ITEM_ID_BYTES = 256;
const MAX_ITEM_TEXT_BYTES = 16_384;
const MAX_ITEMS = 1000;

const TENANT_ID = '00000000-0000-0000-0000-000000000010';
const SNAPSHOT_ID = '00000000-0000-0000-0000-000000000020';
const REPOSITORY_ID = '00000000-0000-0000-0000-000000000030';
const INSTALLATION_ID = '00000000-0000-0000-0000-000000000040';
const HEAD_SHA = 'a'.repeat(40);
const SOURCE_ID = 'synthetic-linked-requirements-budget-v1';

type RequirementItem = { id: string; text: string };

const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

const utf8Bytes = (value: string): number => Buffer.byteLength(value, 'utf8');

function padToExactUtf8Bytes(prefix: string, targetBytes: number): string {
  const remaining = targetBytes - utf8Bytes(prefix);
  if (remaining < 0) throw new Error(`Prefix exceeds target ${targetBytes} UTF-8 bytes`);
  return prefix + 'x'.repeat(remaining);
}

function makeBinding(runId: string): SharedPrContextRunBinding {
  return {
    tenantId: TENANT_ID,
    runId,
    snapshotId: SNAPSHOT_ID,
    repositoryId: REPOSITORY_ID,
    pullNumber: 42,
    headSha: HEAD_SHA,
    app: 'review',
    installationId: INSTALLATION_ID,
    githubAppId: 1,
    githubInstallationId: 2,
    githubRepositoryId: 3,
    owner: 'owner',
    repo: 'repo',
  };
}

function makeDocument(): string {
  return JSON.stringify({
    schemaVersion: 1,
    app: 'review',
    installationId: 2,
    repositoryId: 3,
    owner: 'owner',
    repo: 'repo',
    pullNumber: 42,
    headSha: HEAD_SHA,
    baseSha: HEAD_SHA,
    mergeBaseSha: HEAD_SHA,
    files: [],
    diff: '',
  });
}

function makeReader(binding: SharedPrContextRunBinding): {
  reader: TrustedSharedContextReader;
  readSpy: ReturnType<typeof vi.fn>;
  captureContentHash: string;
} {
  const document = makeDocument();
  const contentHash = sha256(document);
  const {
    githubInstallationId: _i,
    githubRepositoryId: _r,
    owner: _o,
    repo: _p,
    ...captureBinding
  } = binding;
  const readSpy = vi.fn(async () => ({
    binding,
    capture: { ...captureBinding, document, contentHash },
  }));
  return {
    reader: { read: readSpy },
    readSpy,
    captureContentHash: contentHash,
  };
}

function makeRecordingRepository() {
  const stored = new Map<string, SharedPrContextArtifact>();
  const createAttempts = new Map<string, number>();
  const createdKeys: string[] = [];

  const keyOf = (key: Readonly<{ tenantId: string; runId: string }>) =>
    `${key.tenantId}:${key.runId}`;

  const repository: SharedPrContextArtifactRepository = {
    async getOrCreate(key, create) {
      const id = keyOf(key);
      const existing = stored.get(id);
      if (existing) return existing;
      createAttempts.set(id, (createAttempts.get(id) ?? 0) + 1);
      const artifact = await create();
      stored.set(id, artifact);
      createdKeys.push(id);
      return artifact;
    },
  };

  return {
    repository,
    has(tenantId: string, runId: string): boolean {
      return stored.has(`${tenantId}:${runId}`);
    },
    get(tenantId: string, runId: string): SharedPrContextArtifact | undefined {
      return stored.get(`${tenantId}:${runId}`);
    },
    attempts(tenantId: string, runId: string): number {
      return createAttempts.get(`${tenantId}:${runId}`) ?? 0;
    },
    createdCount(): number {
      return createdKeys.length;
    },
  };
}

function makeSectionBinding(binding: SharedPrContextRunBinding) {
  return {
    formatVersion: 1 as const,
    tenantId: binding.tenantId,
    runId: binding.runId,
    snapshotId: binding.snapshotId,
    headSha: binding.headSha,
  };
}

function makeLoader(
  items: readonly RequirementItem[],
  sourceDigest: string,
): {
  loader: TrustedSharedContextRequirementsLoader;
  loadSpy: ReturnType<typeof vi.fn>;
} {
  const loadSpy = vi.fn(
    async (
      receivedBinding: Readonly<{
        tenantId: string;
        runId: string;
        snapshotId: string;
        headSha: string;
      }>,
    ) => ({
      formatVersion: 1,
      status: 'complete',
      tenantId: receivedBinding.tenantId,
      runId: receivedBinding.runId,
      snapshotId: receivedBinding.snapshotId,
      headSha: receivedBinding.headSha,
      sourceId: SOURCE_ID,
      sourceDigest,
      items: items.map((item) => ({ id: item.id, text: item.text })),
    }),
  );
  return { loader: { load: loadSpy }, loadSpy };
}

function sortById(items: readonly RequirementItem[]): RequirementItem[] {
  return [...items].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function assertStoredArtifact(
  artifact: SharedPrContextArtifact,
  binding: SharedPrContextRunBinding,
  captureContentHash: string,
  expectedItems: readonly RequirementItem[],
  expectedSourceDigest: string,
) {
  expect(artifact.formatVersion).toBe(1);
  expect(artifact.encodedContext.startsWith(DOMAIN)).toBe(true);

  const computedBytes = utf8Bytes(artifact.encodedContext);
  expect(artifact.byteLength).toBe(computedBytes);
  expect(artifact.contextHash).toBe(sha256(artifact.encodedContext));

  const body = JSON.parse(artifact.encodedContext.slice(DOMAIN.length)) as {
    formatVersion: number;
    binding: SharedPrContextRunBinding;
    captureContentHash: string;
    auxiliary: {
      symbols: { status: string; sourceId: string; sourceDigest: string; items: unknown[] };
      requirements: {
        formatVersion: number;
        status: string;
        tenantId: string;
        runId: string;
        snapshotId: string;
        headSha: string;
        sourceId: string;
        sourceDigest: string;
        items: RequirementItem[];
      };
      evidence: {
        formatVersion: number;
        status: string;
        tenantId: string;
        runId: string;
        snapshotId: string;
        headSha: string;
      };
    };
  };

  expect(body.formatVersion).toBe(1);
  expect(body.binding).toEqual(binding);
  expect(body.captureContentHash).toBe(captureContentHash);

  expect(body.auxiliary.requirements).toEqual({
    ...makeSectionBinding(binding),
    status: 'complete',
    sourceId: SOURCE_ID,
    sourceDigest: expectedSourceDigest,
    items: sortById(expectedItems),
  });
  expect(body.auxiliary.symbols).toEqual({
    ...makeSectionBinding(binding),
    status: 'partial',
    sourceId: 'typescript-top-level-head-files-v1',
    sourceDigest: captureContentHash,
    items: [],
  });
  expect(body.auxiliary.evidence).toEqual({
    ...makeSectionBinding(binding),
    status: 'unknown',
  });
}

function makeLimitEdgeItems(): { items: RequirementItem[]; sourceDigest: string } {
  const maxId = padToExactUtf8Bytes('REQ-Z-語-e\u0301-"quoted"\\line\n', MAX_ITEM_ID_BYTES);
  const combiningAndEscaped =
    'Must preserve e\u0301, o\u0308, n\u0303, "quotes", \\backslashes\\, newlines\n\r\n, ' +
    'CJK 日本語テキスト, and emoji 😀🔒.\n';
  const maxText = padToExactUtf8Bytes(combiningAndEscaped.repeat(20), MAX_ITEM_TEXT_BYTES);

  expect(utf8Bytes(maxId)).toBe(MAX_ITEM_ID_BYTES);
  expect(utf8Bytes(maxText)).toBe(MAX_ITEM_TEXT_BYTES);

  // Deliberately unsorted input order to verify deterministic sorting by id.
  const items: RequirementItem[] = [
    { id: maxId, text: maxText },
    {
      id: 'REQ-A-e\u0301',
      text: 'Quote: "keep"\\path\nLine two with 語 and 😀 and combining o\u0308.',
    },
  ];
  const sourceDigest = sha256(JSON.stringify(items));
  return { items, sourceDigest };
}

function makeMaxCountItems(): { items: RequirementItem[]; sourceDigest: string } {
  const items: RequirementItem[] = [];
  for (let i = MAX_ITEMS - 1; i >= 0; i--) {
    const padded = String(i).padStart(4, '0');
    items.push({
      id: `REQ-${padded}`,
      text: `Item ${padded}: e\u0301 "q"\\s\n語😀`,
    });
  }
  const sourceDigest = sha256(JSON.stringify(items));
  return { items, sourceDigest };
}

describe('linked requirements byte budget with multibyte and escaped characters', () => {
  it('fits exact encoded budget at item ID/text limits, rejects one byte below, and replays without reloading', async () => {
    const { items, sourceDigest } = makeLimitEdgeItems();
    const rawItemTextBytes = items.reduce((sum, item) => sum + utf8Bytes(item.text), 0);

    // 1. Derive exact encoded size from a successful baseline fixture.
    const baselineRunId = '10000000-0000-0000-0000-000000000001';
    const baselineBinding = makeBinding(baselineRunId);
    const baselineReader = makeReader(baselineBinding);
    const baselineRepo = makeRecordingRepository();
    const baselineLoader = makeLoader(items, sourceDigest);

    const baseline = await consumeSharedPrContext(
      baselineReader.reader,
      baselineRepo.repository,
      {
        tenantId: TENANT_ID,
        runId: baselineRunId,
        expectedHeadSha: HEAD_SHA,
        budgetBytes: DEFAULT_BUDGET_BYTES,
      },
      undefined,
      baselineLoader.loader,
    );

    assertStoredArtifact(
      baseline,
      baselineBinding,
      baselineReader.captureContentHash,
      items,
      sourceDigest,
    );
    expect(baselineRepo.createdCount()).toBe(1);
    expect(baselineRepo.attempts(TENANT_ID, baselineRunId)).toBe(1);

    // JSON escaping expands newlines, quotes, and backslashes beyond raw UTF-8 text length.
    const baselineBody = JSON.parse(baseline.encodedContext.slice(DOMAIN.length)) as {
      auxiliary: { requirements: { items: RequirementItem[] } };
    };
    const serializedItemsBytes = utf8Bytes(
      JSON.stringify(baselineBody.auxiliary.requirements.items),
    );
    expect(serializedItemsBytes).toBeGreaterThan(rawItemTextBytes);

    const exactBytes = baseline.byteLength;

    // 2. Fresh key at exact equality succeeds on first creation.
    const equalityRunId = '10000000-0000-0000-0000-000000000002';
    const equalityBinding = makeBinding(equalityRunId);
    const equalityReader = makeReader(equalityBinding);
    const equalityRepo = makeRecordingRepository();
    const equalityLoader = makeLoader(items, sourceDigest);

    const equalityArtifact = await consumeSharedPrContext(
      equalityReader.reader,
      equalityRepo.repository,
      {
        tenantId: TENANT_ID,
        runId: equalityRunId,
        expectedHeadSha: HEAD_SHA,
        budgetBytes: exactBytes,
      },
      undefined,
      equalityLoader.loader,
    );

    expect(equalityArtifact.byteLength).toBe(exactBytes);
    assertStoredArtifact(
      equalityArtifact,
      equalityBinding,
      equalityReader.captureContentHash,
      items,
      sourceDigest,
    );
    expect(equalityRepo.attempts(TENANT_ID, equalityRunId)).toBe(1);
    expect(equalityRepo.has(TENANT_ID, equalityRunId)).toBe(true);
    expect(equalityLoader.loadSpy).toHaveBeenCalledTimes(1);

    // 3. Fresh key one byte below rejects without committing, leaving key reusable.
    const belowRunId = '10000000-0000-0000-0000-000000000003';
    const belowBinding = makeBinding(belowRunId);
    const belowReader = makeReader(belowBinding);
    const belowRepo = makeRecordingRepository();
    const belowLoader = makeLoader(items, sourceDigest);

    await expect(
      consumeSharedPrContext(
        belowReader.reader,
        belowRepo.repository,
        {
          tenantId: TENANT_ID,
          runId: belowRunId,
          expectedHeadSha: HEAD_SHA,
          budgetBytes: exactBytes - 1,
        },
        undefined,
        belowLoader.loader,
      ),
    ).rejects.toMatchObject({ reason: 'budget_exceeded' });

    expect(belowRepo.has(TENANT_ID, belowRunId)).toBe(false);
    expect(belowRepo.createdCount()).toBe(0);
    expect(belowRepo.attempts(TENANT_ID, belowRunId)).toBe(1);

    // Retry on the same key with exact budget succeeds and records first creation.
    const retried = await consumeSharedPrContext(
      belowReader.reader,
      belowRepo.repository,
      {
        tenantId: TENANT_ID,
        runId: belowRunId,
        expectedHeadSha: HEAD_SHA,
        budgetBytes: exactBytes,
      },
      undefined,
      belowLoader.loader,
    );

    expect(retried.byteLength).toBe(exactBytes);
    assertStoredArtifact(
      retried,
      belowBinding,
      belowReader.captureContentHash,
      items,
      sourceDigest,
    );
    expect(belowRepo.has(TENANT_ID, belowRunId)).toBe(true);
    expect(belowRepo.createdCount()).toBe(1);
    expect(belowRepo.attempts(TENANT_ID, belowRunId)).toBe(2);
    expect(belowLoader.loadSpy).toHaveBeenCalledTimes(2);

    // 4. Later authorized replay rechecks reader, skips loader, and returns identical bytes.
    const replayed = await consumeSharedPrContext(
      belowReader.reader,
      belowRepo.repository,
      {
        tenantId: TENANT_ID,
        runId: belowRunId,
        expectedHeadSha: HEAD_SHA,
        budgetBytes: exactBytes,
      },
      undefined,
      belowLoader.loader,
    );

    expect(replayed).toEqual(retried);
    expect(replayed.contextHash).toBe(retried.contextHash);
    expect(belowReader.readSpy).toHaveBeenCalledTimes(3);
    expect(belowLoader.loadSpy).toHaveBeenCalledTimes(2);
    expect(belowRepo.get(TENANT_ID, belowRunId)).toEqual(retried);

    // Revoking capture authority blocks replay without invoking the loader.
    const denied = new Error('capture access denied');
    belowReader.readSpy.mockRejectedValueOnce(denied);
    await expect(
      consumeSharedPrContext(
        belowReader.reader,
        belowRepo.repository,
        {
          tenantId: TENANT_ID,
          runId: belowRunId,
          expectedHeadSha: HEAD_SHA,
          budgetBytes: exactBytes,
        },
        undefined,
        belowLoader.loader,
      ),
    ).rejects.toBe(denied);
    expect(belowLoader.loadSpy).toHaveBeenCalledTimes(2);
  });

  it('fits exact encoded budget for 1000 multibyte and escaped items on fresh keys', async () => {
    const { items, sourceDigest } = makeMaxCountItems();
    expect(items).toHaveLength(MAX_ITEMS);

    const baselineRunId = '20000000-0000-0000-0000-000000000001';
    const baselineBinding = makeBinding(baselineRunId);
    const baselineReader = makeReader(baselineBinding);
    const baselineRepo = makeRecordingRepository();
    const baselineLoader = makeLoader(items, sourceDigest);

    const baseline = await consumeSharedPrContext(
      baselineReader.reader,
      baselineRepo.repository,
      {
        tenantId: TENANT_ID,
        runId: baselineRunId,
        expectedHeadSha: HEAD_SHA,
        budgetBytes: DEFAULT_BUDGET_BYTES,
      },
      undefined,
      baselineLoader.loader,
    );

    assertStoredArtifact(
      baseline,
      baselineBinding,
      baselineReader.captureContentHash,
      items,
      sourceDigest,
    );
    const exactBytes = baseline.byteLength;
    expect(exactBytes).toBeLessThanOrEqual(DEFAULT_BUDGET_BYTES);

    // Fresh key one byte below rejects without committing.
    const belowRunId = '20000000-0000-0000-0000-000000000002';
    const belowBinding = makeBinding(belowRunId);
    const belowReader = makeReader(belowBinding);
    const belowRepo = makeRecordingRepository();
    const belowLoader = makeLoader(items, sourceDigest);

    await expect(
      consumeSharedPrContext(
        belowReader.reader,
        belowRepo.repository,
        {
          tenantId: TENANT_ID,
          runId: belowRunId,
          expectedHeadSha: HEAD_SHA,
          budgetBytes: exactBytes - 1,
        },
        undefined,
        belowLoader.loader,
      ),
    ).rejects.toMatchObject({ reason: 'budget_exceeded' });
    expect(belowRepo.has(TENANT_ID, belowRunId)).toBe(false);

    // Fresh key at exact equality succeeds and skips loader on authorized replay.
    const equalityRunId = '20000000-0000-0000-0000-000000000003';
    const equalityBinding = makeBinding(equalityRunId);
    const equalityReader = makeReader(equalityBinding);
    const equalityRepo = makeRecordingRepository();
    const equalityLoader = makeLoader(items, sourceDigest);

    const committed = await consumeSharedPrContext(
      equalityReader.reader,
      equalityRepo.repository,
      {
        tenantId: TENANT_ID,
        runId: equalityRunId,
        expectedHeadSha: HEAD_SHA,
        budgetBytes: exactBytes,
      },
      undefined,
      equalityLoader.loader,
    );

    assertStoredArtifact(
      committed,
      equalityBinding,
      equalityReader.captureContentHash,
      items,
      sourceDigest,
    );
    expect(committed.byteLength).toBe(exactBytes);

    const replayed = await consumeSharedPrContext(
      equalityReader.reader,
      equalityRepo.repository,
      {
        tenantId: TENANT_ID,
        runId: equalityRunId,
        expectedHeadSha: HEAD_SHA,
        budgetBytes: exactBytes,
      },
      undefined,
      equalityLoader.loader,
    );
    expect(replayed).toEqual(committed);
    expect(equalityReader.readSpy).toHaveBeenCalledTimes(2);
    expect(equalityLoader.loadSpy).toHaveBeenCalledTimes(1);
  });

  it('rejects requirement text one UTF-8 byte above the item limit without committing', async () => {
    const runId = '30000000-0000-0000-0000-000000000001';
    const binding = makeBinding(runId);
    const { reader, captureContentHash } = makeReader(binding);
    const repo = makeRecordingRepository();

    const oversizedText = padToExactUtf8Bytes('e\u0301\n"語😀', MAX_ITEM_TEXT_BYTES + 1);
    expect(utf8Bytes(oversizedText)).toBe(MAX_ITEM_TEXT_BYTES + 1);
    const badItems: RequirementItem[] = [{ id: 'REQ-OVER', text: oversizedText }];
    const badLoader = makeLoader(badItems, sha256(JSON.stringify(badItems)));

    await expect(
      consumeSharedPrContext(
        reader,
        repo.repository,
        {
          tenantId: TENANT_ID,
          runId,
          expectedHeadSha: HEAD_SHA,
          budgetBytes: DEFAULT_BUDGET_BYTES,
        },
        undefined,
        badLoader.loader,
      ),
    ).rejects.toThrow('Shared context requirements item rejected');

    expect(repo.has(TENANT_ID, runId)).toBe(false);
    expect(repo.createdCount()).toBe(0);

    // Key remains reusable for a valid load.
    const validItems: RequirementItem[] = [
      { id: 'REQ-OK', text: padToExactUtf8Bytes('e\u0301\n"語😀', MAX_ITEM_TEXT_BYTES) },
    ];
    const validDigest = sha256(JSON.stringify(validItems));
    const validLoader = makeLoader(validItems, validDigest);

    const committed = await consumeSharedPrContext(
      reader,
      repo.repository,
      {
        tenantId: TENANT_ID,
        runId,
        expectedHeadSha: HEAD_SHA,
        budgetBytes: DEFAULT_BUDGET_BYTES,
      },
      undefined,
      validLoader.loader,
    );

    assertStoredArtifact(committed, binding, captureContentHash, validItems, validDigest);
    expect(repo.createdCount()).toBe(1);
  });

  it('preserves the unknown default, v1 codec, and source policy when the loader is omitted', async () => {
    const runId = '40000000-0000-0000-0000-000000000001';
    const binding = makeBinding(runId);
    const { reader, captureContentHash } = makeReader(binding);
    const repo = makeRecordingRepository();

    const artifact = await consumeSharedPrContext(reader, repo.repository, {
      tenantId: TENANT_ID,
      runId,
      expectedHeadSha: HEAD_SHA,
      budgetBytes: DEFAULT_BUDGET_BYTES,
    });

    expect(artifact.formatVersion).toBe(1);
    expect(artifact.encodedContext.startsWith(DOMAIN)).toBe(true);
    expect(artifact.byteLength).toBe(utf8Bytes(artifact.encodedContext));
    expect(artifact.contextHash).toBe(sha256(artifact.encodedContext));

    const body = JSON.parse(artifact.encodedContext.slice(DOMAIN.length)) as {
      auxiliary: {
        symbols: Record<string, unknown>;
        requirements: Record<string, unknown>;
        evidence: Record<string, unknown>;
      };
    };

    expect(body.auxiliary.requirements).toEqual({
      ...makeSectionBinding(binding),
      status: 'unknown',
    });
    expect(body.auxiliary.requirements).not.toHaveProperty('items');
    expect(body.auxiliary.requirements).not.toHaveProperty('sourceId');
    expect(body.auxiliary.requirements).not.toHaveProperty('sourceDigest');
    expect(body.auxiliary.symbols).toEqual({
      ...makeSectionBinding(binding),
      status: 'partial',
      sourceId: 'typescript-top-level-head-files-v1',
      sourceDigest: captureContentHash,
      items: [],
    });
    expect(body.auxiliary.evidence).toEqual({
      ...makeSectionBinding(binding),
      status: 'unknown',
    });
  });

  it('leaves the key reusable after a failed loader call and skips the loader on later replay', async () => {
    const runId = '50000000-0000-0000-0000-000000000001';
    const binding = makeBinding(runId);
    const { reader, readSpy, captureContentHash } = makeReader(binding);
    const repo = makeRecordingRepository();
    const { items, sourceDigest } = makeLimitEdgeItems();
    const unavailable = new Error('synthetic requirements loader failed');

    const loadSpy = vi
      .fn<TrustedSharedContextRequirementsLoader['load']>()
      .mockRejectedValueOnce(unavailable)
      .mockResolvedValueOnce({
        ...makeSectionBinding(binding),
        status: 'complete',
        sourceId: SOURCE_ID,
        sourceDigest,
        items,
      });
    const loader: TrustedSharedContextRequirementsLoader = { load: loadSpy };

    await expect(
      consumeSharedPrContext(
        reader,
        repo.repository,
        {
          tenantId: TENANT_ID,
          runId,
          expectedHeadSha: HEAD_SHA,
          budgetBytes: DEFAULT_BUDGET_BYTES,
        },
        undefined,
        loader,
      ),
    ).rejects.toBe(unavailable);
    expect(repo.has(TENANT_ID, runId)).toBe(false);
    expect(repo.createdCount()).toBe(0);

    const committed = await consumeSharedPrContext(
      reader,
      repo.repository,
      {
        tenantId: TENANT_ID,
        runId,
        expectedHeadSha: HEAD_SHA,
        budgetBytes: DEFAULT_BUDGET_BYTES,
      },
      undefined,
      loader,
    );
    assertStoredArtifact(committed, binding, captureContentHash, items, sourceDigest);
    expect(repo.createdCount()).toBe(1);
    expect(loadSpy).toHaveBeenCalledTimes(2);

    const replayed = await consumeSharedPrContext(
      reader,
      repo.repository,
      {
        tenantId: TENANT_ID,
        runId,
        expectedHeadSha: HEAD_SHA,
        budgetBytes: DEFAULT_BUDGET_BYTES,
      },
      undefined,
      loader,
    );
    expect(replayed).toEqual(committed);
    expect(readSpy).toHaveBeenCalledTimes(3);
    expect(loadSpy).toHaveBeenCalledTimes(2);
  });
});
