import { createHash } from 'node:crypto';
import type { AdmittedToolSnapshot } from './tool-pack-types.js';

export const SUPPLY_SBOM_MAX_BYTES = 4 * 1024 * 1024;

export interface SupplySbomIdentity {
  readonly binding: {
    readonly tenantId: string;
    readonly reviewRunId: string;
    readonly artifactId: string;
    readonly headSha: string;
  };
  readonly snapshot: AdmittedToolSnapshot;
  readonly tool: 'syft';
  readonly version: string;
  readonly configurationRef: string;
}

export interface SupplySbomExecutionInput {
  readonly identity: SupplySbomIdentity;
  readonly maxBytes: number;
}

export interface SupplySbomStoreInput {
  readonly identity: SupplySbomIdentity;
  readonly bytes: Uint8Array;
  readonly sha256: string;
}

export interface SupplySbomStorageAcknowledgment {
  readonly status: 'stored';
  readonly identity: SupplySbomIdentity;
  readonly sha256: string;
  readonly byteLength: number;
}

export interface SupplySbomPorts {
  /** Executes an already authorized, pinned Syft invocation and returns its claimed identity. */
  execute(
    input: SupplySbomExecutionInput,
    signal?: AbortSignal,
  ): Promise<
    | {
        readonly status: 'succeeded';
        readonly identity: SupplySbomIdentity;
        readonly bytes: Uint8Array;
      }
    | { readonly status: 'failed' }
  >;
  /** Stores opaque bytes and acknowledges the exact identity, digest and byte length. */
  store(input: SupplySbomStoreInput): Promise<SupplySbomStorageAcknowledgment>;
}

export interface SupplySbomReceipt {
  readonly status: 'stored';
  readonly identity: SupplySbomIdentity;
  readonly sha256: string;
  readonly byteLength: number;
}

export class SupplySbomError extends Error {
  constructor(
    readonly reason:
      | 'invalid_request'
      | 'cancelled'
      | 'execution_failed'
      | 'invalid_artifact'
      | 'storage_unavailable'
      | 'storage_mismatch',
  ) {
    super(`Supply SBOM ${reason}`);
    this.name = 'SupplySbomError';
  }
}

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const sha = /^[a-f0-9]{40}$/u;
const hash = /^[a-f0-9]{64}$/u;
const semver = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/u;
const configRef = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

function snapshotIdentity(value: unknown): SupplySbomIdentity | undefined {
  try {
    if (typeof value !== 'object' || value === null) return undefined;
    const candidate = value as Record<string, unknown>;
    const sourceBinding = candidate.binding;
    const sourceSnapshot = candidate.snapshot;
    if (
      typeof sourceBinding !== 'object' ||
      sourceBinding === null ||
      typeof sourceSnapshot !== 'object' ||
      sourceSnapshot === null
    )
      return undefined;

    const bindingSource = sourceBinding as Record<string, unknown>;
    const snapshotSource = sourceSnapshot as Record<string, unknown>;
    const binding = {
      tenantId: bindingSource.tenantId,
      reviewRunId: bindingSource.reviewRunId,
      artifactId: bindingSource.artifactId,
      headSha: bindingSource.headSha,
    };
    const snapshot = {
      tenantId: snapshotSource.tenantId,
      reviewRunId: snapshotSource.reviewRunId,
      headSha: snapshotSource.headSha,
      snapshotId: snapshotSource.snapshotId,
      contentHash: snapshotSource.contentHash,
    };
    const tool = candidate.tool;
    const version = candidate.version;
    const configurationRef = candidate.configurationRef;
    const copy = {
      binding: Object.freeze(binding),
      snapshot: Object.freeze(snapshot),
      tool,
      version,
      configurationRef,
    };
    if (
      typeof binding.tenantId !== 'string' ||
      typeof binding.reviewRunId !== 'string' ||
      typeof binding.artifactId !== 'string' ||
      typeof binding.headSha !== 'string' ||
      typeof snapshot.tenantId !== 'string' ||
      typeof snapshot.reviewRunId !== 'string' ||
      typeof snapshot.headSha !== 'string' ||
      typeof snapshot.snapshotId !== 'string' ||
      typeof snapshot.contentHash !== 'string' ||
      tool !== 'syft' ||
      typeof version !== 'string' ||
      typeof configurationRef !== 'string'
    )
      return undefined;
    const identity = copy as SupplySbomIdentity;
    return validSnapshotIdentity(identity) ? Object.freeze(identity) : undefined;
  } catch {
    return undefined;
  }
}

