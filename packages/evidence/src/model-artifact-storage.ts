import { createHash } from 'node:crypto';
import {
  MAX_EVIDENCE_PLAINTEXT_BYTES,
  openEnvelope,
  sealEnvelope,
  type EnvelopeContext,
  type KeyService,
} from './envelope.js';
import type { EvidenceObjectStore } from './runtime.js';

export type ModelArtifactKind = 'prompt' | 'response';

export interface ModelArtifactInput {
  readonly tenantId: string;
  readonly reviewRunId: string;
  readonly headSha: string;
  readonly artifactId: string;
  readonly expiresAt: string;
  readonly kind: ModelArtifactKind;
  readonly body: Uint8Array;
}

export interface ModelArtifactReceipt {
  readonly tenantId: string;
  readonly reviewRunId: string;
  readonly headSha: string;
  readonly artifactId: string;
  readonly expiresAt: string;
  readonly kind: ModelArtifactKind;
  readonly byteLength: number;
}

export class ModelArtifactStorageError extends Error {
  constructor(readonly reason: 'invalid' | 'conflict' | 'unavailable' | 'cancelled') {
    super(`Model artifact storage ${reason}`);
    this.name = 'ModelArtifactStorageError';
  }
}

export interface ModelArtifactStorageOptions {
  readonly objects: EvidenceObjectStore;
  readonly keys: KeyService;
  readonly now?: () => number;
}

function safeFailure(error: unknown, signal?: AbortSignal): ModelArtifactStorageError {
  if (signal?.aborted) return new ModelArtifactStorageError('cancelled');
  if (error instanceof ModelArtifactStorageError) return error;
  return new ModelArtifactStorageError('unavailable');
}

function validate(input: ModelArtifactInput, now: number): Readonly<ModelArtifactInput> {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  if (
    !input ||
    !uuid.test(input.tenantId) ||
    !uuid.test(input.reviewRunId) ||
    !uuid.test(input.artifactId) ||
    !/^[0-9a-f]{40}$/.test(input.headSha) ||
    (input.kind !== 'prompt' && input.kind !== 'response') ||
    typeof input.expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(input.expiresAt)) ||
    new Date(input.expiresAt).toISOString() !== input.expiresAt ||
    Date.parse(input.expiresAt) <= now ||
    !(input.body instanceof Uint8Array) ||
    input.body.byteLength < 1 ||
    input.body.byteLength + 1 > MAX_EVIDENCE_PLAINTEXT_BYTES
  )
    throw new ModelArtifactStorageError('invalid');
  return Object.freeze({ ...input, body: Buffer.from(input.body) });
}

function objectKey(input: Readonly<ModelArtifactInput>): string {
  return `tenants/${input.tenantId}/model-artifacts/${input.kind}/${input.reviewRunId}/${input.headSha}/${input.artifactId}.enc`;
}

/** Stores already authorized artifacts. Authorization and opt-in collection belong to the caller. */
export function createModelArtifactStorage(options: ModelArtifactStorageOptions) {
  const now = options.now ?? Date.now;
  return {
    async write(input: ModelArtifactInput, signal?: AbortSignal): Promise<ModelArtifactReceipt> {
      let body: Buffer | undefined;
      let plaintext: Buffer | undefined;
      let opened: Uint8Array | undefined;
      let verifyingReadback = false;
      try {
        if (signal?.aborted) throw new ModelArtifactStorageError('cancelled');
        const checked = validate(input, now());
        body = checked.body as Buffer;
        const binding: EnvelopeContext = {
          tenantId: checked.tenantId,
          reviewRunId: checked.reviewRunId,
          headSha: checked.headSha,
          artifactId: checked.artifactId,
          plaintextDigest: createHash('sha256')
            .update(Buffer.concat([Buffer.from([checked.kind === 'prompt' ? 1 : 2]), body]))
            .digest('hex'),
          expiresAt: checked.expiresAt,
        };
        plaintext = Buffer.concat([Buffer.from([checked.kind === 'prompt' ? 1 : 2]), body]);
        const candidate = await sealEnvelope(plaintext, binding, options.keys, signal);
        await options.objects.putIfAbsent(objectKey(checked), candidate, signal);
        const stored = await options.objects.read(objectKey(checked), signal);
        if (!stored) throw new ModelArtifactStorageError('unavailable');
        verifyingReadback = true;
        opened = await openEnvelope(stored, binding, options.keys, signal);
        const expected = Buffer.concat([Buffer.from([checked.kind === 'prompt' ? 1 : 2]), body]);
        const actual = Buffer.from(opened);
        if (!actual.equals(expected)) throw new ModelArtifactStorageError('conflict');
        return Object.freeze({
          tenantId: checked.tenantId,
          reviewRunId: checked.reviewRunId,
          headSha: checked.headSha,
          artifactId: checked.artifactId,
          expiresAt: checked.expiresAt,
          kind: checked.kind,
          byteLength: body.byteLength,
        });
      } catch (error) {
        if (error instanceof ModelArtifactStorageError) throw error;
        // An authenticated readback mismatch, including a different body at the same identity, is a conflict.
        if (
          error &&
          typeof error === 'object' &&
          'reason' in error &&
          error.reason === 'invalid_input'
        ) {
          throw new ModelArtifactStorageError(verifyingReadback ? 'conflict' : 'invalid');
        }
        throw safeFailure(error, signal);
      } finally {
        body?.fill(0);
        plaintext?.fill(0);
        if (opened instanceof Uint8Array) opened.fill(0);
      }
    },
  };
}
