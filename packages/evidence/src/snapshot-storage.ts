import { timingSafeEqual } from 'node:crypto';
import type { AdmittedCaptureReader } from '@ctr/db';
import { sealEnvelope, openEnvelope, type KeyService } from './envelope.js';
import { digest, type EvidenceObjectStore } from './runtime.js';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;

export class SnapshotStorageError extends Error {
  constructor(readonly reason: 'invalid' | 'conflict' | 'unavailable' | 'cancelled') {
    super(`Snapshot storage ${reason}`);
    this.name = 'SnapshotStorageError';
  }
}

export interface SnapshotStorageRequest {
  readonly tenantId: string;
  readonly runId: string;
  readonly headSha: string;
  readonly expiresAt: string;
}

export interface SnapshotStorageReceipt {
  readonly tenantId: string;
  readonly runId: string;
  readonly headSha: string;
  readonly snapshotId: string;
  readonly contentHash: string;
  readonly byteLength: number;
  readonly expiresAt: string;
}

export interface SnapshotStorageOptions {
  readonly captures: Pick<AdmittedCaptureReader, 'read'>;
  readonly objects: EvidenceObjectStore;
  readonly keys: KeyService;
  readonly now?: () => number;
}

export function snapshotObjectKey(
  value: Pick<SnapshotStorageReceipt, 'tenantId' | 'runId' | 'headSha' | 'snapshotId'>,
): string {
  return `tenants/${value.tenantId}/runs/${value.runId}/snapshots/${value.headSha}/${value.snapshotId}.json`;
}

/** Stores exact admitted capture bytes encrypted, and exposes no plaintext read operation. */
export function createSnapshotStorage(options: SnapshotStorageOptions) {
  const now = options.now ?? Date.now;
  return {
    async store(
      request: SnapshotStorageRequest,
      signal?: AbortSignal,
    ): Promise<SnapshotStorageReceipt> {
      if (signal?.aborted) throw new SnapshotStorageError('cancelled');
      if (
        !request ||
        !UUID.test(request.tenantId) ||
        !UUID.test(request.runId) ||
        !SHA.test(request.headSha) ||
        typeof request.expiresAt !== 'string'
      )
        throw new SnapshotStorageError('invalid');
      const expiry = Date.parse(request.expiresAt);
      if (
        !Number.isFinite(expiry) ||
        new Date(expiry).toISOString() !== request.expiresAt ||
        expiry <= now() ||
        expiry > now() + 30 * 86_400_000
      )
        throw new SnapshotStorageError('invalid');

      let plaintext: Buffer | undefined;
      try {
        const admitted = await options.captures.read(
          { tenantId: request.tenantId, runId: request.runId, expectedHeadSha: request.headSha },
          signal,
        );
        if (signal?.aborted) throw new SnapshotStorageError('cancelled');
        const { binding, capture } = admitted;
        if (
          binding.tenantId !== request.tenantId ||
          binding.runId !== request.runId ||
          binding.headSha !== request.headSha ||
          capture.tenantId !== request.tenantId ||
          capture.runId !== request.runId ||
          capture.headSha !== request.headSha ||
          capture.snapshotId !== binding.snapshotId ||
          !UUID.test(capture.snapshotId) ||
          typeof capture.document !== 'string' ||
          typeof capture.contentHash !== 'string' ||
          !DIGEST.test(capture.contentHash)
        )
          throw new SnapshotStorageError('invalid');
        const encoded = Buffer.from(capture.document, 'utf8');
        if (
          encoded.byteLength < 1 ||
          encoded.byteLength > MAX_SNAPSHOT_BYTES ||
          digest(encoded) !== capture.contentHash
        )
          throw new SnapshotStorageError('invalid');
        plaintext = encoded;
        const context = {
          tenantId: request.tenantId,
          reviewRunId: request.runId,
          headSha: request.headSha,
          artifactId: capture.snapshotId,
          plaintextDigest: capture.contentHash,
          expiresAt: request.expiresAt,
        };
        const key = snapshotObjectKey({ ...request, snapshotId: capture.snapshotId });
        const candidate = await sealEnvelope(plaintext, context, options.keys, signal);
        if (signal?.aborted) throw new SnapshotStorageError('cancelled');
        try {
          await options.objects.putIfAbsent(key, candidate, signal);
        } catch {
          // An interrupted conditional write may have committed. Readback decides.
        }
        if (signal?.aborted) throw new SnapshotStorageError('cancelled');
        const stored = await options.objects.read(key, signal);
        if (signal?.aborted) throw new SnapshotStorageError('cancelled');
        if (!stored || stored.byteLength < 1 || stored.byteLength > 6 * 1024 * 1024)
          throw new SnapshotStorageError('unavailable');
        let verified: Uint8Array;
        try {
          verified = await openEnvelope(stored, context, options.keys, signal);
        } catch {
          throw new SnapshotStorageError('conflict');
        }
        try {
          if (verified.byteLength !== plaintext.byteLength || !timingSafeEqual(verified, plaintext))
            throw new SnapshotStorageError('conflict');
        } finally {
          verified.fill(0);
        }
        return Object.freeze({
          tenantId: request.tenantId,
          runId: request.runId,
          headSha: request.headSha,
          snapshotId: capture.snapshotId,
          contentHash: capture.contentHash,
          byteLength: plaintext.byteLength,
          expiresAt: request.expiresAt,
        });
      } catch (error) {
        if (error instanceof SnapshotStorageError) throw error;
        if (signal?.aborted) throw new SnapshotStorageError('cancelled');
        const reason =
          error && typeof error === 'object' && 'reason' in error ? error.reason : undefined;
        if (reason === 'not_ready') throw new SnapshotStorageError('invalid');
        if (reason === 'conflict') throw new SnapshotStorageError('conflict');
        throw new SnapshotStorageError('unavailable');
      } finally {
        plaintext?.fill(0);
      }
    },
  };
}
