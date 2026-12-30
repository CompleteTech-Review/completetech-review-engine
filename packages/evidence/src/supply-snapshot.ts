import {
  storeSupplySbom,
  SupplySbomError,
  type SupplySbomIdentity,
  type SupplySbomPorts,
  type SupplySbomReceipt,
} from './supply-sbom.js';
import {
  runSupplyPackReports,
  validateSupplyPackRequest,
  type SupplyPackOutcome,
  type SupplyPackRequest,
} from './supply-pack.js';
import type { ToolPackPorts } from './tool-pack-runner.js';

export interface SupplySnapshotBundleRequest {
  readonly reports: SupplyPackRequest;
  readonly sbom: SupplySbomIdentity;
}

export interface SupplySnapshotBundlePorts {
  readonly reports: ToolPackPorts;
  readonly sbom: SupplySbomPorts;
}

export type SupplySnapshotSbomOutcome =
  | { readonly status: 'stored'; readonly receipt: SupplySbomReceipt }
  | {
      readonly status: 'failed';
      readonly reason: SupplySbomError['reason'];
    };

export interface SupplySnapshotBundleResult {
  readonly reports: readonly SupplyPackOutcome[];
  readonly sbom: SupplySnapshotSbomOutcome;
}

export class SupplySnapshotBundleError extends Error {
  constructor(readonly reason: 'invalid_request') {
    super(`Supply snapshot bundle ${reason}`);
    this.name = 'SupplySnapshotBundleError';
  }
}

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const sha = /^[a-f0-9]{40}$/u;
const hash = /^[a-f0-9]{64}$/u;
const semver = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/u;
const configRef = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;

function sameSnapshot(left: SupplyPackRequest['snapshot'], right: SupplySbomIdentity['snapshot']) {
  return (
    left.tenantId === right.tenantId &&
    left.reviewRunId === right.reviewRunId &&
    left.headSha === right.headSha &&
    left.snapshotId === right.snapshotId &&
    left.contentHash === right.contentHash
  );
}

function validateBundle(request: SupplySnapshotBundleRequest): void {
  const snapshot = request?.reports?.snapshot;
  const identity = request?.sbom;
  if (
    !snapshot ||
    !identity?.binding ||
    !identity.snapshot ||
    identity.tool !== 'syft' ||
    !sameSnapshot(snapshot, identity.snapshot) ||
    !uuid.test(identity.binding.tenantId) ||
    !uuid.test(identity.binding.reviewRunId) ||
    !uuid.test(identity.binding.artifactId) ||
    !sha.test(identity.binding.headSha) ||
    identity.binding.tenantId !== snapshot.tenantId ||
    identity.binding.reviewRunId !== snapshot.reviewRunId ||
    identity.binding.headSha !== snapshot.headSha ||
    !semver.test(identity.version) ||
    !configRef.test(identity.configurationRef) ||
    !Array.isArray(request.reports.tools) ||
    request.reports.tools.length === 0
  ) {
    throw new SupplySnapshotBundleError('invalid_request');
  }
  try {
    validateSupplyPackRequest(request.reports);
  } catch {
    throw new SupplySnapshotBundleError('invalid_request');
  }
  const artifactIds = new Set<string>();
  for (const selection of request.reports.tools) {
    const artifactId = selection?.binding?.artifactId;
    if (
      !selection?.binding ||
      !uuid.test(artifactId) ||
      artifactIds.has(artifactId) ||
      selection.binding.tenantId !== snapshot.tenantId ||
      selection.binding.reviewRunId !== snapshot.reviewRunId ||
      selection.binding.headSha !== snapshot.headSha
    ) {
      throw new SupplySnapshotBundleError('invalid_request');
    }
    artifactIds.add(artifactId);
  }
  if (artifactIds.has(identity.binding.artifactId)) {
    throw new SupplySnapshotBundleError('invalid_request');
  }
  if (
    !uuid.test(snapshot.tenantId) ||
    !uuid.test(snapshot.reviewRunId) ||
    !sha.test(snapshot.headSha) ||
    !uuid.test(snapshot.snapshotId) ||
    !hash.test(snapshot.contentHash)
  ) {
    throw new SupplySnapshotBundleError('invalid_request');
  }
}

/** Run normalized scanner reports and store one opaque Syft receipt for a single admitted snapshot. */
export async function runSupplySnapshotBundle(
  request: SupplySnapshotBundleRequest,
  ports: SupplySnapshotBundlePorts,
  signal?: AbortSignal,
): Promise<SupplySnapshotBundleResult> {
  let input: SupplySnapshotBundleRequest;
  try {
    input = structuredClone(request);
  } catch {
    throw new SupplySnapshotBundleError('invalid_request');
  }
  validateBundle(input);
  if (signal?.aborted) {
    return {
      reports: input.reports.tools.map(({ toolId }) => ({
        toolId,
        status: 'failed',
        reason: 'cancelled',
      })),
      sbom: { status: 'failed', reason: 'cancelled' },
    };
  }

  const [reports, sbom] = await Promise.all([
    runSupplyPackReports(input.reports, ports.reports, signal),
    storeSupplySbom(input.sbom, ports.sbom, signal).then(
      (receipt): SupplySnapshotSbomOutcome => ({ status: 'stored', receipt }),
      (error): SupplySnapshotSbomOutcome => ({
        status: 'failed',
        reason: error instanceof SupplySbomError ? error.reason : 'storage_unavailable',
      }),
    ),
  ]);
  return { reports, sbom };
}

export type { SupplyPackOutcome };
