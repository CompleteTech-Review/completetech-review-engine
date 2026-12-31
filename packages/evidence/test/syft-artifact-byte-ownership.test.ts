import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  storeSupplySbom,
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

function recordingPorts(execute: SupplySbomPorts['execute'], ackIdentity = identity) {
  const stored: Array<{ identity: SupplySbomIdentity; bytes: Uint8Array; sha256: string }> = [];
  const ports: SupplySbomPorts = {
    execute,
    store: vi.fn(async (input) => {
      stored.push({
        identity: input.identity,
        bytes: Uint8Array.from(input.bytes),
        sha256: input.sha256,
      });
      return {
        status: 'stored' as const,
        identity: ackIdentity === identity ? input.identity : ackIdentity,
        sha256: input.sha256,
        byteLength: input.bytes.byteLength,
      };
    }),
  };
  return { ports, stored };
}

describe('Syft artifact byte ownership', () => {
  it('snapshots alternating requested identity getters once before validation', async () => {
    let tenantReads = 0;
    const changingIdentity = {
      ...identity,
      binding: {
        get tenantId() {
          tenantReads += 1;
          return tenantReads === 1
            ? identity.binding.tenantId
            : '55555555-5555-5555-5555-555555555555';
        },
        reviewRunId: identity.binding.reviewRunId,
        artifactId: identity.binding.artifactId,
        headSha: identity.binding.headSha,
      },
    } as SupplySbomIdentity;
    const { ports } = recordingPorts(async (input) => ({
      status: 'succeeded',
      identity: input.identity,
      bytes: Uint8Array.of(7),
    }));

    const receipt = await storeSupplySbom(changingIdentity, ports);
    expect(tenantReads).toBe(1);
    expect(receipt.identity.binding.tenantId).toBe(identity.binding.tenantId);
  });

  it('snapshots an alternating execution identity getter once before comparison', async () => {
    let tenantReads = 0;
    const executionIdentity = {
      ...identity,
      binding: {
        get tenantId() {
          tenantReads += 1;
          return tenantReads === 1 ? identity.binding.tenantId : 'invalid';
        },
        reviewRunId: identity.binding.reviewRunId,
        artifactId: identity.binding.artifactId,
        headSha: identity.binding.headSha,
      },
    } as SupplySbomIdentity;
    const { ports, stored } = recordingPorts(async () => ({
      status: 'succeeded',
      identity: executionIdentity,
      bytes: Uint8Array.of(1),
    }));

    await expect(storeSupplySbom(identity, ports)).resolves.toMatchObject({
      status: 'stored',
      identity,
      byteLength: 1,
    });
    expect(tenantReads).toBe(1);
    expect(stored).toHaveLength(1);
  });

  it('maps a malformed execution identity to invalid_artifact before storage', async () => {
    const malformed = {
      ...identity,
      get binding() {
        throw new Error('private execution detail');
      },
    } as unknown as SupplySbomIdentity;
    const { ports, stored } = recordingPorts(async () => ({
      status: 'succeeded',
      identity: malformed,
      bytes: Uint8Array.of(1),
    }));

    await expect(storeSupplySbom(identity, ports)).rejects.toMatchObject({
      name: 'SupplySbomError',
      reason: 'invalid_artifact',
      message: 'Supply SBOM invalid_artifact',
    });
    expect(stored).toHaveLength(0);
  });

  it('owns only the checked slice and ignores custom iteration', async () => {
    const backing = Uint8Array.of(91, 92, 11, 22, 33, 94, 95);
    const slice = backing.subarray(2, 5);
    const hostile = slice;
    Object.defineProperty(hostile, Symbol.iterator, {
      value: function* () {
        yield 200;
        yield 201;
      },
    });
    const { ports, stored } = recordingPorts(async (input) => ({
      status: 'succeeded',
      identity: input.identity,
      bytes: hostile,
    }));

    const receipt = await storeSupplySbom(identity, ports);
    const expected = Uint8Array.of(11, 22, 33);
    expect(stored[0]?.bytes).toEqual(expected);
    expect(stored[0]?.sha256).toBe(createHash('sha256').update(expected).digest('hex'));
    expect(receipt.byteLength).toBe(3);
  });

  it('reads the returned byte property once and rejects malformed acknowledgments', async () => {
    let reads = 0;
    const result = {
      status: 'succeeded',
      identity,
      get bytes() {
        reads += 1;
        return reads === 1 ? Uint8Array.of(3, 4) : new Uint8Array();
      },
    };
    const { ports } = recordingPorts(async () => result as never, {
      ...identity,
      binding: { ...identity.binding, tenantId: '55555555-5555-5555-5555-555555555555' },
    });

    await expect(storeSupplySbom(identity, ports)).rejects.toMatchObject({
      reason: 'storage_mismatch',
    });
    expect(reads).toBe(1);
  });

  it('maps a malformed acknowledgment identity to storage_mismatch without exposing getter errors', async () => {
    const malformed = {
      ...identity,
      get binding() {
        throw new Error('private acknowledgment detail');
      },
    } as unknown as SupplySbomIdentity;
    const { ports } = recordingPorts(
      async (input) => ({
        status: 'succeeded',
        identity: input.identity,
        bytes: Uint8Array.of(4),
      }),
      malformed,
    );

    await expect(storeSupplySbom(identity, ports)).rejects.toMatchObject({
      name: 'SupplySbomError',
      reason: 'storage_mismatch',
      message: 'Supply SBOM storage_mismatch',
    });
  });

  it('keeps concurrent tenant acknowledgments bound to their own request', async () => {
    const other: SupplySbomIdentity = {
      ...identity,
      binding: { ...identity.binding, tenantId: '55555555-5555-5555-5555-555555555555' },
      snapshot: { ...identity.snapshot, tenantId: '55555555-5555-5555-5555-555555555555' },
    };
    const pending: Array<() => void> = [];
    let storageCalls = 0;
    const ports: SupplySbomPorts = {
      execute: async (input) => ({
        status: 'succeeded',
        identity: input.identity,
        bytes: Uint8Array.of(8),
      }),
      store: (input) =>
        new Promise((resolve) => {
          const call = storageCalls++;
          pending.push(() =>
            resolve({
              status: 'stored',
              identity: call === 0 ? other : identity,
              sha256: input.sha256,
              byteLength: input.bytes.byteLength,
            }),
          );
        }),
    };
    const first = storeSupplySbom(identity, ports);
    const second = storeSupplySbom(other, ports);
    await vi.waitFor(() => expect(pending).toHaveLength(2));
    pending[0]!();
    pending[1]!();

    const outcomes = await Promise.allSettled([first, second]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['rejected', 'rejected']);
    expect(outcomes).toEqual([
      expect.objectContaining({
        reason: expect.objectContaining({ reason: 'storage_mismatch' }),
      }),
      expect.objectContaining({
        reason: expect.objectContaining({ reason: 'storage_mismatch' }),
      }),
    ]);
  });
});
