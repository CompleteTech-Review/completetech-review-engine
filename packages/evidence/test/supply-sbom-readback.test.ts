import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  SUPPLY_SBOM_MAX_BYTES,
  storeSupplySbom,
  type SupplySbomIdentity,
  type SupplySbomPorts,
} from '../src/supply-sbom.js';
import {
  verifySupplySbomReadback,
  type SupplySbomReadbackExpectation,
  type SupplySbomReader,
  type SupplySbomReadResult,
} from '../src/supply-sbom-readback.js';

const baseIdentity: SupplySbomIdentity = {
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

const originalBytes = Uint8Array.from([0, 255, 13, 10, 0, 128, 42, 7]);
const originalSha256 = sha256Hex(originalBytes);

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function makeExpectation(
  overrides: Partial<SupplySbomReadbackExpectation> = {},
): SupplySbomReadbackExpectation {
  return {
    identity: {
      binding: { ...baseIdentity.binding },
      snapshot: { ...baseIdentity.snapshot },
      tool: baseIdentity.tool,
      version: baseIdentity.version,
      configurationRef: baseIdentity.configurationRef,
    },
    expectedByteLength: originalBytes.byteLength,
    expectedSha256: originalSha256,
    ...overrides,
  };
}

function makeReader(result: SupplySbomReadResult): SupplySbomReader {
  return {
    read: vi.fn(async () => result),
  };
}

function cloneIdentity(identity: SupplySbomIdentity): SupplySbomIdentity {
  return {
    binding: { ...identity.binding },
    snapshot: { ...identity.snapshot },
    tool: identity.tool,
    version: identity.version,
    configurationRef: identity.configurationRef,
  };
}

describe('supply SBOM readback verification', () => {
  it('verifies an object that committed before store threw an ambiguous failure', async () => {
    const stored = new Map<
      string,
      { identity: SupplySbomIdentity; bytes: Uint8Array; sha256: string }
    >();
    const keyFor = (id: SupplySbomIdentity) =>
      `${id.binding.tenantId}:${id.binding.reviewRunId}:${id.binding.artifactId}:${id.snapshot.snapshotId}`;

    const ports: SupplySbomPorts = {
      execute: vi.fn(async (input) => ({
        status: 'succeeded' as const,
        identity: input.identity,
        bytes: originalBytes,
      })),
      store: vi.fn(async (input) => {
        stored.set(keyFor(input.identity), {
          identity: cloneIdentity(input.identity),
          bytes: Uint8Array.from(input.bytes),
          sha256: input.sha256,
        });
        throw new Error('simulated timeout after commit');
      }),
    };

    await expect(storeSupplySbom(baseIdentity, ports)).rejects.toMatchObject({
      reason: 'storage_unavailable',
    });

    const reader: SupplySbomReader = {
      read: vi.fn(async (input) => {
        const entry = stored.get(keyFor(input.identity));
        if (!entry) return { status: 'missing' as const };
        return {
          status: 'found' as const,
          identity: cloneIdentity(entry.identity),
          sha256: entry.sha256,
          byteLength: entry.bytes.byteLength,
          bytes: Uint8Array.from(entry.bytes),
        };
      }),
    };

    const result = await verifySupplySbomReadback(makeExpectation(), reader);
    expect(result).toEqual({
      status: 'verified',
      receipt: {
        status: 'stored',
        identity: baseIdentity,
        sha256: originalSha256,
        byteLength: originalBytes.byteLength,
      },
    });
    expect(Object.isFrozen(result)).toBe(true);
    if (result.status === 'verified') {
      expect(Object.isFrozen(result.receipt)).toBe(true);
      expect(Object.isFrozen(result.receipt.identity)).toBe(true);
      expect(result.receipt).not.toHaveProperty('bytes');
    }
    expect(JSON.stringify(result)).not.toContain(Buffer.from(originalBytes).toString('base64'));
    expect(ports.store).toHaveBeenCalledTimes(1);
    expect(reader.read).toHaveBeenCalledTimes(1);
    expect(reader.read).toHaveBeenCalledWith(
      { identity: baseIdentity, maxBytes: SUPPLY_SBOM_MAX_BYTES },
      undefined,
    );
  });

  it('returns unresolved not_found for a missing object without retrying', async () => {
    const reader = makeReader({ status: 'missing' });
    const result = await verifySupplySbomReadback(makeExpectation(), reader);
    expect(result).toEqual({ status: 'unresolved', reason: 'not_found' });
    expect(Object.isFrozen(result)).toBe(true);
    expect(reader.read).toHaveBeenCalledTimes(1);
  });

  it('rejects changed bytes of equal length whether metadata lies or matches the new bytes', async () => {
    const tampered = Uint8Array.from(originalBytes);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    expect(tampered.byteLength).toBe(originalBytes.byteLength);

    const lyingReader = makeReader({
      status: 'found',
      identity: cloneIdentity(baseIdentity),
      sha256: originalSha256,
      byteLength: tampered.byteLength,
      bytes: tampered,
    });
    const lyingResult = await verifySupplySbomReadback(makeExpectation(), lyingReader);
    expect(lyingResult).toEqual({ status: 'unresolved', reason: 'content_mismatch' });
    expect(JSON.stringify(lyingResult)).not.toContain(Buffer.from(tampered).toString('base64'));

    const honestReader = makeReader({
      status: 'found',
      identity: cloneIdentity(baseIdentity),
      sha256: sha256Hex(tampered),
      byteLength: tampered.byteLength,
      bytes: tampered,
    });
    const honestResult = await verifySupplySbomReadback(makeExpectation(), honestReader);
    expect(honestResult).toEqual({ status: 'unresolved', reason: 'content_mismatch' });
  });

  it('rejects a reader returning a different snapshot or contentHash', async () => {
    const otherSnapshot: SupplySbomIdentity = {
      ...cloneIdentity(baseIdentity),
      snapshot: {
        ...baseIdentity.snapshot,
        snapshotId: '55555555-5555-5555-5555-555555555555',
      },
    };
    const reader = makeReader({
      status: 'found',
      identity: otherSnapshot,
      sha256: originalSha256,
      byteLength: originalBytes.byteLength,
      bytes: Uint8Array.from(originalBytes),
    });
    expect(await verifySupplySbomReadback(makeExpectation(), reader)).toEqual({
      status: 'unresolved',
      reason: 'binding_mismatch',
    });

    const otherHash: SupplySbomIdentity = {
      ...cloneIdentity(baseIdentity),
      snapshot: { ...baseIdentity.snapshot, contentHash: 'c'.repeat(64) },
    };
    const hashReader = makeReader({
      status: 'found',
      identity: otherHash,
      sha256: originalSha256,
      byteLength: originalBytes.byteLength,
      bytes: Uint8Array.from(originalBytes),
    });
    expect(await verifySupplySbomReadback(makeExpectation(), hashReader)).toEqual({
      status: 'unresolved',
      reason: 'binding_mismatch',
    });
  });

  it('rejects a version mismatch and any other identity binding mismatch', async () => {
    const cases: Array<(id: SupplySbomIdentity) => SupplySbomIdentity> = [
      (id) => ({ ...id, version: '9.9.9' }),
      (id) => ({ ...id, configurationRef: 'supply-v2' }),
      (id) => ({
        ...id,
        binding: { ...id.binding, tenantId: '66666666-6666-6666-6666-666666666666' },
      }),
      (id) => ({
        ...id,
        binding: { ...id.binding, reviewRunId: '77777777-7777-7777-7777-777777777777' },
      }),
      (id) => ({
        ...id,
        binding: { ...id.binding, artifactId: '88888888-8888-8888-8888-888888888888' },
      }),
      (id) => ({
        ...id,
        binding: { ...id.binding, headSha: 'd'.repeat(40) },
      }),
      (id) => ({
        ...id,
        snapshot: { ...id.snapshot, tenantId: '66666666-6666-6666-6666-666666666666' },
      }),
      (id) => ({
        ...id,
        snapshot: { ...id.snapshot, reviewRunId: '77777777-7777-7777-7777-777777777777' },
      }),
      (id) => ({
        ...id,
        snapshot: { ...id.snapshot, headSha: 'd'.repeat(40) },
      }),
    ];

    for (const mutate of cases) {
      const reader = makeReader({
        status: 'found',
        identity: mutate(cloneIdentity(baseIdentity)),
        sha256: originalSha256,
        byteLength: originalBytes.byteLength,
        bytes: Uint8Array.from(originalBytes),
      });
      expect(await verifySupplySbomReadback(makeExpectation(), reader)).toEqual({
        status: 'unresolved',
        reason: 'binding_mismatch',
      });
    }
  });

  it('returns unresolved read_failed when the reader throws and never infers absence or leaks bytes', async () => {
    const secretMarker = 'sensitive-inventory-fragment';
    const reader: SupplySbomReader = {
      read: vi.fn(async () => {
        throw new Error(`${secretMarker}:${Buffer.from(originalBytes).toString('base64')}`);
      }),
    };
    const result = await verifySupplySbomReadback(makeExpectation(), reader);
    expect(result).toEqual({ status: 'unresolved', reason: 'read_failed' });
    expect(JSON.stringify(result)).not.toContain(secretMarker);
    expect(JSON.stringify(result)).not.toContain(Buffer.from(originalBytes).toString('base64'));
    expect(reader.read).toHaveBeenCalledTimes(1);
  });

  it('rejects empty, oversized, malformed or unexpected reader responses as invalid_object', async () => {
    const invalidResults: unknown[] = [
      null,
      { status: 'unexpected' },
      {
        status: 'found',
        identity: cloneIdentity(baseIdentity),
        sha256: originalSha256,
        byteLength: 0,
        bytes: new Uint8Array(),
      },
      {
        status: 'found',
        identity: cloneIdentity(baseIdentity),
        sha256: originalSha256,
        byteLength: SUPPLY_SBOM_MAX_BYTES + 1,
        bytes: new Uint8Array(SUPPLY_SBOM_MAX_BYTES + 1),
      },
      {
        status: 'found',
        identity: cloneIdentity(baseIdentity),
        sha256: originalSha256,
        byteLength: originalBytes.byteLength,
        bytes: 'not-a-uint8array',
      },
      {
        status: 'found',
        identity: cloneIdentity(baseIdentity),
        sha256: 'NOT-A-HEX-DIGEST',
        byteLength: originalBytes.byteLength,
        bytes: Uint8Array.from(originalBytes),
      },
    ];

    for (const invalid of invalidResults) {
      const reader = makeReader(invalid as SupplySbomReadResult);
      expect(await verifySupplySbomReadback(makeExpectation(), reader)).toEqual({
        status: 'unresolved',
        reason: 'invalid_object',
      });
    }
  });

  it('rejects invalid expectations without invoking the reader', async () => {
    const reader = makeReader({ status: 'missing' });
    const badExpectations: SupplySbomReadbackExpectation[] = [
      makeExpectation({ expectedByteLength: 0 }),
      makeExpectation({ expectedByteLength: -1 }),
      makeExpectation({ expectedByteLength: 1.5 }),
      makeExpectation({ expectedByteLength: SUPPLY_SBOM_MAX_BYTES + 1 }),
      makeExpectation({ expectedSha256: 'not-a-sha256' }),
      makeExpectation({
        identity: { ...cloneIdentity(baseIdentity), version: 'latest' },
      }),
    ];

    for (const bad of badExpectations) {
      expect(await verifySupplySbomReadback(bad, reader)).toEqual({
        status: 'unresolved',
        reason: 'invalid_request',
      });
    }
    expect(reader.read).not.toHaveBeenCalled();
  });

  it('snapshots expected inputs and returned bytes against concurrent mutation', async () => {
    const mutableExpectation = makeExpectation();
    const returnedBuffer = Uint8Array.from(originalBytes);
    const reader: SupplySbomReader = {
      read: vi.fn(async () => {
        (mutableExpectation.identity as { version: string }).version = '9.9.9';
        return {
          status: 'found' as const,
          identity: cloneIdentity(baseIdentity),
          sha256: originalSha256,
          byteLength: returnedBuffer.byteLength,
          bytes: returnedBuffer,
        };
      }),
    };

    const result = await verifySupplySbomReadback(mutableExpectation, reader);
    returnedBuffer.fill(0);
    expect(result).toEqual({
      status: 'verified',
      receipt: {
        status: 'stored',
        identity: baseIdentity,
        sha256: originalSha256,
        byteLength: originalBytes.byteLength,
      },
    });
  });

  it('honors cancellation before and after the read completes', async () => {
    const reader = makeReader({
      status: 'found',
      identity: cloneIdentity(baseIdentity),
      sha256: originalSha256,
      byteLength: originalBytes.byteLength,
      bytes: Uint8Array.from(originalBytes),
    });

    const pre = new AbortController();
    pre.abort();
    expect(await verifySupplySbomReadback(makeExpectation(), reader, pre.signal)).toEqual({
      status: 'unresolved',
      reason: 'cancelled',
    });
    expect(reader.read).not.toHaveBeenCalled();

    const post = new AbortController();
    const lateReader: SupplySbomReader = {
      read: vi.fn(async () => {
        post.abort();
        return {
          status: 'found' as const,
          identity: cloneIdentity(baseIdentity),
          sha256: originalSha256,
          byteLength: originalBytes.byteLength,
          bytes: Uint8Array.from(originalBytes),
        };
      }),
    };
    expect(await verifySupplySbomReadback(makeExpectation(), lateReader, post.signal)).toEqual({
      status: 'unresolved',
      reason: 'cancelled',
    });
  });
});
