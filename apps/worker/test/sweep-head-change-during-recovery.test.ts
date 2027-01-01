import { describe, expect, it } from 'vitest';
import { reviewRunProcessingKey } from '@ctr/db';
import { createSweepReporter, type RecoverySweepSummary } from '@ctr/observability';
import {
  createOpenPrSweep,
  type OpenHeadPage,
  type SweepInstallation,
} from '../src/open-pr-sweep.js';
import {
  createSweepRecoveryEnqueue,
  type PullRequestIdentity,
  type ResolvedHeadSnapshot,
  type ResolvedPullRequest,
} from '../src/sweep-recovery-admission.js';

const installation: SweepInstallation = {
  tenantId: '00000000-0000-4000-8000-0000000000a1',
  installationId: '00000000-0000-4000-8000-0000000000a2',
};
const repositoryId = 'repo-head-change';
const pullNumber = 41;
const pullRequestId = '00000000-0000-4000-8000-0000000000a3';
const headA = 'a'.repeat(40);
const headB = 'b'.repeat(40);
const snapshotA = '00000000-0000-4000-8000-0000000000b1';
const snapshotB = '00000000-0000-4000-8000-0000000000b2';

function createAtomicAdmissionStandIn() {
  const runs = new Map<string, string>();
  const admitted: ResolvedHeadSnapshot[] = [];
  async function admit(key: string, snapshot: ResolvedHeadSnapshot) {
    if (reviewRunProcessingKey(snapshot) !== key) throw new Error('Processing key mismatch');
    const existing = runs.get(key);
    if (existing) return { status: 'reused' as const, runId: existing };
    const runId = `run-${runs.size + 1}`;
    runs.set(key, runId);
    admitted.push(snapshot);
    return { status: 'admitted' as const, runId };
  }
  return {
    admitted,
    admitFromSweep: admit,
    admitFromWebhook: (snapshot: ResolvedHeadSnapshot) =>
      admit(reviewRunProcessingKey(snapshot), snapshot),
  };
}

function resolved(identity: PullRequestIdentity): ResolvedPullRequest {
  return { ...identity, pullRequestId };
}

function snapshot(headSha: string, commitSnapshotId: string): ResolvedHeadSnapshot {
  return { ...installation, pullRequestId, headSha, commitSnapshotId };
}

async function runScenario(staleSnapshotForA: boolean) {
  const admission = createAtomicAdmissionStandIn();
  const lookupCalls: PullRequestIdentity[] = [];
  const snapshotCalls: Array<{ pullRequestId: string; headSha: string }> = [];
  let firstSweep = true;
  let changedDuringFirstSweep = false;
  const snapA = snapshot(headA, snapshotA);
  const snapB = snapshot(headB, snapshotB);
  const enqueue = createSweepRecoveryEnqueue({
    resolvePullRequest: async (identity) => {
      lookupCalls.push({ ...identity });
      return resolved(identity);
    },
    resolveSnapshot: async (candidate) => {
      snapshotCalls.push({ pullRequestId: candidate.pullRequestId, headSha: candidate.headSha });
      if (candidate.headSha === headA) return staleSnapshotForA ? snapB : snapA;
      return snapB;
    },
    admitOnce: admission.admitFromSweep,
  });

  const sweep = createOpenPrSweep({
    installationPage: async () => ({ installations: [installation], next: null }),
    repositoryPage: async (source) => ({
      installationId: source.installationId,
      repositories: [{ repositoryId }],
      next: null,
    }),
    openHeadPage: async (_source, repo, after): Promise<OpenHeadPage> => {
      if (firstSweep && after === null) {
        return { repositoryId: repo, heads: [{ pullNumber, headSha: headA }], next: 'heads-2' };
      }
      if (firstSweep && after === 'heads-2') {
        firstSweep = false;
        changedDuringFirstSweep = true;
        const webhook = await admission.admitFromWebhook(snapB);
        expect(webhook.status).toBe('admitted');
      }
      return { repositoryId: repo, heads: [{ pullNumber, headSha: headB }], next: null };
    },
    enqueue,
  });

  const results = [await sweep.run(), await sweep.run(), await sweep.run()];
  return { admission, lookupCalls, snapshotCalls, results, changedDuringFirstSweep };
}

describe('open PR head change during paginated recovery', () => {
  it.each([
    ['stale snapshot for head A', true],
    ['valid captures for both heads', false],
  ])(
    'preserves exact head identities and missed-work continuity with %s',
    async (_label, stale) => {
      const scenario = await runScenario(stale);
      expect(scenario.changedDuringFirstSweep).toBe(true);
      expect(scenario.lookupCalls).toEqual([
        { ...installation, repositoryId, pullNumber, headSha: headA },
        { ...installation, repositoryId, pullNumber, headSha: headB },
        { ...installation, repositoryId, pullNumber, headSha: headB },
        { ...installation, repositoryId, pullNumber, headSha: headB },
      ]);
      expect(scenario.snapshotCalls).toEqual([
        { pullRequestId, headSha: headA },
        { pullRequestId, headSha: headB },
        { pullRequestId, headSha: headB },
        { pullRequestId, headSha: headB },
      ]);
      expect(scenario.admission.admitted).toEqual(
        stale
          ? [snapshot(headB, snapshotB)]
          : [snapshot(headA, snapshotA), snapshot(headB, snapshotB)],
      );
      expect(scenario.results).toEqual(
        stale
          ? [
              { admitted: 0, reused: 1, failed: 1 },
              { admitted: 0, reused: 1, failed: 0 },
              { admitted: 0, reused: 1, failed: 0 },
            ]
          : [
              { admitted: 1, reused: 1, failed: 0 },
              { admitted: 0, reused: 1, failed: 0 },
              { admitted: 0, reused: 1, failed: 0 },
            ],
      );

      const summaries: RecoverySweepSummary[] = [];
      const alerts: Array<{ missedPullRequests: number }> = [];
      const report = createSweepReporter(
        {
          recordRecoverySweep: (summary) => {
            summaries.push(summary);
          },
        },
        (event) => {
          alerts.push(event);
        },
      );
      for (const result of scenario.results) await report(result);
      expect(summaries).toEqual(
        stale
          ? [
              { evidence: 'incomplete', missedPullRequests: null, twoPositiveEligible: null },
              { evidence: 'complete', missedPullRequests: 0, twoPositiveEligible: false },
              { evidence: 'complete', missedPullRequests: 0, twoPositiveEligible: false },
            ]
          : [
              { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: false },
              { evidence: 'complete', missedPullRequests: 0, twoPositiveEligible: false },
              { evidence: 'complete', missedPullRequests: 0, twoPositiveEligible: false },
            ],
      );
      expect(alerts).toEqual([]);
    },
  );
});
