import { createHash } from 'node:crypto';
import {
  SUPPLY_SBOM_MAX_BYTES,
  type SupplySbomIdentity,
  type SupplySbomReceipt,
} from './supply-sbom.js';

export interface SupplySbomReadbackExpectation {
  readonly identity: SupplySbomIdentity;
  readonly expectedByteLength: number;
  readonly expectedSha256: string;
}

export interface SupplySbomReadInput {
  readonly identity: SupplySbomIdentity;
  readonly maxBytes: number;
}

export type SupplySbomReadResult =
  | {
      readonly status: 'found';
      readonly identity: SupplySbomIdentity;
      readonly sha256: string;
      readonly byteLength: number;
      readonly bytes: Uint8Array;
    }
  | { readonly status: 'missing' };

export interface SupplySbomReader {
  /** Reads opaque bytes scoped to the trusted original identity without mutating storage. */
  read(input: SupplySbomReadInput, signal?: AbortSignal): Promise<SupplySbomReadResult>;
}

export type SupplySbomReadbackUnresolvedReason =
  | 'invalid_request'
  | 'cancelled'
  | 'read_failed'
  | 'not_found'
  | 'invalid_object'
  | 'binding_mismatch'
  | 'content_mismatch';

export type SupplySbomReadbackResult =
  | {
      readonly status: 'verified';
      readonly receipt: SupplySbomReceipt;
    }
  | {
      readonly status: 'unresolved';
      readonly reason: SupplySbomReadbackUnresolvedReason;
    };

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const sha = /^[a-f0-9]{40}$/u;
const hash = /^[a-f0-9]{64}$/u;
const semver = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/u;
const configRef = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

function unresolved(reason: SupplySbomReadbackUnresolvedReason): SupplySbomReadbackResult {
  return Object.freeze({ status: 'unresolved' as const, reason });
}

function validIdentity(value: SupplySbomIdentity): boolean {
  return Boolean(
    value &&
    value.binding &&
    value.snapshot &&
    uuid.test(value.binding.tenantId) &&
    uuid.test(value.binding.reviewRunId) &&
    uuid.test(value.binding.artifactId) &&
    sha.test(value.binding.headSha) &&
    value.snapshot.tenantId === value.binding.tenantId &&
    value.snapshot.reviewRunId === value.binding.reviewRunId &&
    value.snapshot.headSha === value.binding.headSha &&
    uuid.test(value.snapshot.snapshotId) &&
    hash.test(value.snapshot.contentHash) &&
    value.tool === 'syft' &&
    typeof value.version === 'string' &&
    semver.test(value.version) &&
    typeof value.configurationRef === 'string' &&
    configRef.test(value.configurationRef),
  );
}

function copyIdentity(value: SupplySbomIdentity): SupplySbomIdentity {
  return Object.freeze({
    binding: Object.freeze({
      tenantId: value.binding.tenantId,
      reviewRunId: value.binding.reviewRunId,
      artifactId: value.binding.artifactId,
      headSha: value.binding.headSha,
    }),
    snapshot: Object.freeze({
      tenantId: value.snapshot.tenantId,
      reviewRunId: value.snapshot.reviewRunId,
      headSha: value.snapshot.headSha,
      snapshotId: value.snapshot.snapshotId,
      contentHash: value.snapshot.contentHash,
    }),
    tool: value.tool,
    version: value.version,
    configurationRef: value.configurationRef,
  });
}

function sameIdentity(left: SupplySbomIdentity, right: SupplySbomIdentity): boolean {
  return (
    left.binding.tenantId === right.binding.tenantId &&
    left.binding.reviewRunId === right.binding.reviewRunId &&
    left.binding.artifactId === right.binding.artifactId &&
    left.binding.headSha === right.binding.headSha &&
    left.snapshot.tenantId === right.snapshot.tenantId &&
    left.snapshot.reviewRunId === right.snapshot.reviewRunId &&
    left.snapshot.headSha === right.snapshot.headSha &&
    left.snapshot.snapshotId === right.snapshot.snapshotId &&
    left.snapshot.contentHash === right.snapshot.contentHash &&
    left.tool === right.tool &&
    left.version === right.version &&
    left.configurationRef === right.configurationRef
  );
}

