import { reviewRunProcessingKey } from './processing-keys.js';

interface OpenPullRequestHead {
  readonly tenantId: string;
  readonly installationId: string;
  readonly pullRequestId: string;
  readonly headSha: string;
}

interface ResolvedHeadSnapshot extends OpenPullRequestHead {
  readonly commitSnapshotId: string;
}

type RunAdmission = {
  readonly status: 'admitted' | 'reused';
  readonly runId: string;
};

interface HeadRecoveryDependencies {
  readonly resolveSnapshot: (
    head: OpenPullRequestHead,
  ) => Promise<ResolvedHeadSnapshot | undefined>;
  /** Atomically return existing work for the processing key or admit it once. */
  readonly admitOnce: (
    processingKey: string,
    snapshot: ResolvedHeadSnapshot,
  ) => Promise<RunAdmission>;
}

/** Evaluate a single supplied candidate using injected snapshot resolution and admission. */
export async function recoverOpenPullRequestHead(
  head: OpenPullRequestHead,
  { resolveSnapshot, admitOnce }: HeadRecoveryDependencies,
): Promise<RunAdmission | { readonly status: 'unresolved' | 'snapshot-mismatch' }> {
  const snapshot = await resolveSnapshot(head);
  if (!snapshot) return { status: 'unresolved' };
  if (
    snapshot.tenantId !== head.tenantId ||
    snapshot.installationId !== head.installationId ||
    snapshot.pullRequestId !== head.pullRequestId ||
    snapshot.headSha !== head.headSha
  ) {
    return { status: 'snapshot-mismatch' };
  }

  return admitOnce(reviewRunProcessingKey(snapshot), snapshot);
}
