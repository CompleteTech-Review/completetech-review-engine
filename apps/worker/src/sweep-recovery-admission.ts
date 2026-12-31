import { recoverOpenPullRequestHead } from '@ctr/db';
import type { SweepHead, SweepInstallation } from './open-pr-sweep.js';

export interface PullRequestIdentity {
  readonly tenantId: string;
  readonly installationId: string;
  readonly repositoryId: string;
  readonly pullNumber: number;
  readonly headSha: string;
}

export interface ResolvedPullRequest extends PullRequestIdentity {
  readonly pullRequestId: string;
}

export interface OpenPrHeadCandidate {
  readonly tenantId: string;
  readonly installationId: string;
  readonly pullRequestId: string;
  readonly headSha: string;
}

export interface ResolvedHeadSnapshot extends OpenPrHeadCandidate {
  readonly commitSnapshotId: string;
}

export interface HeadAdmissionReceipt {
  readonly status: 'admitted' | 'reused';
  readonly runId: string;
}

export interface SweepRecoveryAdmissionPorts {
  /** Resolve a numbered pull request to its internal ID, or undefined when missing. */
  readonly resolvePullRequest: (
    identity: PullRequestIdentity,
  ) => Promise<ResolvedPullRequest | undefined>;
  /** Resolve the snapshot bound to the pull request head, or undefined when missing. */
  readonly resolveSnapshot: (
    head: OpenPrHeadCandidate,
  ) => Promise<ResolvedHeadSnapshot | undefined>;
  /** Atomically reuse existing work for the processing key or admit it once. */
  readonly admitOnce: (
    processingKey: string,
    snapshot: ResolvedHeadSnapshot,
  ) => Promise<HeadAdmissionReceipt>;
}

function isUnpaddedId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function parseRecoveryOutcome(outcome: unknown): 'admitted' | 'reused' {
  if (!outcome || typeof outcome !== 'object' || Array.isArray(outcome)) {
    throw new Error('Open PR head recovery failed: invalid receipt');
  }
  const candidate = outcome as { readonly status?: unknown; readonly runId?: unknown };
  const status = candidate.status;
  if (status === 'admitted' || status === 'reused') {
    const receipt: { readonly status: 'admitted' | 'reused'; readonly runId: unknown } =
      Object.freeze({ status, runId: candidate.runId });
    if (!isUnpaddedId(receipt.runId)) {
      throw new Error('Open PR head recovery failed: invalid receipt');
    }
    return receipt.status;
  }
  if (status === 'unresolved' || status === 'snapshot-mismatch') {
    throw new Error(`Open PR head recovery failed: ${status}`);
  }
  throw new Error('Open PR head recovery failed: invalid receipt');
}

/**
 * Create a `createOpenPrSweep` enqueue adapter that resolves each numbered pull
 * request to its internal ID, verifies exact identity agreement, and delegates
 * snapshot verification and atomic admission to `recoverOpenPullRequestHead`.
 */
export function createSweepRecoveryEnqueue(ports: SweepRecoveryAdmissionPorts) {
  return async (
    installation: SweepInstallation,
    head: SweepHead,
  ): Promise<'admitted' | 'reused'> => {
    const identity = Object.freeze({
      tenantId: installation.tenantId,
      installationId: installation.installationId,
      repositoryId: head.repositoryId,
      pullNumber: head.pullNumber,
      headSha: head.headSha,
    });
    const resolved = await ports.resolvePullRequest(identity);
    if (!resolved) {
      throw new Error('Pull request lookup unresolved');
    }

    const matched = Object.freeze({
      tenantId: resolved.tenantId,
      installationId: resolved.installationId,
      repositoryId: resolved.repositoryId,
      pullNumber: resolved.pullNumber,
      headSha: resolved.headSha,
      pullRequestId: resolved.pullRequestId,
    });
    if (
      matched.tenantId !== identity.tenantId ||
      matched.installationId !== identity.installationId ||
      matched.repositoryId !== identity.repositoryId ||
      matched.pullNumber !== identity.pullNumber ||
      matched.headSha !== identity.headSha ||
      !isUnpaddedId(matched.pullRequestId)
    ) {
      throw new Error('Pull request lookup mismatch');
    }

    const candidate: OpenPrHeadCandidate = Object.freeze({
      tenantId: matched.tenantId,
      installationId: matched.installationId,
      pullRequestId: matched.pullRequestId,
      headSha: matched.headSha,
    });
    const outcome = await recoverOpenPullRequestHead(candidate, {
      resolveSnapshot: ports.resolveSnapshot,
      admitOnce: ports.admitOnce,
    });
    return parseRecoveryOutcome(outcome);
  };
}