/**
 * Verify a previously stored opaque Syft SBOM by reading it back through a scoped reader.
 * Returns only a matching receipt or a bounded unresolved outcome; never retries writes,
 * infers absence from read failure, fetches over the network, or exposes inventory bytes.
 */
export async function verifySupplySbomReadback(
  expectation: SupplySbomReadbackExpectation,
  reader: SupplySbomReader,
  signal?: AbortSignal,
): Promise<SupplySbomReadbackResult> {
  if (signal?.aborted) return unresolved('cancelled');

  let identity: SupplySbomIdentity;
  let expectedByteLength: number;
  let expectedSha256: string;
  try {
    if (
      !expectation ||
      !reader ||
      typeof reader.read !== 'function' ||
      !validIdentity(expectation.identity) ||
      typeof expectation.expectedByteLength !== 'number' ||
      !Number.isSafeInteger(expectation.expectedByteLength) ||
      expectation.expectedByteLength < 1 ||
      expectation.expectedByteLength > SUPPLY_SBOM_MAX_BYTES ||
      typeof expectation.expectedSha256 !== 'string' ||
      !hash.test(expectation.expectedSha256)
    ) {
      return unresolved('invalid_request');
    }
    identity = copyIdentity(expectation.identity);
    expectedByteLength = expectation.expectedByteLength;
    expectedSha256 = expectation.expectedSha256;
  } catch {
    return unresolved('invalid_request');
  }

  let rawResult: SupplySbomReadResult;
  try {
    rawResult = await reader.read(
      Object.freeze({ identity, maxBytes: SUPPLY_SBOM_MAX_BYTES }),
      signal,
    );
  } catch {
    return signal?.aborted ? unresolved('cancelled') : unresolved('read_failed');
  }
  if (signal?.aborted) return unresolved('cancelled');

  let returnedIdentity: SupplySbomIdentity;
  let returnedSha256: unknown;
  let returnedByteLength: unknown;
  let returnedBytes: unknown;
  try {
    if (!rawResult || typeof rawResult !== 'object') return unresolved('invalid_object');
    if (rawResult.status === 'missing') return unresolved('not_found');
    if (rawResult.status !== 'found') return unresolved('invalid_object');
    returnedIdentity = rawResult.identity;
    returnedSha256 = rawResult.sha256;
    returnedByteLength = rawResult.byteLength;
    returnedBytes = rawResult.bytes;
  } catch {
    return unresolved('invalid_object');
  }

  if (
    !returnedIdentity ||
    !validIdentity(returnedIdentity) ||
    !sameIdentity(identity, returnedIdentity)
  ) {
    return unresolved('binding_mismatch');
  }
  if (
    !(returnedBytes instanceof Uint8Array) ||
    returnedBytes.byteLength === 0 ||
    returnedBytes.byteLength > SUPPLY_SBOM_MAX_BYTES ||
    typeof returnedByteLength !== 'number' ||
    !Number.isSafeInteger(returnedByteLength) ||
    typeof returnedSha256 !== 'string' ||
    !hash.test(returnedSha256)
  ) {
    return unresolved('invalid_object');
  }

  const owned = Uint8Array.from(returnedBytes);
  if (
    returnedByteLength !== expectedByteLength ||
    owned.byteLength !== expectedByteLength ||
    returnedSha256 !== expectedSha256
  ) {
    return unresolved('content_mismatch');
  }

  const digest = createHash('sha256').update(owned).digest('hex');
  if (digest !== expectedSha256) return unresolved('content_mismatch');

  return Object.freeze({
    status: 'verified' as const,
    receipt: Object.freeze({
      status: 'stored' as const,
      identity,
      sha256: digest,
      byteLength: owned.byteLength,
    }),
  });
}
