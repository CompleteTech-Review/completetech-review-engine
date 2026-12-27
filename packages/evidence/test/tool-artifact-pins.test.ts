import { describe, expect, it, vi } from 'vitest';
import { createEvidenceRuntime, type EvidenceRuntimeOptions } from '../src/runtime.js';
import { runToolPackReport } from '../src/tool-pack-runner.js';
import { SARIF_MAX_BYTES } from '../src/sarif.js';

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
  configurationRef: 'config-v1',
  binding,
  snapshot,
  expiresAt: '2030-01-01T01:00:00.000Z',
  changedFiles: [],
};
const source = (name = 'example', version = '1.2.3') =>
  Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [{ tool: { driver: { name, version } }, results: [] }],
    }),
  );
function harness() {
  type Row = Awaited<ReturnType<EvidenceRuntimeOptions['metadata']['reserve']>>;
  let row: Row | undefined;
  let object: Uint8Array | undefined;
  const metadata: EvidenceRuntimeOptions['metadata'] = {
    reserve: vi.fn(
      async (value: Parameters<EvidenceRuntimeOptions['metadata']['reserve']>[0]): Promise<Row> => {
        if (
          row &&
          (row.plaintextDigest !== value.plaintextDigest ||
            row.plaintextBytes !== value.plaintextBytes ||
            row.expiresAt !== value.expiresAt)
        )
          throw Object.assign(new Error(), { reason: 'conflict' });
        row ??= { ...value, status: 'pending', cipherDigest: null };
        return { ...row! };
      },
    ),
    find: vi.fn(async () => row),
    finalize: vi.fn(async (_binding, cipherDigest) => {
      row = { ...row!, status: 'ready', cipherDigest };
      return row;
    }),
  };
  const objects: EvidenceRuntimeOptions['objects'] = {
    read: vi.fn(async () => object),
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
  const execute = vi.fn(async () => ({ status: 'succeeded' as const, report: source() }));
  return { runtime, metadata, objects, keys, execute };
}

describe('encrypted tool pack pins', () => {
  it('stores trusted pins and permits an identical replay, but conflicts on a changed configuration', async () => {
    const h = harness();
    const ports = { execute: h.execute, ingest: h.runtime.ingest };
    const first = await runToolPackReport(request, ports);
    await runToolPackReport(request, ports);
    const url = await h.runtime.issueDownload(binding);
    const plaintext = await h.runtime.download(url, binding);
    expect(JSON.parse(Buffer.from(plaintext).toString())).toMatchObject({
      toolPack: first.receipt,
    });
    expect(h.objects.putIfAbsent).toHaveBeenCalledOnce();
    await expect(
      runToolPackReport({ ...request, configurationRef: 'config-v2' }, ports),
    ).rejects.toMatchObject({ reason: 'conflict' });
    h.runtime.close();
  });
  it('rejects mismatched pins, binding and tampered report claims before storage', async () => {
    const h = harness();
    const pin = {
      toolId: 'example',
      version: '1.2.3',
      normalizer: 'sarif' as const,
      configurationRef: 'config-v1',
      snapshot,
    };
    const input = {
      binding,
      expiresAt: request.expiresAt,
      provenance: { toolName: 'example', toolVersion: '1.2.3', tier: 0 as const },
      sarif: source(),
      toolPack: pin,
    };
    for (const changed of [
      { ...input, toolPack: { ...pin, version: '1.2.4' } },
      { ...input, provenance: { ...input.provenance, tier: 1 as const } },
      {
        ...input,
        toolPack: {
          ...pin,
          snapshot: { ...snapshot, tenantId: '55555555-5555-5555-5555-555555555555' },
        },
      },
      { ...input, toolPack: { ...pin, snapshot: { ...snapshot, contentHash: 'bad' } } },
      { ...input, toolPack: { ...pin, normalizer: 'junit' as const } },
      { ...input, toolPack: { ...pin, snapshot: { ...snapshot, headSha: 'c'.repeat(40) } } },
      { ...input, sarif: source('impostor') },
      { ...input, sarif: source('example', '9.9.9') },
      { ...input, toolPack: { ...pin, configurationRef: 'x'.repeat(129) } },
    ])
      await expect(h.runtime.ingest(changed)).rejects.toMatchObject({ reason: 'invalid' });
    expect(h.metadata.reserve).not.toHaveBeenCalled();
    expect(h.objects.putIfAbsent).not.toHaveBeenCalled();
    expect(h.keys.generate).not.toHaveBeenCalled();
  });
  it('keeps concurrent identical attempts consistent and propagates storage failure', async () => {
    const h = harness();
    const ports = { execute: h.execute, ingest: h.runtime.ingest };
    const results = await Promise.all([
      runToolPackReport(request, ports),
      runToolPackReport(request, ports),
    ]);
    expect(results[0]!.evidence.plaintextDigest).toBe(results[1]!.evidence.plaintextDigest);
    const plain = await h.runtime.download(await h.runtime.issueDownload(binding), binding);
    expect(JSON.parse(Buffer.from(plain).toString()).toolPack).toEqual(results[0]!.receipt);
    const failure = harness();
    vi.mocked(failure.objects.putIfAbsent).mockRejectedValueOnce(new Error('storage failure'));
    await expect(
      runToolPackReport(request, { execute: failure.execute, ingest: failure.runtime.ingest }),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect(failure.metadata.finalize).not.toHaveBeenCalled();
    await expect(
      runToolPackReport(request, { execute: failure.execute, ingest: failure.runtime.ingest }),
    ).resolves.toBeDefined();
    h.runtime.close();
    failure.runtime.close();
  });
  it('rejects oversized reports before ingestion and supports ordinary artifacts without pins', async () => {
    const h = harness();
    await expect(
      runToolPackReport(request, {
        execute: async () => ({ status: 'succeeded', report: new Uint8Array(SARIF_MAX_BYTES + 1) }),
        ingest: h.runtime.ingest,
      }),
    ).rejects.toMatchObject({ reason: 'invalid_report' });
    expect(h.metadata.reserve).not.toHaveBeenCalled();
    await h.runtime.ingest({
      binding,
      expiresAt: request.expiresAt,
      provenance: { toolName: 'example', toolVersion: '1.2.3', tier: 0 },
      sarif: source(),
    });
    const result = JSON.parse(
      Buffer.from(
        await h.runtime.download(await h.runtime.issueDownload(binding), binding),
      ).toString(),
    );
    expect(result).not.toHaveProperty('toolPack');
  });
});
