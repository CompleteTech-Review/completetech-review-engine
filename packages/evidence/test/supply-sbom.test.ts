import { describe, expect, it, vi } from 'vitest';
import {
  storeSupplySbom,
  SupplySbomError,
  type SupplySbomIdentity,
  type SupplySbomPorts,
} from '../src/supply-sbom.js';

const identity: SupplySbomIdentity = {
  binding: {
    tenantId: '11111111-1111-1111-1111-111111111111',
    reviewRunId: '22222222-2222-2222-2222-222222222222',
    artifactId: '33333333-3333-3333-3333-333333333333',
    headSha: 'a'.repeat(40),
  },
  snapshot: {
    tenantId: '11111111-1111-1111-1111-111111111111',
    reviewRunId: '22222222-2222-2222-2222-222222222222',
    headSha: 'a'.repeat(40),
    snapshotId: '44444444-4444-4444-4444-444444444444',
    contentHash: 'b'.repeat(64),
  },
  tool: 'syft',
  version: '1.2.3',
  configurationRef: 'supply-v1',
};
const bytes = Uint8Array.from([0, 255, 13, 10, 0, 128, 42]);

function harness() {
  let stored: Uint8Array | undefined;
  const ports: SupplySbomPorts = {
    execute: vi.fn(async (input) => ({
      status: 'succeeded' as const,
      identity: input.identity,
      bytes,
    })),
    store: vi.fn(async (input) => {
      stored = Uint8Array.from(input.bytes);
      return {
        status: 'stored' as const,
        identity: input.identity,
        sha256: input.sha256,
        byteLength: input.bytes.byteLength,
      };
    }),
  };
  return {
    ports,
    get stored() {
      return stored;
    },
  };
}

describe('supply SBOM evidence handoff', () => {
  it('preserves exact bytes and returns a stored receipt after a matching acknowledgment', async () => {
    const h = harness();
    const receipt = await storeSupplySbom(identity, h.ports);
    expect(h.stored).toEqual(bytes);
    expect(receipt).toMatchObject({ status: 'stored', identity, byteLength: bytes.byteLength });
    expect(receipt.sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(receipt).not.toHaveProperty('bytes');
    expect(JSON.stringify(receipt)).not.toContain(Buffer.from(bytes).toString('base64'));
  });

  it('keeps tenant scopes distinct in execution and storage identities', async () => {
    const h = harness();
    const other = {
      ...identity,
      binding: { ...identity.binding, tenantId: '55555555-5555-5555-5555-555555555555' },
      snapshot: { ...identity.snapshot, tenantId: '55555555-5555-5555-5555-555555555555' },
    };
    const first = await storeSupplySbom(identity, h.ports);
    const second = await storeSupplySbom(other, h.ports);
    expect(first.identity.binding.tenantId).not.toBe(second.identity.binding.tenantId);
    expect(vi.mocked(h.ports.store).mock.calls[0]![0].identity.binding.tenantId).not.toBe(
      vi.mocked(h.ports.store).mock.calls[1]![0].identity.binding.tenantId,
    );
  });

  it('rejects an execution artifact with a different pinned identity before storage', async () => {
    const h = harness();
    vi.mocked(h.ports.execute).mockImplementationOnce(async (input) => ({
      status: 'succeeded',
      identity: { ...input.identity, version: '9.9.9' },
      bytes,
    }));
    await expect(storeSupplySbom(identity, h.ports)).rejects.toMatchObject({
      reason: 'invalid_artifact',
    });
    expect(h.ports.store).not.toHaveBeenCalled();
  });

  it('does not store failed, empty or oversized execution output', async () => {
    for (const result of [
      { status: 'failed' as const },
      { status: 'succeeded' as const, identity, bytes: new Uint8Array() },
      { status: 'succeeded' as const, identity, bytes: new Uint8Array(4 * 1024 * 1024 + 1) },
    ]) {
      const h = harness();
      vi.mocked(h.ports.execute).mockResolvedValueOnce(result);
      await expect(storeSupplySbom(identity, h.ports)).rejects.toBeInstanceOf(SupplySbomError);
      expect(h.ports.store).not.toHaveBeenCalled();
    }
  });

  it('handles execution and storage failures without exposing artifact bytes', async () => {
    const execution = harness();
    vi.mocked(execution.ports.execute).mockRejectedValueOnce(
      new Error(Buffer.from(bytes).toString()),
    );
    await expect(storeSupplySbom(identity, execution.ports)).rejects.toMatchObject({
      reason: 'execution_failed',
    });
    expect(execution.ports.store).not.toHaveBeenCalled();

    const storage = harness();
    vi.mocked(storage.ports.store).mockRejectedValueOnce(new Error(Buffer.from(bytes).toString()));
    await expect(storeSupplySbom(identity, storage.ports)).rejects.toMatchObject({
      reason: 'storage_unavailable',
    });
  });

  it('requires an acknowledgment matching identity, digest and size', async () => {
    const h = harness();
    vi.mocked(h.ports.store).mockImplementationOnce(async (input) => ({
      status: 'stored',
      identity: {
        ...input.identity,
        binding: { ...input.identity.binding, tenantId: '55555555-5555-5555-5555-555555555555' },
      },
      sha256: input.sha256,
      byteLength: input.bytes.byteLength,
    }));
    await expect(storeSupplySbom(identity, h.ports)).rejects.toMatchObject({
      reason: 'storage_mismatch',
    });
  });

  it('honors cancellation before execution and after it completes', async () => {
    const h = harness();
    const controller = new AbortController();
    controller.abort();
    await expect(storeSupplySbom(identity, h.ports, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(h.ports.execute).not.toHaveBeenCalled();

    const late = harness();
    const signal = new AbortController();
    vi.mocked(late.ports.execute).mockImplementationOnce(async (input) => {
      signal.abort();
      return { status: 'succeeded', identity: input.identity, bytes };
    });
    await expect(storeSupplySbom(identity, late.ports, signal.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(late.ports.store).not.toHaveBeenCalled();
  });
});
