import { createCipheriv, createDecipheriv } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createCachedToolPackExecutor } from '../src/cached-pack-executor.js';
import type { KeyService } from '../src/envelope.js';
import {
  artifactObjectKey,
  createEvidenceRuntime,
  digest,
  EvidenceRuntimeError,
  type EvidenceObjectStore,
  type EvidenceRuntimeOptions,
} from '../src/runtime.js';
import { runToolPackReport, type ToolPackRequest } from '../src/tool-pack-runner.js';
import { MemoryToolResultStore } from '../src/tool-result-cache.js';

type MetadataStore = EvidenceRuntimeOptions['metadata'];
type Binding = Parameters<MetadataStore['find']>[0];
type Reservation = Parameters<MetadataStore['reserve']>[0];
type Metadata = Awaited<ReturnType<MetadataStore['reserve']>>;
type Hook = () => void | Promise<void>;

const START = Date.parse('2030-01-01T00:00:00.000Z');
const expiresAt = new Date(START + 3_600_000).toISOString();
const tenantId = '11111111-1111-4111-8111-111111111111';
const headSha = 'c'.repeat(40);
const configDigest = 'a'.repeat(64);
const conflictingConfigDigest = 'd'.repeat(64);
const blobDigest = 'b'.repeat(64);

const originalBinding: Binding = {
  tenantId,
  reviewRunId: '22222222-2222-4222-8222-222222222222',
  headSha,
  artifactId: '33333333-3333-4333-8333-333333333333',
};
const freshBinding: Binding = {
  tenantId,
  reviewRunId: '55555555-5555-4555-8555-555555555555',
  headSha,
  artifactId: '66666666-6666-4666-8666-666666666666',
};

const rawReport = new TextEncoder().encode(
  JSON.stringify([
    {
      filePath: 'src/example.ts',
      messages: [
        {
          ruleId: 'no-console',
          severity: 2,
          message: 'Unexpected console statement.',
          line: 4,
          column: 1,
        },
      ],
      errorCount: 1,
      warningCount: 0,
    },
  ]),
);
const sourceDigest = digest(rawReport);

const pack = {
  schemaVersion: 1 as const,
  tools: { eslint: { version: '1.2.3', normalizer: 'eslint-json' as const } },
};

const sameBinding = (a: Binding, b: Binding) =>
  a.tenantId === b.tenantId &&
  a.reviewRunId === b.reviewRunId &&
  a.headSha === b.headSha &&
  a.artifactId === b.artifactId;

function makeRequest(
  binding: Binding,
  snapshotId: string,
  configurationRef = 'platform-eslint-v1',
): ToolPackRequest {
  return {
    pack,
    toolId: 'eslint',
    version: '1.2.3',
    configurationRef,
    snapshot: {
      tenantId: binding.tenantId,
      reviewRunId: binding.reviewRunId,
      headSha: binding.headSha,
      snapshotId,
      contentHash: blobDigest,
    },
    binding: { ...binding },
    expiresAt,
    changedFiles: [],
  };
}

