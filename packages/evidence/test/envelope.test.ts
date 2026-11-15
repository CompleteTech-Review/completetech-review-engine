import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  EnvelopeError,
  MAX_ENVELOPE_BYTES,
  MAX_EVIDENCE_PLAINTEXT_BYTES,
  openEnvelope,
  sealEnvelope,
  type EnvelopeContext,
  type KeyService,
} from '../src/envelope.js';

const source = Buffer.from('sensitive evidence contents');
const context: EnvelopeContext = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  reviewRunId: '22222222-2222-4222-8222-222222222222',
  headSha: 'a'.repeat(40),
  artifactId: '33333333-3333-4333-8333-333333333333',
  plaintextDigest: createHash('sha256').update(source).digest('hex'),
  expiresAt: '2030-01-02T03:04:05.000Z',
};

function keyService() {
  const backing = randomBytes(32);
  const generated: Uint8Array[] = [];
  const unwrapped: Uint8Array[] = [];
  const contexts: Readonly<Record<string, string>>[] = [];
  const service: KeyService = {
    async generate(binding) {
      contexts.push(binding);
      const plaintext = Buffer.from(backing);
      generated.push(plaintext);
      return { plaintext, wrapped: Buffer.from('opaque wrapped key'), keyId: 'trusted-key-arn' };
    },
    async unwrap(wrapped, keyId, binding) {
      expect(Buffer.from(wrapped).toString()).toBe('opaque wrapped key');
      expect(keyId).toBe('trusted-key-arn');
      contexts.push(binding);
      const plaintext = Buffer.from(backing);
      unwrapped.push(plaintext);
      return plaintext;
    },
  };
  return { service, generated, unwrapped, contexts };
}

function modified(
  bytes: Uint8Array,
  mutate: (document: Record<string, unknown>) => void,
): Uint8Array {
  const document = JSON.parse(Buffer.from(bytes).toString()) as Record<string, unknown>;
  mutate(document);
  return Buffer.from(JSON.stringify(document));
}

