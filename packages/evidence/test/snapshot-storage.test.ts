import { createCipheriv, createDecipheriv } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AdmittedCaptureReader } from '@ctr/db';
import type { KeyService } from '../src/envelope.js';
import {
  createSnapshotStorage,
  snapshotObjectKey,
  SnapshotStorageError,
} from '../src/snapshot-storage.js';
import type { EvidenceObjectStore } from '../src/runtime.js';

const tenant = '11111111-1111-4111-8111-111111111111';
const otherTenant = '99999999-9999-4999-8999-999999999999';
const runId = '22222222-2222-4222-8222-222222222222';
const snapshotId = '33333333-3333-4333-8333-333333333333';
const headSha = 'a'.repeat(40);
const expiresAt = '2030-01-02T00:00:00.000Z';
const document = '{"schemaVersion":1,"capture":"synthetic"}';

function harness() {
  const objects = new Map<string, Uint8Array>();
  const wrappingKey = Buffer.alloc(32, 0x71);
  let counter = 0;
  const keys: KeyService = {
    generate: vi.fn(async (context) => {
      const plaintext = Buffer.alloc(32, ++counter);
      const nonce = Buffer.alloc(12, counter);
      const cipher = createCipheriv('aes-256-gcm', wrappingKey, nonce);
      cipher.setAAD(Buffer.from(JSON.stringify(context)));
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      return {
        plaintext,
        wrapped: Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]),
        keyId: 'test-key',
      };
    }),
    unwrap: vi.fn(async (wrapped, keyId, context) => {
      if (keyId !== 'test-key') throw new Error('unknown key');
      const bytes = Buffer.from(wrapped);
      const decipher = createDecipheriv('aes-256-gcm', wrappingKey, bytes.subarray(0, 12));
      decipher.setAAD(Buffer.from(JSON.stringify(context)));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
    }),
  };
  const objectStore: EvidenceObjectStore = {
    putIfAbsent: vi.fn(async (key, bytes) => {
      if (objects.has(key)) return 'exists' as const;
      objects.set(key, Buffer.from(bytes));
      return 'created' as const;
    }),
    read: vi.fn(async (key) => objects.get(key) && Buffer.from(objects.get(key)!)),
  };
  const reader: Pick<AdmittedCaptureReader, 'read'> = {
    read: vi.fn(async ({ tenantId, runId: suppliedRun, expectedHeadSha }) => {
      if (expectedHeadSha !== headSha)
        throw Object.assign(new Error('stale'), { reason: 'not_ready' });
      return {
        binding: {
          tenantId,
          runId: suppliedRun,
          snapshotId,
          repositoryId: 'repo',
          pullNumber: 1,
          headSha,
          app: 'review' as const,
          installationId: 'install',
          githubAppId: 1,
          githubInstallationId: 2,
          githubRepositoryId: 3,
          owner: 'owner',
          repo: 'repo',
        },
        capture: {
          tenantId,
          runId: suppliedRun,
          snapshotId,
          repositoryId: 'repo',
          pullNumber: 1,
          headSha,
          app: 'review' as const,
          installationId: 'install',
          githubAppId: 1,
          document,
          contentHash: (await import('node:crypto'))
            .createHash('sha256')
            .update(document)
            .digest('hex'),
        },
      };
    }),
  };
  return {
    objects,
    objectStore,
    reader,
    keys,
    make: () =>
      createSnapshotStorage({
        captures: reader,
        objects: objectStore,
        keys,
        now: () => Date.parse('2030-01-01T00:00:00.000Z'),
      }),
  };
}

const request = (tenantId = tenant, head = headSha) => ({
  tenantId,
  runId,
  headSha: head,
  expiresAt,
});

describe('encrypted admitted snapshot storage', () => {
  it('stores and replays a bounded receipt under tenant and run scoped keys', async () => {
    const state = harness();
    const storage = state.make();
    const receipt = await storage.store(request());
    expect(receipt).toMatchObject({
      tenantId: tenant,
      runId,
      headSha,
      snapshotId,
      byteLength: Buffer.byteLength(document),
      expiresAt,
    });
    expect(Object.keys(receipt).sort()).toEqual([
      'byteLength',
      'contentHash',
      'expiresAt',
      'headSha',
      'runId',
      'snapshotId',
      'tenantId',
    ]);
    expect(state.objects.has(snapshotObjectKey(receipt))).toBe(true);
    expect(
      Buffer.from(state.objects.get(snapshotObjectKey(receipt))!).includes(Buffer.from(document)),
    ).toBe(false);
    const saved = Buffer.from(state.objects.get(snapshotObjectKey(receipt))!);
    expect(await storage.store(request())).toEqual(receipt);
    expect(Buffer.from(state.objects.get(snapshotObjectKey(receipt))!)).toEqual(saved);
    expect(state.objectStore.putIfAbsent).toHaveBeenCalledTimes(2);
  });

  it('converges concurrent identical attempts on one immutable object', async () => {
    const state = harness();
    const storage = state.make();
    const [first, second] = await Promise.all([storage.store(request()), storage.store(request())]);
    expect(first).toEqual(second);
    expect(state.objects.size).toBe(1);
    expect(state.objectStore.putIfAbsent).toHaveBeenCalledTimes(2);
    expect(state.objectStore.read).toHaveBeenCalledTimes(2);
  });

  it('separates identical documents belonging to different tenants', async () => {
    const state = harness();
    const first = await state.make().store(request());
    const second = await state.make().store(request(otherTenant));
    expect(first.contentHash).toBe(second.contentHash);
    expect(snapshotObjectKey(first)).not.toBe(snapshotObjectKey(second));
    expect(state.objects.size).toBe(2);
  });

  it('rejects a stale head before writing anything', async () => {
    const state = harness();
    await expect(state.make().store(request(tenant, 'b'.repeat(40)))).rejects.toMatchObject({
      reason: 'invalid',
    });
    expect(state.objects.size).toBe(0);
    expect(state.objectStore.putIfAbsent).not.toHaveBeenCalled();
  });

  it('fails when readback is missing', async () => {
    const state = harness();
    vi.spyOn(state.objectStore, 'read').mockResolvedValue(undefined);
    await expect(state.make().store(request())).rejects.toBeInstanceOf(SnapshotStorageError);
    await expect(state.make().store(request())).rejects.toMatchObject({ reason: 'unavailable' });
  });

  it('converges after an interrupted write when the immutable object exists', async () => {
    const state = harness();
    vi.spyOn(state.objectStore, 'putIfAbsent').mockImplementationOnce(async (key, bytes) => {
      state.objects.set(key, Buffer.from(bytes));
      throw new Error('write response lost');
    });
    const receipt = await state.make().store(request());
    expect(receipt.snapshotId).toBe(snapshotId);
    expect(state.objects.size).toBe(1);
  });

  it('rejects conflicting existing content without replacing it', async () => {
    const state = harness();
    const key = snapshotObjectKey({ tenantId: tenant, runId, headSha, snapshotId });
    state.objects.set(key, Buffer.from('not-the-bound-envelope'));
    await expect(state.make().store(request())).rejects.toMatchObject({ reason: 'conflict' });
    expect(Buffer.from(state.objects.get(key)!)).toEqual(Buffer.from('not-the-bound-envelope'));
  });
});
