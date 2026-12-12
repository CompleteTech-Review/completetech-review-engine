import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  resolveSharedPrContextArtifact,
  type SharedPrContextArtifact,
  type SharedPrContextArtifactRepository,
} from '../src/shared-pr-context-artifact.js';
import { buildSharedPrContext } from '../src/shared-pr-context.js';

const fixtureId = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

function fixture(tenantId = fixtureId(1), runId = fixtureId(2)) {
  const captureBinding = {
    tenantId,
    runId,
    snapshotId: fixtureId(3),
    repositoryId: fixtureId(4),
    pullNumber: 1,
    headSha: 'a'.repeat(40),
    app: 'review' as const,
    installationId: fixtureId(5),
    githubAppId: 1,
  };
  const binding = {
    ...captureBinding,
    githubInstallationId: 2,
    githubRepositoryId: 3,
    owner: 'fixture',
    repo: 'greeting',
  };
  const content = 'export const greeting = "café";\n';
  const filename = 'src/greeting.ts';
  const blob = createHash('sha1')
    .update('blob ' + Buffer.byteLength(content, 'utf8') + '\0')
    .update(content, 'utf8')
    .digest('hex');
  const document = JSON.stringify({
    schemaVersion: 1,
    app: binding.app,
    installationId: binding.githubInstallationId,
    repositoryId: binding.githubRepositoryId,
    owner: binding.owner,
    repo: binding.repo,
    pullNumber: binding.pullNumber,
    headSha: binding.headSha,
    baseSha: 'b'.repeat(40),
    mergeBaseSha: 'c'.repeat(40),
    files: [
      { filename, status: 'added', sha: blob, additions: 1, deletions: 0, changes: 1, content },
    ],
    diff: [
      'diff --git a/' + filename + ' b/' + filename,
      '--- /dev/null',
      '+++ b/' + filename,
      '@@ -0,0 +1 @@',
      '+' + content,
    ].join('\n'),
  });
  const section = (sourceId: string, items: readonly object[]) => ({
    formatVersion: 1,
    status: 'complete',
    tenantId,
    runId,
    snapshotId: binding.snapshotId,
    headSha: binding.headSha,
    sourceId,
    sourceDigest: digest(sourceId),
    items,
  });
  return {
    request: { binding, budgetBytes: 8_388_608 },
    sources: {
      capture: { document, contentHash: digest(document), ...captureBinding },
      auxiliary: {
        symbols: section('symbols-fixture', [
          { id: 'symbol-1', file: filename, label: 'greeting', startLine: 1, endLine: 1 },
        ]),
        requirements: section('requirements-fixture', [
          { id: 'requirement-1', text: 'Keep the greeting visible.' },
        ]),
        evidence: section('evidence-fixture', [
          { id: 'evidence-1', summary: 'The file includes a greeting.', provenance: 'fixture' },
        ]),
      },
    },
  };
}

function memoryRepository(): SharedPrContextArtifactRepository {
  const entries = new Map<string, Promise<SharedPrContextArtifact>>();
  return {
    async getOrCreate({ tenantId, runId }, create) {
      const key = JSON.stringify([tenantId, runId]);
      const existing = entries.get(key);
      if (existing) return existing;

      const pending = Promise.resolve().then(create);
      entries.set(key, pending);
      try {
        return await pending;
      } catch (error) {
        entries.delete(key);
        throw error;
      }
    },
  };
}

