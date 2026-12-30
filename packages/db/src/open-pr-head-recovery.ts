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
  // Keep the candidate identity stable while resolution is in flight. Callers may
  // reuse mutable inventory objects while this asynchronous boundary is suspended.
  const original = {
    tenantId: head.tenantId,
    installationId: head.installationId,
    pullRequestId: head.pullRequestId,
    headSha: head.headSha,
  };
  const snapshot = await resolveSnapshot(head);
  if (!snapshot) return { status: 'unresolved' };

  // The resolver may return a mutable object. The processing key and admission
  // must use one immutable value snapshot, even if that object changes later.
  const resolved = Object.freeze({
    tenantId: snapshot.tenantId,
    installationId: snapshot.installationId,
    pullRequestId: snapshot.pullRequestId,
    headSha: snapshot.headSha,
    commitSnapshotId: snapshot.commitSnapshotId,
  });
  if (
    resolved.tenantId !== original.tenantId ||
    resolved.installationId !== original.installationId ||
    resolved.pullRequestId !== original.pullRequestId ||
    resolved.headSha !== original.headSha
  ) {
    return { status: 'snapshot-mismatch' };
  }

  return admitOnce(reviewRunProcessingKey(resolved), resolved);
}
