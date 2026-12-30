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
    binding: Object.freeze({ ...value.binding }),
    snapshot: Object.freeze({ ...value.snapshot }),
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
  if (!validIdentity(requestedIdentity)) throw new SupplySbomError('invalid_request');
  const identity = copyIdentity(requestedIdentity);

  let result: Awaited<ReturnType<SupplySbomPorts['execute']>>;
  try {
    result = await ports.execute({ identity, maxBytes: SUPPLY_SBOM_MAX_BYTES }, signal);
  } catch {
    check();
    throw new SupplySbomError('execution_failed');
  }
  check();
  if (!result || result.status !== 'succeeded') throw new SupplySbomError('execution_failed');
  if (
    !sameIdentity(identity, result.identity) ||
    !(result.bytes instanceof Uint8Array) ||
    result.bytes.byteLength === 0 ||
    result.bytes.byteLength > SUPPLY_SBOM_MAX_BYTES
  )
    throw new SupplySbomError('invalid_artifact');

  const bytes = Uint8Array.from(result.bytes);
  const digest = createHash('sha256').update(bytes).digest('hex');
  check();
  let acknowledgment: SupplySbomStorageAcknowledgment;
  try {
    acknowledgment = await ports.store({ identity, bytes, sha256: digest });
  } catch {
    throw new SupplySbomError('storage_unavailable');
  }
  if (
    !acknowledgment ||
    acknowledgment.status !== 'stored' ||
    !sameIdentity(identity, acknowledgment.identity) ||
    acknowledgment.sha256 !== digest ||
    acknowledgment.byteLength !== bytes.byteLength
  )
    throw new SupplySbomError('storage_mismatch');
  return Object.freeze({
    status: 'stored',
    identity,
    sha256: digest,
    byteLength: bytes.byteLength,
  });
}
