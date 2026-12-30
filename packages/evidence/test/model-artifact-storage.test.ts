import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { EvidenceObjectStore } from '../src/runtime.js';
import { MAX_EVIDENCE_PLAINTEXT_BYTES, type KeyService } from '../src/envelope.js';
import {
  createModelArtifactStorage,
  ModelArtifactStorageError,
  type ModelArtifactInput,
} from '../src/model-artifact-storage.js';

const base = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  reviewRunId: '22222222-2222-4222-8222-222222222222',
  headSha: 'a'.repeat(40),
  artifactId: '33333333-3333-4333-8333-333333333333',
  expiresAt: '2030-01-02T03:04:05.000Z',
};

function harness() {
  const wrappingKey = randomBytes(32);
  let seq = 0;
  const keys: KeyService = {
    async generate(context) {
      const plaintext = randomBytes(32);
      const nonce = Buffer.alloc(12, ++seq);
      const cipher = createCipheriv('aes-256-gcm', wrappingKey, nonce);
      cipher.setAAD(Buffer.from(JSON.stringify(context)));
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      return {
        plaintext,
        wrapped: Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]),
        keyId: 'test-key',
      };
    },
    async unwrap(wrapped, keyId, context) {
      if (keyId !== 'test-key') throw new Error('key unavailable');
      const bytes = Buffer.from(wrapped);
      const decipher = createDecipheriv('aes-256-gcm', wrappingKey, bytes.subarray(0, 12));
      decipher.setAAD(Buffer.from(JSON.stringify(context)));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
    },
  };
  const map = new Map<string, Uint8Array>();
  const objects: EvidenceObjectStore = {
    async putIfAbsent(key, bytes) {
      if (map.has(key)) return 'exists';
      map.set(key, Buffer.from(bytes));
      return 'created';
    },
    async read(key) {
      const bytes = map.get(key);
      return bytes && Buffer.from(bytes);
    },
  };
  const storage = createModelArtifactStorage({
    objects,
    keys,
    now: () => Date.parse('2029-01-01T00:00:00.000Z'),
  });
  return { storage, objects, map };
}

const input = (
  kind: 'prompt' | 'response',
  body = Buffer.from(`private-${kind}`),
): ModelArtifactInput => ({
  ...base,
  kind,
  body,
});

describe('internal model artifact storage', () => {
  it.each(['prompt', 'response'] as const)(
    'stores and verifies a %s with kind-specific tenant path',
    async (kind) => {
      const h = harness();
      const receipt = await h.storage.write(input(kind));
      expect(receipt).toMatchObject({
        ...base,
        kind,
        byteLength: Buffer.byteLength(`private-${kind}`),
      });
      expect(JSON.stringify(receipt)).not.toContain(`private-${kind}`);
      const [key, encrypted] = [...h.map.entries()][0]!;
      expect(key).toContain(`tenants/${base.tenantId}/model-artifacts/${kind}/`);
      expect(Buffer.from(encrypted).includes(Buffer.from(`private-${kind}`))).toBe(false);
    },
  );

  it('allows concurrent identical writes and rejects changed bytes at the same identity', async () => {
    const h = harness();
    const same = input('prompt');
    const receipts = await Promise.all([h.storage.write(same), h.storage.write(same)]);
    expect(receipts).toHaveLength(2);
    await expect(
      h.storage.write(input('prompt', Buffer.from('changed private body'))),
    ).rejects.toMatchObject({
      reason: 'conflict',
      message: 'Model artifact storage conflict',
    });
  });

  it('isolates tenant identity and keeps prompt and response locations distinct', async () => {
    const h = harness();
    await h.storage.write(input('prompt'));
    await h.storage.write(input('response'));
    await h.storage.write({ ...input('prompt'), tenantId: '44444444-4444-4444-8444-444444444444' });
    expect(h.map.size).toBe(3);
    expect(new Set(h.map.keys()).size).toBe(3);
  });

  it('refuses encrypted readback bound to another tenant', async () => {
    const h = harness();
    const otherTenant = '44444444-4444-4444-8444-444444444444';
    await h.storage.write({ ...input('prompt'), tenantId: otherTenant });
    const otherKey = [...h.map.keys()][0]!;
    const expectedKey = otherKey.replace(otherTenant, base.tenantId);
    h.map.set(expectedKey, h.map.get(otherKey)!);
    await expect(h.storage.write(input('prompt'))).rejects.toMatchObject({ reason: 'conflict' });
  });

  it('does not acknowledge interrupted readback and keeps the failure generic', async () => {
    const h = harness();
    vi.spyOn(h.objects, 'read').mockRejectedValue(
      new Error('private prompt content leaked by adapter'),
    );
    await expect(h.storage.write(input('prompt'))).rejects.toMatchObject({
      reason: 'unavailable',
      message: 'Model artifact storage unavailable',
    });
  });

  it('rejects malformed required metadata and expired input before writing', async () => {
    const h = harness();
    const cases: ModelArtifactInput[] = [
      { ...input('prompt'), tenantId: 'wrong-tenant' },
      { ...input('response'), reviewRunId: '' },
      { ...input('prompt'), headSha: 'bad-head' },
      { ...input('response'), artifactId: '' },
      { ...input('prompt'), expiresAt: '2020-01-01T00:00:00.000Z' },
    ];
    for (const value of cases)
      await expect(h.storage.write(value)).rejects.toBeInstanceOf(ModelArtifactStorageError);
    expect(h.map.size).toBe(0);
  });

  it('enforces the encrypted plaintext byte limit', async () => {
    const h = harness();
    await expect(
      h.storage.write(input('prompt', Buffer.alloc(MAX_EVIDENCE_PLAINTEXT_BYTES))),
    ).rejects.toMatchObject({
      reason: 'invalid',
    });
    expect(h.map.size).toBe(0);
  });

  it('accepts the largest body that fits with the authenticated kind byte', async () => {
    const h = harness();
    const receipt = await h.storage.write(
      input('response', Buffer.alloc(MAX_EVIDENCE_PLAINTEXT_BYTES - 1, 0x61)),
    );
    expect(receipt.byteLength).toBe(MAX_EVIDENCE_PLAINTEXT_BYTES - 1);
  });
});