/** Local unit-only ports modeled on runtime.test.ts; not KMS or durable storage. */
function storageHarness() {
  const hooks: { beforeFinalize?: Hook } = {};
  const rows = new Map<string, Metadata>();
  const objects = new Map<string, Uint8Array>();
  const putResults: Array<'created' | 'exists'> = [];
  const rowKey = (value: Binding) => `${value.tenantId}/${value.artifactId}`;

  const metadata: MetadataStore = {
    reserve: vi.fn(async (reservation: Reservation) => {
      const previous = rows.get(rowKey(reservation));
      if (
        previous &&
        (!sameBinding(previous, reservation) ||
          previous.plaintextDigest !== reservation.plaintextDigest ||
          previous.plaintextBytes !== reservation.plaintextBytes ||
          previous.expiresAt !== reservation.expiresAt)
      )
        throw Object.assign(new Error('not for runtime diagnostics'), { reason: 'conflict' });
      const row = previous ?? { ...reservation, status: 'pending' as const, cipherDigest: null };
      rows.set(rowKey(row), row);
      return { ...row };
    }),
    find: vi.fn(async (value: Binding) => {
      const row = rows.get(rowKey(value));
      return row && sameBinding(row, value) ? { ...row } : undefined;
    }),
    finalize: vi.fn(async (value: Binding, cipherDigest: string) => {
      await hooks.beforeFinalize?.();
      const row = rows.get(rowKey(value));
      if (!row || !sameBinding(row, value)) throw new Error('missing metadata');
      if (row.status === 'ready' && row.cipherDigest !== cipherDigest)
        throw Object.assign(new Error('not for runtime diagnostics'), { reason: 'conflict' });
      const ready = { ...row, status: 'ready' as const, cipherDigest };
      rows.set(rowKey(value), ready);
      return { ...ready };
    }),
  };

  const objectStore: EvidenceObjectStore = {
    putIfAbsent: vi.fn(async (key: string, bytes: Uint8Array) => {
      if (objects.has(key)) {
        putResults.push('exists');
        return 'exists';
      }
      objects.set(key, Buffer.from(bytes));
      putResults.push('created');
      return 'created';
    }),
    read: vi.fn(async (key: string) => {
      const value = objects.get(key);
      return value ? Buffer.from(value) : undefined;
    }),
  };

  const wrappingKey = Buffer.alloc(32, 0x73);
  let sequence = 0;
  const keyService: KeyService = {
    generate: vi.fn(async (context: Readonly<Record<string, string>>) => {
      const plaintext = Buffer.alloc(32, ++sequence);
      const nonce = Buffer.alloc(12, sequence);
      const cipher = createCipheriv('aes-256-gcm', wrappingKey, nonce);
      cipher.setAAD(Buffer.from(JSON.stringify(context)));
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      const wrapped = Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
      return { plaintext, wrapped, keyId: 'unit-only-wrapping-key' };
    }),
    unwrap: vi.fn(
      async (wrapped: Uint8Array, keyId: string, context: Readonly<Record<string, string>>) => {
        if (keyId !== 'unit-only-wrapping-key') throw new Error('unknown key');
        const bytes = Buffer.from(wrapped);
        const decipher = createDecipheriv('aes-256-gcm', wrappingKey, bytes.subarray(0, 12));
        decipher.setAAD(Buffer.from(JSON.stringify(context)));
        decipher.setAuthTag(bytes.subarray(12, 28));
        return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
      },
    ),
  };

  const runtime = createEvidenceRuntime({
    metadata,
    objects: objectStore,
    keys: keyService,
    capabilityKey: Buffer.alloc(32, 0x45),
    downloadOrigin: 'https://evidence.example.test',
    now: () => START,
  });

  const getRow = (binding: Binding) => rows.get(rowKey(binding));

  return {
    runtime,
    metadata,
    objectStore,
    keyService,
    objects,
    putResults,
    hooks,
    getRow,
  };
}

