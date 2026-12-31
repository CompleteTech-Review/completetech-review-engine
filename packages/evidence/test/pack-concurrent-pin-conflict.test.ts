import { describe, expect, it, vi } from 'vitest';
import { createEvidenceRuntime, type EvidenceRuntimeOptions } from '../src/runtime.js';
import { runToolPackReport } from '../src/tool-pack-runner.js';

const binding = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  reviewRunId: '22222222-2222-2222-2222-222222222222',
  artifactId: '33333333-3333-3333-3333-333333333333',
  headSha: 'a'.repeat(40),
};
const snapshot = {
  tenantId: binding.tenantId,
  reviewRunId: binding.reviewRunId,
  headSha: binding.headSha,
  snapshotId: '44444444-4444-4444-4444-444444444444',
  contentHash: 'b'.repeat(64),
};
const request = {
  pack: {
    schemaVersion: 1 as const,
    tools: { example: { version: '1.2.3', normalizer: 'sarif' as const } },
  },
  toolId: 'example',
  version: '1.2.3',
  configurationRef: 'config-a',
  binding,
  snapshot,
  expiresAt: '2030-01-01T01:00:00.000Z',
  changedFiles: [],
};
const report = Buffer.from(
  JSON.stringify({
    version: '2.1.0',
    runs: [{ tool: { driver: { name: 'example', version: '1.2.3' } }, results: [] }],
  }),
);

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function harness() {
  type Row = Awaited<ReturnType<EvidenceRuntimeOptions['metadata']['reserve']>>;
  let row: Row | undefined;
  let object: Uint8Array | undefined;
  const bothReserved = deferred();
  const releaseReservations = deferred();
  const entered: string[] = [];
  const metadata: EvidenceRuntimeOptions['metadata'] = {
    reserve: vi.fn(async (value) => {
      entered.push(value.plaintextDigest);
      if (entered.length === 2) bothReserved.resolve();
      if (
        row &&
        (row.plaintextDigest !== value.plaintextDigest ||
          row.plaintextBytes !== value.plaintextBytes ||
          row.expiresAt !== value.expiresAt)
      )
        throw Object.assign(new Error('artifact pin conflict'), { reason: 'conflict' });
      row ??= { ...value, status: 'pending', cipherDigest: null };
      await bothReserved.promise;
      await releaseReservations.promise;
      return { ...row };
    }),
    find: vi.fn(async () => row),
    finalize: vi.fn(async (_key, cipherDigest) => {
      row = { ...row!, status: 'ready', cipherDigest };
      return { ...row };
    }),
  };
  const objects: EvidenceRuntimeOptions['objects'] = {
    read: vi.fn(async () => object && Uint8Array.from(object)),
    putIfAbsent: vi.fn(async (_key, bytes) => {
      if (object) return 'exists';
      object = Uint8Array.from(bytes);
      return 'created';
    }),
  };
  const keys: EvidenceRuntimeOptions['keys'] = {
    generate: vi.fn(async () => ({
      plaintext: Buffer.alloc(32, 1),
      wrapped: Buffer.alloc(32, 2),
      keyId: 'test-key',
    })),
    unwrap: vi.fn(async () => Buffer.alloc(32, 1)),
  };
  const runtime = createEvidenceRuntime({
    metadata,
    objects,
    keys,
    capabilityKey: Buffer.alloc(32),
    downloadOrigin: 'https://example.test',
    now: () => Date.parse('2030-01-01T00:00:00.000Z'),
  });
  const execute = vi.fn(async () => ({ status: 'succeeded' as const, report }));
  return {
    runtime,
    metadata,
    objects,
    keys,
    execute,
    releaseReservations: () => releaseReservations.resolve(),
  };
}

const run = (h: ReturnType<typeof harness>, configurationRef: string, execute = h.execute) =>
  runToolPackReport({ ...request, configurationRef }, { execute, ingest: h.runtime.ingest });

describe('concurrent tool pack pin conflicts', () => {
  it.each(['config-a', 'config-b'])(
    'preserves %s as the sole artifact winner',
    async (winningConfig) => {
      const losingConfig = winningConfig === 'config-a' ? 'config-b' : 'config-a';
      const h = harness();
      const releaseLoser = deferred();
      const losingExecute = vi.fn(async () => {
        await releaseLoser.promise;
        return { status: 'succeeded' as const, report };
      });
      const first = run(h, winningConfig);
      const second = run(h, losingConfig, losingExecute);
      const losingResult = expect(second).rejects.toMatchObject({ reason: 'conflict' });
      await vi.waitFor(() => expect(h.metadata.reserve).toHaveBeenCalledTimes(1));
      releaseLoser.resolve();
      await vi.waitFor(() => expect(h.metadata.reserve).toHaveBeenCalledTimes(2));
      const args = vi
        .mocked(h.metadata.reserve)
        .mock.calls.map(([value]) => [value.plaintextDigest, value.plaintextBytes]);
      expect(args[0]![1]).toBe(args[1]![1]);
      expect(args[0]![0]).not.toBe(args[1]![0]);
      const winnerDigest = args[winningConfig === 'config-a' ? 0 : 1]![0];
      const loserDigest = args[winningConfig === 'config-a' ? 1 : 0]![0];
      h.releaseReservations();
      await expect(first).resolves.toMatchObject({ receipt: { configurationRef: winningConfig } });
      await losingResult;

      const url = await h.runtime.issueDownload(binding);
      const plaintext = await h.runtime.download(url, binding);
      expect(JSON.parse(Buffer.from(plaintext).toString()).toolPack.configurationRef).toBe(
        winningConfig,
      );
      expect(h.metadata.finalize).toHaveBeenCalledOnce();
      expect(h.objects.putIfAbsent).toHaveBeenCalledOnce();
      const putsBeforeRetry = vi.mocked(h.objects.putIfAbsent).mock.calls.length;
      await expect(run(h, winningConfig)).resolves.toMatchObject({
        receipt: { configurationRef: winningConfig },
      });
      expect(h.objects.putIfAbsent).toHaveBeenCalledTimes(putsBeforeRetry);
      expect(h.metadata.reserve).toHaveBeenCalledTimes(3);
      expect(winnerDigest).not.toBe(loserDigest);
      expect(h.runtime.close()).toBeUndefined();
      await expect(h.runtime.issueDownload(binding)).rejects.toMatchObject({
        reason: 'unavailable',
      });
    },
  );

  it('allows simultaneous identical pins to reuse the stored artifact', async () => {
    const h = harness();
    const first = run(h, 'config-a');
    const second = run(h, 'config-a');
    await vi.waitFor(() => expect(h.metadata.reserve).toHaveBeenCalledTimes(2));
    h.releaseReservations();
    const results = await Promise.all([first, second]);
    expect(results[0]!.evidence.plaintextDigest).toBe(results[1]!.evidence.plaintextDigest);
    expect(h.objects.putIfAbsent).toHaveBeenCalledTimes(2);
    const plaintext = await h.runtime.download(await h.runtime.issueDownload(binding), binding);
    expect(JSON.parse(Buffer.from(plaintext).toString()).toolPack.configurationRef).toBe(
      'config-a',
    );
    h.runtime.close();
    expect(h.objects.read).toHaveBeenCalled();
  });
});
