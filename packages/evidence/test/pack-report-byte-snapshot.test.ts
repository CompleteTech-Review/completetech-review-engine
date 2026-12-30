import { describe, expect, it, vi } from 'vitest';
import { runToolPackReport } from '../src/tool-pack-runner.js';
import { SARIF_MAX_BYTES } from '../src/sarif.js';
import type { EvidenceRuntime } from '../src/runtime.js';

const request = {
  pack: {
    schemaVersion: 1 as const,
    tools: { example: { version: '1.2.3', normalizer: 'sarif' as const } },
  },
  toolId: 'example',
  version: '1.2.3',
  configurationRef: 'config-v1',
  snapshot: {
    tenantId: '11111111-1111-1111-1111-111111111111',
    reviewRunId: '22222222-2222-2222-2222-222222222222',
    headSha: 'a'.repeat(40),
    snapshotId: '44444444-4444-4444-4444-444444444444',
    contentHash: 'b'.repeat(64),
  },
  binding: {
    tenantId: '11111111-1111-1111-1111-111111111111',
    reviewRunId: '22222222-2222-2222-2222-222222222222',
    artifactId: '33333333-3333-3333-3333-333333333333',
    headSha: 'a'.repeat(40),
  },
  expiresAt: '2030-01-01T00:00:00.000Z',
  changedFiles: [],
};

function harness(report: Uint8Array) {
  const ingest = vi.fn(async (_input: Parameters<EvidenceRuntime['ingest']>[0]) => ({}) as never);
  const run = (result: object) =>
    runToolPackReport(request, {
      execute: async () =>
        result as Awaited<ReturnType<Parameters<typeof runToolPackReport>[1]['execute']>>,
      ingest,
    });
  return { report, ingest, run };
}

describe('tool pack report byte snapshot', () => {
  it('reads a changing report accessor once and ingests that exact snapshot', async () => {
    const first = Buffer.from([0x11, 0x22, 0x33]);
    let reads = 0;
    const state = harness(first);
    await state.run({
      status: 'succeeded',
      get report() {
        reads += 1;
        return reads === 1 ? first : new Uint8Array(100);
      },
    });
    expect(reads).toBe(1);
    expect([...state.ingest.mock.calls[0]![0].sarif!]).toEqual([0x11, 0x22, 0x33]);
  });

  it('copies the byte view and ignores a custom iterator', async () => {
    const report = new Uint8Array([0x31, 0x32, 0x33]);
    report[Symbol.iterator] = () => [0xff][Symbol.iterator]();
    const state = harness(report);
    await state.run({ status: 'succeeded', report });
    expect([...state.ingest.mock.calls[0]![0].sarif!]).toEqual([0x31, 0x32, 0x33]);
  });

  it('rejects an empty report without ingestion', async () => {
    const state = harness(new Uint8Array());
    await expect(state.run({ status: 'succeeded', report: state.report })).rejects.toMatchObject({
      reason: 'invalid_report',
    });
    expect(state.ingest).not.toHaveBeenCalled();
  });

  it('preserves the actual range of a Buffer subview with a nonzero offset', async () => {
    const backing = Buffer.from([0xaa, 0xbb, 0x41, 0x42, 0xcc]);
    const report = backing.subarray(2, 4);
    const state = harness(report);
    await state.run({ status: 'succeeded', report });
    expect([...state.ingest.mock.calls[0]![0].sarif!]).toEqual([0x41, 0x42]);
  });

  it('reads the actual typed-array range when range properties are shadowed', async () => {
    const report = new Uint8Array([0x11, 0x22, 0x33]);
    const decoy = new Uint8Array([0x99, 0x88, 0x77]);
    Object.defineProperties(report, {
      buffer: { value: decoy.buffer },
      byteOffset: { value: 0 },
      byteLength: { value: 1 },
    });
    const state = harness(report);
    await state.run({ status: 'succeeded', report });
    expect([...state.ingest.mock.calls[0]![0].sarif!]).toEqual([0x11, 0x22, 0x33]);
  });

  it('checks the copied bytes against the format limit and does not ingest oversized data', async () => {
    const report = new Uint8Array(SARIF_MAX_BYTES + 1);
    const state = harness(report);
    const copy = vi.spyOn(Uint8Array.prototype, 'slice');
    try {
      await expect(state.run({ status: 'succeeded', report })).rejects.toMatchObject({
        reason: 'invalid_report',
      });
      expect(copy).not.toHaveBeenCalled();
    } finally {
      copy.mockRestore();
    }
    expect(state.ingest).not.toHaveBeenCalled();
  });
});