function validSnapshotIdentity(value: SupplySbomIdentity): boolean {
  return (
    uuid.test(value.binding.tenantId) &&
    uuid.test(value.binding.reviewRunId) &&
    uuid.test(value.binding.artifactId) &&
    sha.test(value.binding.headSha) &&
    value.snapshot.tenantId === value.binding.tenantId &&
    value.snapshot.reviewRunId === value.binding.reviewRunId &&
    value.snapshot.headSha === value.binding.headSha &&
    uuid.test(value.snapshot.snapshotId) &&
    hash.test(value.snapshot.contentHash) &&
    semver.test(value.version) &&
    configRef.test(value.configurationRef)
  );
}

function copyByteView(value: unknown): Uint8Array | undefined {
  try {
    if (!(value instanceof Uint8Array)) return undefined;
    const typedArrayPrototype = Object.getPrototypeOf(Uint8Array.prototype) as object;
    const buffer = Object.getOwnPropertyDescriptor(typedArrayPrototype, 'buffer')!.get!.call(
      value,
    ) as ArrayBuffer;
    const byteOffset = Object.getOwnPropertyDescriptor(
      typedArrayPrototype,
      'byteOffset',
    )!.get!.call(value) as number;
    const byteLength = Object.getOwnPropertyDescriptor(
      typedArrayPrototype,
      'byteLength',
    )!.get!.call(value) as number;
    if (byteLength === 0 || byteLength > SUPPLY_SBOM_MAX_BYTES) return undefined;
    const view = new Uint8Array(buffer, byteOffset, byteLength);
    const owned = new Uint8Array(byteLength);
    Uint8Array.prototype.set.call(owned, view);
    return owned;
  } catch {
    return undefined;
  }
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

/** Preserve and store one bounded opaque SBOM, returning only after an exact storage acknowledgment. */
export async function storeSupplySbom(
  requestedIdentity: SupplySbomIdentity,
  ports: SupplySbomPorts,
  signal?: AbortSignal,
): Promise<SupplySbomReceipt> {
  const check = () => {
    if (signal?.aborted) throw new SupplySbomError('cancelled');
  };
  check();
  const identity = snapshotIdentity(requestedIdentity);
  if (!identity) throw new SupplySbomError('invalid_request');

  let result: Awaited<ReturnType<SupplySbomPorts['execute']>>;
  try {
    result = await ports.execute({ identity, maxBytes: SUPPLY_SBOM_MAX_BYTES }, signal);
  } catch {
    check();
    throw new SupplySbomError('execution_failed');
  }
  check();
  let executionIdentity: unknown;
  let executionBytes: unknown;
  let executionStatus: unknown;
  try {
    if (!result || typeof result !== 'object') throw new Error();
    const returned = result as unknown as Record<string, unknown>;
    executionStatus = returned.status;
    executionIdentity = returned.identity;
    executionBytes = returned.bytes;
  } catch {
    throw new SupplySbomError('invalid_artifact');
  }
  if (executionStatus !== 'succeeded') throw new SupplySbomError('execution_failed');
  const claimedIdentity = snapshotIdentity(executionIdentity);
  const bytes = copyByteView(executionBytes);
  if (!claimedIdentity || !sameIdentity(identity, claimedIdentity) || !bytes)
    throw new SupplySbomError('invalid_artifact');
  const digest = createHash('sha256').update(bytes).digest('hex');
  check();
  let acknowledgment: SupplySbomStorageAcknowledgment;
  try {
    acknowledgment = await ports.store({ identity, bytes, sha256: digest });
  } catch {
    throw new SupplySbomError('storage_unavailable');
  }
  let acknowledgmentStatus: unknown;
  let acknowledgmentIdentity: unknown;
  let acknowledgmentDigest: unknown;
  let acknowledgmentByteLength: unknown;
  try {
    if (!acknowledgment || typeof acknowledgment !== 'object') throw new Error();
    acknowledgmentStatus = acknowledgment.status;
    acknowledgmentIdentity = acknowledgment.identity;
    acknowledgmentDigest = acknowledgment.sha256;
    acknowledgmentByteLength = acknowledgment.byteLength;
  } catch {
    throw new SupplySbomError('storage_mismatch');
  }
  const storedIdentity = snapshotIdentity(acknowledgmentIdentity);
  if (
    acknowledgmentStatus !== 'stored' ||
    !storedIdentity ||
    !sameIdentity(identity, storedIdentity) ||
    acknowledgmentDigest !== digest ||
    acknowledgmentByteLength !== bytes.byteLength
  )
    throw new SupplySbomError('storage_mismatch');
  return Object.freeze({
    status: 'stored',
    identity,
    sha256: digest,
    byteLength: bytes.byteLength,
  });
}
