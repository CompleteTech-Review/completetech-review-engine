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
    // Keep one set of methods and their receiver for this head, even across awaits.
    const resolvePullRequest = ports.resolvePullRequest.bind(ports);
    const resolveSnapshot = ports.resolveSnapshot.bind(ports);
    const admitOnce = ports.admitOnce.bind(ports);

    const identity = Object.freeze({
      tenantId: installation.tenantId,
      installationId: installation.installationId,
      repositoryId: head.repositoryId,
      pullNumber: head.pullNumber,
      headSha: head.headSha,
    });
    const resolved = await resolvePullRequest(identity);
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
    const outcome = await recoverOpenPullRequestHead(candidate, { resolveSnapshot, admitOnce });
    if (outcome.status === 'admitted' || outcome.status === 'reused') {
      return outcome.status;
    }
    throw new Error(`Open PR head recovery failed: ${outcome.status}`);
  };
}