describe('shared PR context artifact contract', () => {
  it('rejects invalid run IDs and budgets before calling the repository', async () => {
    const { request, sources } = fixture();
    const repository = { getOrCreate: vi.fn(memoryRepository().getOrCreate) };
    const produce = vi.fn(() => sources);
    const invalidRequests = [
      { ...request, binding: { ...request.binding, runId: 'missing' } },
      { ...request, budgetBytes: 0 },
      { ...request, budgetBytes: 8_388_609 },
    ];

    for (const invalid of invalidRequests) {
      await expect(
        resolveSharedPrContextArtifact(repository, invalid, produce),
      ).rejects.toMatchObject({ reason: 'invalid_request' });
    }
    expect(repository.getOrCreate).not.toHaveBeenCalled();
    expect(produce).not.toHaveBeenCalled();
  });

  it('encodes once for concurrent callers and reuses the exact artifact on a later read', async () => {
    const { request, sources } = fixture();
    const repository = memoryRepository();
    let releaseCapture!: () => void;
    const captureReady = new Promise<void>((resolve) => {
      releaseCapture = resolve;
    });
    const produce = vi.fn(async () => {
      await captureReady;
      return sources;
    });
    const onReuse = vi.fn(() => sources);

    const first = resolveSharedPrContextArtifact(repository, request, produce);
    const second = resolveSharedPrContextArtifact(repository, request, onReuse);
    releaseCapture();

    const expected = buildSharedPrContext({ ...request, ...sources });
    await expect(Promise.all([first, second])).resolves.toEqual([expected, expected]);
    await expect(resolveSharedPrContextArtifact(repository, request, onReuse)).resolves.toEqual(
      expected,
    );
    expect(produce).toHaveBeenCalledTimes(1);
    expect(onReuse).not.toHaveBeenCalled();
  });

  it('keys artifacts by both tenant and run', async () => {
    const repository = memoryRepository();
    const inputs = [fixture(), fixture(fixtureId(6)), fixture(fixtureId(1), fixtureId(7))];
    const artifacts = await Promise.all(
      inputs.map(({ request, sources }) =>
        resolveSharedPrContextArtifact(repository, request, () => sources),
      ),
    );

    expect(artifacts).toEqual(
      inputs.map(({ request, sources }) => buildSharedPrContext({ ...request, ...sources })),
    );
    expect(new Set(artifacts.map((artifact) => artifact.contextHash)).size).toBe(3);
  });

  it.each([
    ['snapshot', { snapshotId: fixtureId(6) }],
    ['head', { headSha: 'd'.repeat(40) }],
    ['repository', { repositoryId: fixtureId(6) }],
    ['installation', { githubInstallationId: 4 }],
  ] as const)('rejects a different %s for an already bound run', async (_label, replacement) => {
    const { request, sources } = fixture();
    const repository = memoryRepository();
    const first = await resolveSharedPrContextArtifact(repository, request, () => sources);
    const onReuse = vi.fn(() => sources);

    await expect(
      resolveSharedPrContextArtifact(
        repository,
        { ...request, binding: { ...request.binding, ...replacement } },
        onReuse,
      ),
    ).rejects.toMatchObject({ reason: 'binding_mismatch' });
    await expect(resolveSharedPrContextArtifact(repository, request, onReuse)).resolves.toEqual(
      first,
    );
    expect(onReuse).not.toHaveBeenCalled();
  });

  it('retries a run after the source loader fails before publication', async () => {
    const { request, sources } = fixture();
    const repository = memoryRepository();
    const unavailable = new Error('fixture temporarily unavailable');
    const produce = vi.fn(async () => sources).mockRejectedValueOnce(unavailable);

    await expect(resolveSharedPrContextArtifact(repository, request, produce)).rejects.toBe(
      unavailable,
    );
    await expect(resolveSharedPrContextArtifact(repository, request, produce)).resolves.toEqual(
      buildSharedPrContext({ ...request, ...sources }),
    );
    expect(produce).toHaveBeenCalledTimes(2);
  });

  it('allows a fresh build when the initial encoding exceeded its budget', async () => {
    const { request, sources } = fixture();
    const repository = memoryRepository();
    const produce = vi.fn(() => sources);
    const expected = buildSharedPrContext({ ...request, ...sources });

    await expect(
      resolveSharedPrContextArtifact(
        repository,
        { ...request, budgetBytes: expected.byteLength - 1 },
        produce,
      ),
    ).rejects.toMatchObject({ reason: 'budget_exceeded' });
    await expect(resolveSharedPrContextArtifact(repository, request, produce)).resolves.toEqual(
      expected,
    );
    expect(produce).toHaveBeenCalledTimes(2);
  });

  it('reuses the committed artifact when the first acknowledgement is lost', async () => {
    const { request, sources } = fixture();
    const storage = memoryRepository();
    const lost = new Error('fixture acknowledgement lost');
    let acknowledge = false;
    const repository: SharedPrContextArtifactRepository = {
      async getOrCreate(key, create) {
        const artifact = await storage.getOrCreate(key, create);
        if (acknowledge) return artifact;
        acknowledge = true;
        throw lost;
      },
    };
    const produce = vi.fn(() => sources);

    await expect(resolveSharedPrContextArtifact(repository, request, produce)).rejects.toBe(lost);
    await expect(resolveSharedPrContextArtifact(repository, request, produce)).resolves.toEqual(
      buildSharedPrContext({ ...request, ...sources }),
    );
    expect(produce).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['digest', { contextHash: 'f'.repeat(64) }],
    ['length', { byteLength: 1 }],
    ['version', { formatVersion: 2 }],
  ] as const)('rejects persisted %s faults', async (_label, fault) => {
    const { request, sources } = fixture();
    const expected = buildSharedPrContext({ ...request, ...sources });
    const repository: SharedPrContextArtifactRepository = {
      getOrCreate: async () => ({ ...expected, ...fault }) as SharedPrContextArtifact,
    };
    const onReuse = vi.fn(() => sources);

    await expect(
      resolveSharedPrContextArtifact(repository, request, onReuse),
    ).rejects.toMatchObject({
      reason: 'invalid_artifact',
    });
    expect(onReuse).not.toHaveBeenCalled();
  });

  it('enforces the UTF-8 read budget and preserves the stored artifact', async () => {
    const { request, sources } = fixture();
    const repository = memoryRepository();
    const first = await resolveSharedPrContextArtifact(repository, request, () => sources);
    const onReuse = vi.fn(() => sources);

    expect(first.byteLength).toBeGreaterThan(first.encodedContext.length);
    await expect(
      resolveSharedPrContextArtifact(
        repository,
        { ...request, budgetBytes: first.byteLength - 1 },
        onReuse,
      ),
    ).rejects.toMatchObject({ reason: 'budget_exceeded' });
    await expect(
      resolveSharedPrContextArtifact(
        repository,
        { ...request, budgetBytes: first.byteLength },
        onReuse,
      ),
    ).resolves.toEqual(first);
    expect(onReuse).not.toHaveBeenCalled();
  });

  it('returns a frozen value detached from repository-owned data', async () => {
    const { request, sources } = fixture();
    const expected = buildSharedPrContext({ ...request, ...sources });
    const row = { ...expected };
    const repository: SharedPrContextArtifactRepository = { getOrCreate: async () => row };

    const result = await resolveSharedPrContextArtifact(repository, request, () => sources);
    row.contextHash = 'f'.repeat(64);

    expect(result).toEqual(expected);
    expect(Object.isFrozen(result)).toBe(true);
  });
});
