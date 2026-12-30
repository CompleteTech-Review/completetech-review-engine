import { describe, expect, it } from 'vitest';
import { recoverOpenPullRequestHead } from '../src/open-pr-head-recovery.js';
import { reviewRunProcessingKey } from '../src/processing-keys.js';

const tenantId = '00000000-0000-4000-8000-000000000001';
const pullRequestId = '00000000-0000-4000-8000-000000000002';
const commitSnapshotId = '00000000-0000-4000-8000-000000000003';
const installationId = '00000000-0000-4000-8000-000000000004';
const headSha = 'a'.repeat(40);
const otherHeadSha = 'b'.repeat(40);

type OpenHead = {
  tenantId: string;
  installationId: string;
  pullRequestId: string;
  headSha: string;
};
type Head = OpenHead & {
  tenantId: string;
  installationId: string;
  pullRequestId: string;
  headSha: string;
  commitSnapshotId: string;
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('concurrent open pull request head recovery', () => {
  it('keeps candidate and admission identity stable across concurrent webhook admission', async () => {
    const resolutionBarrier = deferred();
    const admissionBarrier = deferred();
    const allAdmissionsEntered = deferred();
    const candidateA: Head = { tenantId, installationId, pullRequestId, headSha, commitSnapshotId };
    const candidateB: Head = { tenantId, installationId, pullRequestId, headSha, commitSnapshotId };
    const resolvedA: Head = { ...candidateA };
    const resolvedB: Head = { ...candidateB };
    let resolverCount = 0;
    let admissionCount = 0;
    const runs = new Map<string, string>();
    const enqueued: string[] = [];

    const resolveSnapshot = async (candidate: OpenHead): Promise<Head> => {
      resolverCount += 1;
      await resolutionBarrier.promise;
      return candidate === candidateA ? resolvedA : resolvedB;
    };
    const admitOnce = async (key: string, resolved: OpenHead & { commitSnapshotId: string }) => {
      admissionCount += 1;
      if (admissionCount === 3) allAdmissionsEntered.resolve();
      await admissionBarrier.promise;
      const runId = runs.get(key);
      if (runId) return { status: 'reused' as const, runId };
      const newRunId = `run-${runs.size + 1}`;
      runs.set(key, newRunId);
      enqueued.push(key);
      expect(reviewRunProcessingKey(resolved)).toBe(key);
      return { status: 'admitted' as const, runId: newRunId };
    };

    const recoveryA = recoverOpenPullRequestHead(candidateA, { resolveSnapshot, admitOnce });
    const recoveryB = recoverOpenPullRequestHead(candidateB, { resolveSnapshot, admitOnce });
    expect(resolverCount).toBe(2);

    // Mutations while resolution is suspended cannot change the captured candidate.
    candidateA.headSha = otherHeadSha;
    candidateA.installationId = tenantId;
    candidateB.headSha = otherHeadSha;
    candidateB.installationId = tenantId;
    resolutionBarrier.resolve();

    const webhookSnapshot: Head = {
      tenantId,
      installationId,
      pullRequestId,
      headSha,
      commitSnapshotId,
    };
    const webhookKey = reviewRunProcessingKey(webhookSnapshot);
    const webhook = admitOnce(webhookKey, webhookSnapshot);
    await allAdmissionsEntered.promise;

    // Resolver-owned objects can change after admission starts without splitting key
    // calculation from the snapshot passed into the admission port.
    resolvedA.headSha = otherHeadSha;
    resolvedA.installationId = tenantId;
    resolvedB.headSha = otherHeadSha;
    resolvedB.installationId = tenantId;
    admissionBarrier.resolve();

    const [resultA, resultB, webhookResult] = await Promise.all([recoveryA, recoveryB, webhook]);
    expect([resultA.status, resultB.status, webhookResult.status].sort()).toEqual([
      'admitted',
      'reused',
      'reused',
    ]);
    expect(runs.size).toBe(1);
    expect(enqueued).toEqual([webhookKey]);

    const differentHead: Head = { ...webhookSnapshot, headSha: otherHeadSha };
    const independent = await recoverOpenPullRequestHead(differentHead, {
      resolveSnapshot: async (candidate) => ({ ...candidate, commitSnapshotId }),
      admitOnce,
    });
    expect(independent.status).toBe('admitted');
    expect(runs.size).toBe(2);
    expect(enqueued).toContain(reviewRunProcessingKey(differentHead));
  });
});