describe('pack storage cache recovery', () => {
  it('recovers an interrupted upload from cached bytes, isolates fresh bindings, and rejects conflicting pins', async () => {
    const storage = storageHarness();
    const store = new MemoryToolResultStore(rawReport.byteLength * 4);
    const execute = vi.fn(async () => ({
      status: 'succeeded' as const,
      report: Buffer.from(rawReport),
    }));
    const cachedExecute = createCachedToolPackExecutor({
      store,
      resolveDigests: (input) => ({
        configDigest:
          input.configurationRef === 'platform-eslint-v1' ? configDigest : conflictingConfigDigest,
        blobDigest: input.snapshot.contentHash,
      }),
      execute,
    });

    const originalRequest = makeRequest(originalBinding, '44444444-4444-4444-8444-444444444444');
    const originalKey = artifactObjectKey(originalBinding);

    // 1. Interrupt finalization after the encrypted object has been accepted.
    storage.hooks.beforeFinalize = () => {
      throw new Error('simulated finalization interruption');
    };
    await expect(
      runToolPackReport(originalRequest, {
        execute: cachedExecute,
        ingest: storage.runtime.ingest,
      }),
    ).rejects.toMatchObject({ name: 'EvidenceRuntimeError', reason: 'unavailable' });

    expect(execute).toHaveBeenCalledTimes(1);
    expect(store.metrics('eslint')).toEqual({ hits: 0, misses: 1, evictions: 0 });
    expect(store.bytesUsed).toBe(rawReport.byteLength);

    const pendingRow = storage.getRow(originalBinding);
    expect(pendingRow).toMatchObject({ status: 'pending', cipherDigest: null });
    expect(storage.objects.size).toBe(1);
    expect(storage.putResults).toEqual(['created']);
    expect(storage.keyService.generate).toHaveBeenCalledTimes(1);
    const acceptedCiphertext = Buffer.from(storage.objects.get(originalKey)!);

    await expect(storage.runtime.issueDownload(originalBinding)).rejects.toMatchObject({
      reason: 'denied',
    });

    // 2. Retry the same binding with the same store; cache hit skips execution and commits ready once.
    delete storage.hooks.beforeFinalize;
    const recovered = await runToolPackReport(originalRequest, {
      execute: cachedExecute,
      ingest: storage.runtime.ingest,
    });

    expect(execute).toHaveBeenCalledTimes(1);
    expect(store.metrics('eslint')).toEqual({ hits: 1, misses: 1, evictions: 0 });
    expect(storage.objectStore.putIfAbsent).toHaveBeenCalledTimes(1);
    expect(storage.putResults).toEqual(['created']);
    expect(storage.keyService.generate).toHaveBeenCalledTimes(1);
    expect(Buffer.from(storage.objects.get(originalKey)!).equals(acceptedCiphertext)).toBe(true);

    const readyRow = storage.getRow(originalBinding)!;
    expect(readyRow.status).toBe('ready');
    expect(readyRow.cipherDigest).toBe(digest(acceptedCiphertext));
    expect(recovered.evidence).toEqual(readyRow);

    const originalUrl = await storage.runtime.issueDownload(originalBinding);
    const originalPayload = JSON.parse(
      Buffer.from(await storage.runtime.download(originalUrl, originalBinding)).toString('utf8'),
    ) as Record<string, unknown>;
    expect(originalPayload).toMatchObject({
      schemaVersion: 1,
      sourceDigest,
      format: 'eslint-json',
      toolPack: {
        toolId: 'eslint',
        version: '1.2.3',
        normalizer: 'eslint-json',
        configurationRef: 'platform-eslint-v1',
        snapshot: originalRequest.snapshot,
      },
    });

    // 3. Repeat with a fresh run binding: cache hits, but the old receipt cannot satisfy it.
    const freshRequest = makeRequest(freshBinding, '77777777-7777-4777-8777-777777777777');
    const freshResult = await runToolPackReport(freshRequest, {
      execute: cachedExecute,
      ingest: storage.runtime.ingest,
    });

    expect(execute).toHaveBeenCalledTimes(1);
    expect(store.metrics('eslint')).toEqual({ hits: 2, misses: 1, evictions: 0 });
    expect(storage.objects.size).toBe(2);
    expect(storage.objectStore.putIfAbsent).toHaveBeenCalledTimes(2);
    expect(storage.putResults).toEqual(['created', 'created']);
    expect(storage.keyService.generate).toHaveBeenCalledTimes(2);
    expect(freshResult.evidence.status).toBe('ready');

    await expect(storage.runtime.download(originalUrl, freshBinding)).rejects.toMatchObject({
      reason: 'denied',
    });

    const freshUrl = await storage.runtime.issueDownload(freshBinding);
    const freshPayload = JSON.parse(
      Buffer.from(await storage.runtime.download(freshUrl, freshBinding)).toString('utf8'),
    ) as Record<string, unknown>;
    expect(freshPayload).toMatchObject({
      schemaVersion: 1,
      sourceDigest,
      format: 'eslint-json',
      toolPack: {
        toolId: 'eslint',
        version: '1.2.3',
        normalizer: 'eslint-json',
        configurationRef: 'platform-eslint-v1',
        snapshot: freshRequest.snapshot,
      },
    });

    // 4. Exercise a conflicting pin on the original identity without overwriting stored evidence.
    const conflictingRequest = makeRequest(
      originalBinding,
      originalRequest.snapshot.snapshotId,
      'platform-eslint-v2',
    );
    await expect(
      runToolPackReport(conflictingRequest, {
        execute: cachedExecute,
        ingest: storage.runtime.ingest,
      }),
    ).rejects.toThrow(EvidenceRuntimeError);
    await expect(
      runToolPackReport(conflictingRequest, {
        execute: cachedExecute,
        ingest: storage.runtime.ingest,
      }),
    ).rejects.toMatchObject({ reason: 'conflict' });

    expect(Buffer.from(storage.objects.get(originalKey)!).equals(acceptedCiphertext)).toBe(true);
    expect(storage.getRow(originalBinding)).toEqual(readyRow);
    expect(storage.objectStore.putIfAbsent).toHaveBeenCalledTimes(2);
    expect(storage.keyService.generate).toHaveBeenCalledTimes(2);

    const verifiedOriginal = JSON.parse(
      Buffer.from(await storage.runtime.download(originalUrl, originalBinding)).toString('utf8'),
    ) as Record<string, unknown>;
    expect(verifiedOriginal).toMatchObject({
      sourceDigest,
      toolPack: {
        configurationRef: 'platform-eslint-v1',
        snapshot: originalRequest.snapshot,
      },
    });
  });
});
