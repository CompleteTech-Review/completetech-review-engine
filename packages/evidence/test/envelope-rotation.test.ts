import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  EnvelopeError,
  openEnvelope,
  rotateEnvelope,
  sealEnvelope,
  type EnvelopeContext,
  type KeyService,
  type RewrapOperation,
} from '../src/envelope.js';

const plaintext = Buffer.from('rotation preserves authenticated evidence');
const context: EnvelopeContext = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  reviewRunId: '22222222-2222-4222-8222-222222222222',
  headSha: 'a'.repeat(40),
  artifactId: '33333333-3333-4333-8333-333333333333',
  plaintextDigest: createHash('sha256').update(plaintext).digest('hex'),
  expiresAt: '2030-01-02T03:04:05.000Z',
};

function setup() {
  const dataKey = randomBytes(32);
  const unwrapped: Uint8Array[] = [];
  const keyIds = new Map<string, string>([
    ['source-wrapped', 'source-key'],
    ['destination-wrapped', 'destination-key'],
    ['third-wrapped', 'third-key'],
  ]);
  const keys: KeyService = {
    async generate() {
      return {
        plaintext: Buffer.from(dataKey),
        wrapped: Buffer.from('source-wrapped'),
        keyId: 'source-key',
      };
    },
    async unwrap(wrapped, keyId) {
      if (keyIds.get(Buffer.from(wrapped).toString()) !== keyId) throw new Error('key unavailable');
      const key = Buffer.from(dataKey);
      unwrapped.push(key);
      return key;
    },
  };
  const rewrap: RewrapOperation = async (_wrapped, source, destination) => {
    if (source !== 'source-key' || destination !== 'destination-key')
      throw new Error('key unavailable');
    return Buffer.from('destination-wrapped');
  };
  return { keys, rewrap, unwrapped };
}

function document(bytes: Uint8Array) {
  return JSON.parse(Buffer.from(bytes).toString()) as Record<string, unknown>;
}

describe('authenticated evidence envelope rotation', () => {
  it('preserves authenticated payload fields and supports overlapping source and destination reads', async () => {
    const { keys, rewrap, unwrapped } = setup();
    const original = await sealEnvelope(plaintext, context, keys);
    const rotated = await rotateEnvelope(
      original,
      context,
      'source-key',
      'destination-key',
      keys,
      rewrap,
    );
    const before = document(original);
    const after = document(rotated);
    expect(after).toMatchObject({
      version: before.version,
      context: before.context,
      nonce: before.nonce,
      tag: before.tag,
      ciphertext: before.ciphertext,
      keyId: 'destination-key',
      wrappedKey: Buffer.from('destination-wrapped').toString('base64'),
    });
    expect(await openEnvelope(original, context, keys)).toEqual(plaintext);
    expect(await openEnvelope(rotated, context, keys)).toEqual(plaintext);
    expect(unwrapped.every((key) => key.every((byte) => byte === 0))).toBe(true);
  });

  it('allows a later retry to rotate the destination key again', async () => {
    const { keys, rewrap } = setup();
    const original = await sealEnvelope(plaintext, context, keys);
    const first = await rotateEnvelope(
      original,
      context,
      'source-key',
      'destination-key',
      keys,
      rewrap,
    );
    const secondRewrap: RewrapOperation = async (_wrapped, source, destination) => {
      expect(source).toBe('destination-key');
      expect(destination).toBe('third-key');
      return Buffer.from('third-wrapped');
    };
    const second = await rotateEnvelope(
      first,
      context,
      'destination-key',
      'third-key',
      keys,
      secondRewrap,
    );
    expect(document(second).keyId).toBe('third-key');
  });

  it('rejects mismatched context before rewrapping', async () => {
    const { keys, rewrap } = setup();
    const original = await sealEnvelope(plaintext, context, keys);
    const operation = vi.fn(rewrap);
    await expect(
      rotateEnvelope(
        original,
        { ...context, tenantId: '44444444-4444-4444-8444-444444444444' },
        'source-key',
        'destination-key',
        keys,
        operation,
      ),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    expect(operation).not.toHaveBeenCalled();
  });

  it('rejects unavailable destination and leaves original bytes unchanged', async () => {
    const { keys, rewrap } = setup();
    const original = await sealEnvelope(plaintext, context, keys);
    const snapshot = Buffer.from(original);
    const unavailable: RewrapOperation = async () => {
      throw new Error('destination unavailable');
    };
    await expect(
      rotateEnvelope(original, context, 'source-key', 'destination-key', keys, unavailable),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect(Buffer.from(original)).toEqual(snapshot);
    expect(rewrap).toBeTypeOf('function');
  });

  it('cancels after a completed rewrap and leaves original bytes unchanged', async () => {
    const { keys } = setup();
    const original = await sealEnvelope(plaintext, context, keys);
    const snapshot = Buffer.from(original);
    const controller = new AbortController();
    const cancelAfterRewrap: RewrapOperation = async () => {
      controller.abort();
      return Buffer.from('destination-wrapped');
    };
    await expect(
      rotateEnvelope(
        original,
        context,
        'source-key',
        'destination-key',
        keys,
        cancelAfterRewrap,
        controller.signal,
      ),
    ).rejects.toMatchObject({ reason: 'cancelled' });
    expect(Buffer.from(original)).toEqual(snapshot);
  });

  it('rejects a candidate that unwraps to different key material', async () => {
    const { keys } = setup();
    const original = await sealEnvelope(plaintext, context, keys);
    const wrongDestinationKeys: KeyService = {
      ...keys,
      async unwrap(wrapped, keyId, binding, signal) {
        if (keyId === 'destination-key') return randomBytes(32);
        return keys.unwrap(wrapped, keyId, binding, signal);
      },
    };
    const originalSnapshot = Buffer.from(original);
    await expect(
      rotateEnvelope(
        original,
        context,
        'source-key',
        'destination-key',
        wrongDestinationKeys,
        async () => Buffer.from('destination-wrapped'),
      ),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    expect(Buffer.from(original)).toEqual(originalSnapshot);
  });

  it('rejects an envelope whose key identity is not the approved source', async () => {
    const { keys, rewrap } = setup();
    const original = await sealEnvelope(plaintext, context, keys);
    await expect(
      rotateEnvelope(original, context, 'different-source', 'destination-key', keys, rewrap),
    ).rejects.toBeInstanceOf(EnvelopeError);
  });
});