describe('authenticated evidence envelope', () => {
  it('encrypts nondeterministically, roundtrips bytes, binds KMS context and wipes keys', async () => {
    const keys = keyService();
    const first = await sealEnvelope(source, context, keys.service);
    const second = await sealEnvelope(source, context, keys.service);
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(false);
    expect(Buffer.from(first).includes(source)).toBe(false);
    expect(await openEnvelope(first, context, keys.service)).toEqual(source);
    expect(keys.contexts).toEqual([
      { purpose: 'ctr-evidence-v1', ...context },
      { purpose: 'ctr-evidence-v1', ...context },
      { purpose: 'ctr-evidence-v1', ...context },
    ]);
    expect(
      [...keys.generated, ...keys.unwrapped].every((key) => key.every((byte) => byte === 0)),
    ).toBe(true);
    expect(source.toString()).toBe('sensitive evidence contents');
  });

  it.each([
    ['tenantId', '44444444-4444-4444-8444-444444444444'],
    ['reviewRunId', '55555555-5555-4555-8555-555555555555'],
    ['headSha', 'b'.repeat(40)],
    ['artifactId', '66666666-6666-4666-8666-666666666666'],
    ['plaintextDigest', 'c'.repeat(64)],
    ['expiresAt', '2031-01-02T03:04:05.000Z'],
  ])('rejects a substituted %s before unwrapping', async (field, value) => {
    const keys = keyService();
    const bytes = await sealEnvelope(source, context, keys.service);
    const unwrap = vi.spyOn(keys.service, 'unwrap');
    await expect(
      openEnvelope(bytes, { ...context, [field]: value }, keys.service),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    expect(unwrap).not.toHaveBeenCalled();
  });

  it.each(['nonce', 'tag', 'ciphertext'])('authenticates tampered %s', async (field) => {
    const keys = keyService();
    const bytes = await sealEnvelope(source, context, keys.service);
    const changed = modified(bytes, (document) => {
      const decoded = Buffer.from(document[field] as string, 'base64');
      decoded[0] = decoded[0]! ^ 1;
      document[field] = decoded.toString('base64');
    });
    await expect(openEnvelope(changed, context, keys.service)).rejects.toMatchObject({
      reason: 'invalid_input',
    });
    expect(keys.unwrapped[0]!.every((byte) => byte === 0)).toBe(true);
  });

  it('rejects changing both stored and expected context through the GCM authentication tag', async () => {
    const keys = keyService();
    const bytes = await sealEnvelope(source, context, keys.service);
    const forged = { ...context, headSha: 'd'.repeat(40) };
    const changed = modified(bytes, (document) => {
      document.context = forged;
    });
    await expect(openEnvelope(changed, forged, keys.service)).rejects.toMatchObject({
      reason: 'invalid_input',
    });
  });

  it('checks plaintext digest before requesting a data key', async () => {
    const keys = keyService();
    const generate = vi.spyOn(keys.service, 'generate');
    await expect(
      sealEnvelope(source, { ...context, plaintextDigest: '0'.repeat(64) }, keys.service),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    expect(generate).not.toHaveBeenCalled();
  });

  it('accepts the maximum payload and rejects oversized plaintext/envelopes', async () => {
    const bytes = Buffer.alloc(MAX_EVIDENCE_PLAINTEXT_BYTES, 7);
    const binding = {
      ...context,
      plaintextDigest: createHash('sha256').update(bytes).digest('hex'),
    };
    const keys = keyService();
    const encrypted = await sealEnvelope(bytes, binding, keys.service);
    expect(encrypted.byteLength).toBeLessThan(MAX_ENVELOPE_BYTES);
    const opened = await openEnvelope(encrypted, binding, keys.service);
    expect(opened).toBeInstanceOf(Uint8Array);
    expect(Buffer.from(opened.buffer, opened.byteOffset, opened.byteLength).equals(bytes)).toBe(
      true,
    );
    await expect(
      sealEnvelope(Buffer.alloc(MAX_EVIDENCE_PLAINTEXT_BYTES + 1), context, keys.service),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    await expect(
      openEnvelope(Buffer.alloc(MAX_ENVELOPE_BYTES + 1), context, keys.service),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
  });

  it.each([
    { tenantId: '../../other' },
    { headSha: 'A'.repeat(40) },
    { plaintextDigest: 'F'.repeat(64) },
    { expiresAt: '2030-01-02T03:04:05Z' },
    { expiresAt: 'not-a-date' },
    { extra: 'field' },
  ])('rejects invalid or noncanonical context %j', async (change) => {
    await expect(
      sealEnvelope(source, { ...context, ...change }, keyService().service),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
  });

  it.each([
    (document: Record<string, unknown>) => {
      document.version = 2;
    },
    (document: Record<string, unknown>) => {
      document.extra = 'field';
    },
    (document: Record<string, unknown>) => {
      document.nonce = Buffer.alloc(11).toString('base64');
    },
    (document: Record<string, unknown>) => {
      document.tag = Buffer.alloc(15).toString('base64');
    },
    (document: Record<string, unknown>) => {
      document.wrappedKey = '';
    },
    (document: Record<string, unknown>) => {
      document.ciphertext = 'AB==';
    },
    (document: Record<string, unknown>) => {
      document.ciphertext = '!!!!';
    },
    (document: Record<string, unknown>) => {
      document.keyId = 'key\nsecret';
    },
  ])('rejects invalid envelope shape/encoding before key service calls', async (mutate) => {
    const keys = keyService();
    const bytes = await sealEnvelope(source, context, keys.service);
    const unwrap = vi.spyOn(keys.service, 'unwrap');
    await expect(
      openEnvelope(modified(bytes, mutate), context, keys.service),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    expect(unwrap).not.toHaveBeenCalled();
  });

  it('rejects malformed JSON and invalid UTF-8', async () => {
    for (const value of [Buffer.from('{'), Buffer.from([0xff])]) {
      await expect(openEnvelope(value, context, keyService().service)).rejects.toMatchObject({
        reason: 'invalid_input',
      });
    }
  });

  it('snapshots caller-owned context and plaintext before awaiting a key', async () => {
    const keys = keyService();
    const mutableContext = { ...context };
    const mutablePlaintext = Buffer.from(source);
    const originalGenerate = keys.service.generate;
    keys.service.generate = async (binding, signal) => {
      mutableContext.headSha = 'f'.repeat(40);
      mutablePlaintext.fill(0);
      return originalGenerate(binding, signal);
    };
    const bytes = await sealEnvelope(mutablePlaintext, mutableContext, keys.service);
    expect(await openEnvelope(bytes, context, keys.service)).toEqual(source);
  });

  it('does not call key services for pre-aborted operations', async () => {
    const keys = keyService();
    const generate = vi.spyOn(keys.service, 'generate');
    const unwrap = vi.spyOn(keys.service, 'unwrap');
    const signal = AbortSignal.abort(new Error('sensitive abort cause'));
    await expect(sealEnvelope(source, context, keys.service, signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    await expect(
      openEnvelope(Buffer.from('not parsed'), context, keys.service, signal),
    ).rejects.toMatchObject({ reason: 'cancelled' });
    expect(generate).not.toHaveBeenCalled();
    expect(unwrap).not.toHaveBeenCalled();
  });

  it('cancels and wipes a generated key received after abort', async () => {
    const keys = keyService();
    const controller = new AbortController();
    const generate = keys.service.generate;
    keys.service.generate = async (binding, signal) => {
      const result = await generate(binding, signal);
      controller.abort(new Error('source secret'));
      return result;
    };
    await expect(
      sealEnvelope(source, context, keys.service, controller.signal),
    ).rejects.toMatchObject({ reason: 'cancelled' });
    expect(keys.generated[0]!.every((byte) => byte === 0)).toBe(true);
  });

  it('cancels and wipes an unwrapped key received after abort', async () => {
    const keys = keyService();
    const bytes = await sealEnvelope(source, context, keys.service);
    const controller = new AbortController();
    const unwrap = keys.service.unwrap;
    keys.service.unwrap = async (wrapped, keyId, binding, signal) => {
      const key = await unwrap(wrapped, keyId, binding, signal);
      controller.abort();
      return key;
    };
    await expect(
      openEnvelope(bytes, context, keys.service, controller.signal),
    ).rejects.toMatchObject({ reason: 'cancelled' });
    expect(keys.unwrapped[0]!.every((byte) => byte === 0)).toBe(true);
  });

  it('rejects invalid key material and wipes returned buffers', async () => {
    const keys = keyService();
    const wrong = Buffer.alloc(31, 5);
    keys.service.generate = async () => ({
      plaintext: wrong,
      wrapped: Buffer.from('wrapped'),
      keyId: 'key',
    });
    await expect(sealEnvelope(source, context, keys.service)).rejects.toMatchObject({
      reason: 'invalid_input',
    });
    expect(wrong.every((byte) => byte === 0)).toBe(true);
    const valid = keyService();
    const bytes = await sealEnvelope(source, context, valid.service);
    const wrongUnwrapped = Buffer.alloc(33, 9);
    valid.service.unwrap = async () => wrongUnwrapped;
    await expect(openEnvelope(bytes, context, valid.service)).rejects.toMatchObject({
      reason: 'invalid_input',
    });
    expect(wrongUnwrapped.every((byte) => byte === 0)).toBe(true);
  });

  it('never forwards key-service errors or their secrets', async () => {
    const keys = keyService();
    keys.service.generate = async () => {
      throw new Error('secret SDK credentials/body');
    };
    const result = await sealEnvelope(source, context, keys.service).catch(
      (error: unknown) => error,
    );
    expect(result).toBeInstanceOf(EnvelopeError);
    expect((result as Error).message).toBe('Evidence envelope unavailable');
    expect((result as Error).cause).toBeUndefined();
    const valid = keyService();
    const bytes = await sealEnvelope(source, context, valid.service);
    valid.service.unwrap = async () => {
      throw new Error('secret encrypted key');
    };
    await expect(openEnvelope(bytes, context, valid.service)).rejects.toThrow(
      'Evidence envelope unavailable',
    );
  });
});
