import { describe, expect, it } from 'vitest';
import { reviewRunProcessingKey } from '@ctr/db';
import { createSweepReporter, type RecoverySweepSummary } from '@ctr/observability';
import {
  createOpenPrSweep,
  type OpenHeadPage,
  type RepositoryPage,
  type SweepInstallation,
} from '../src/open-pr-sweep.js';
import {
  createSweepRecoveryEnqueue,
  type OpenPrHeadCandidate,
  type PullRequestIdentity,
  type ResolvedHeadSnapshot,
  type ResolvedPullRequest,
} from '../src/sweep-recovery-admission.js';

const installation: SweepInstallation = {
  tenantId: '00000000-0000-4000-8000-0000000001a1',
  installationId: '00000000-0000-4000-8000-0000000001a2',
};

const repoAlpha = 'repo-alpha';
const repoBeta = 'repo-beta';
const repoGamma = 'repo-gamma';

const prAlpha12: ResolvedPullRequest = {
  ...installation,
  repositoryId: repoAlpha,
  pullNumber: 12,
  headSha: '1'.repeat(40),
  pullRequestId: '00000000-0000-4000-8000-000000000201',
};
const prAlpha15: ResolvedPullRequest = {
  ...installation,
  repositoryId: repoAlpha,
  pullNumber: 15,
  headSha: '2'.repeat(40),
  pullRequestId: '00000000-0000-4000-8000-000000000202',
};
const prBeta12: ResolvedPullRequest = {
  ...installation,
  repositoryId: repoBeta,
  pullNumber: 12,
  headSha: '3'.repeat(40),
  pullRequestId: '00000000-0000-4000-8000-000000000203',
};
const prGamma12: ResolvedPullRequest = {
  ...installation,
  repositoryId: repoGamma,
  pullNumber: 12,
  headSha: '4'.repeat(40),
  pullRequestId: '00000000-0000-4000-8000-000000000204',
};
const prGamma19: ResolvedPullRequest = {
  ...installation,
  repositoryId: repoGamma,
  pullNumber: 19,
  headSha: '5'.repeat(40),
  pullRequestId: '00000000-0000-4000-8000-000000000205',
};
const prGamma20: ResolvedPullRequest = {
  ...installation,
  repositoryId: repoGamma,
  pullNumber: 20,
  headSha: '6'.repeat(40),
  pullRequestId: '00000000-0000-4000-8000-000000000206',
};

const snapAlpha12: ResolvedHeadSnapshot = {
  tenantId: installation.tenantId,
  installationId: installation.installationId,
  pullRequestId: prAlpha12.pullRequestId,
  headSha: prAlpha12.headSha,
  commitSnapshotId: '00000000-0000-4000-8000-000000000301',
};
const snapAlpha15: ResolvedHeadSnapshot = {
  tenantId: installation.tenantId,
  installationId: installation.installationId,
  pullRequestId: prAlpha15.pullRequestId,
  headSha: prAlpha15.headSha,
  commitSnapshotId: '00000000-0000-4000-8000-000000000302',
};
const snapBeta12: ResolvedHeadSnapshot = {
  tenantId: installation.tenantId,
  installationId: installation.installationId,
  pullRequestId: prBeta12.pullRequestId,
  headSha: prBeta12.headSha,
  commitSnapshotId: '00000000-0000-4000-8000-000000000303',
};
const snapGamma12: ResolvedHeadSnapshot = {
  tenantId: installation.tenantId,
  installationId: installation.installationId,
  pullRequestId: prGamma12.pullRequestId,
  headSha: prGamma12.headSha,
  commitSnapshotId: '00000000-0000-4000-8000-000000000304',
};
const snapGamma19: ResolvedHeadSnapshot = {
  tenantId: installation.tenantId,
  installationId: installation.installationId,
  pullRequestId: prGamma19.pullRequestId,
  headSha: prGamma19.headSha,
  commitSnapshotId: '00000000-0000-4000-8000-000000000305',
};
const snapGamma20: ResolvedHeadSnapshot = {
  tenantId: installation.tenantId,
  installationId: installation.installationId,
  pullRequestId: prGamma20.pullRequestId,
  headSha: prGamma20.headSha,
  commitSnapshotId: '00000000-0000-4000-8000-000000000306',
};

function identityKey(identity: PullRequestIdentity): string {
  return [
    identity.tenantId,
    identity.installationId,
    identity.repositoryId,
    identity.pullNumber,
    identity.headSha,
  ].join('|');
}

function snapshotKey(head: OpenPrHeadCandidate): string {
  return `${head.tenantId}|${head.installationId}|${head.pullRequestId}|${head.headSha}`;
}

interface AdmissionRecord {
  readonly runId: string;
  readonly source: 'sweep' | 'webhook';
  readonly identityKey: string;
  readonly processingKey: string;
  readonly snapshot: ResolvedHeadSnapshot;
}

function createFullKeyAdmissionStore(pullRequests: readonly ResolvedPullRequest[]) {
  const identityByPullRequestId = new Map<string, PullRequestIdentity>(
    pullRequests.map((pr) => [
      pr.pullRequestId,
      {
        tenantId: pr.tenantId,
        installationId: pr.installationId,
        repositoryId: pr.repositoryId,
        pullNumber: pr.pullNumber,
        headSha: pr.headSha,
      },
    ]),
  );
  const byIdentity = new Map<string, AdmissionRecord>();
  const byProcessingKey = new Map<string, AdmissionRecord>();
  const admissions: AdmissionRecord[] = [];
  const calls: Array<{
    readonly source: 'sweep' | 'webhook';
    readonly identityKey: string;
    readonly processingKey: string;
    readonly status: 'admitted' | 'reused';
    readonly runId: string;
  }> = [];

  async function admit(
    source: 'sweep' | 'webhook',
    processingKey: string,
    snapshot: ResolvedHeadSnapshot,
  ): Promise<{ readonly status: 'admitted' | 'reused'; readonly runId: string }> {
    const derivedKey = reviewRunProcessingKey(snapshot);
    if (derivedKey !== processingKey) {
      throw new Error('Processing key does not match snapshot identity');
    }
    const identity = identityByPullRequestId.get(snapshot.pullRequestId);
    if (!identity) {
      throw new Error(`Unknown pullRequestId: ${snapshot.pullRequestId}`);
    }
    if (
      identity.tenantId !== snapshot.tenantId ||
      identity.installationId !== snapshot.installationId ||
      identity.headSha !== snapshot.headSha
    ) {
      throw new Error('Snapshot does not match tracked pull request identity');
    }
    const fullKey = identityKey(identity);
    const existingByIdentity = byIdentity.get(fullKey);
    const existingByKey = byProcessingKey.get(processingKey);
    if (existingByIdentity?.runId !== existingByKey?.runId) {
      throw new Error('Admission store identity and processing key diverged');
    }
    if (existingByIdentity) {
      calls.push({
        source,
        identityKey: fullKey,
        processingKey,
        status: 'reused',
        runId: existingByIdentity.runId,
      });
      return { status: 'reused', runId: existingByIdentity.runId };
    }
    const runId = `run-${byIdentity.size + 1}`;
    const record: AdmissionRecord = Object.freeze({
      runId,
      source,
      identityKey: fullKey,
      processingKey,
      snapshot: Object.freeze({ ...snapshot }),
    });
    byIdentity.set(fullKey, record);
    byProcessingKey.set(processingKey, record);
    admissions.push(record);
    calls.push({
      source,
      identityKey: fullKey,
      processingKey,
      status: 'admitted',
      runId,
    });
    return { status: 'admitted', runId };
  }

  return {
    byIdentity,
    byProcessingKey,
    admissions,
    calls,
    admitFromSweep: (key: string, snapshot: ResolvedHeadSnapshot) => admit('sweep', key, snapshot),
    admitFromWebhook: (snapshot: ResolvedHeadSnapshot) =>
      admit('webhook', reviewRunProcessingKey(snapshot), snapshot),
  };
}

describe('late repository pagination failure during open-PR sweep recovery', () => {
  const allPullRequests = [prAlpha12, prAlpha15, prBeta12, prGamma12, prGamma19, prGamma20];
  const allSnapshots = [
    snapAlpha12,
    snapAlpha15,
    snapBeta12,
    snapGamma12,
    snapGamma19,
    snapGamma20,
  ];

  function createLookups() {
    const pullRequests = new Map<string, ResolvedPullRequest>(
      allPullRequests.map((pr) => [identityKey(pr), pr]),
    );
    const snapshots = new Map<string, ResolvedHeadSnapshot>(
      allSnapshots.map((snap) => [snapshotKey(snap), snap]),
    );
    return {
      resolvePullRequest: async (id: PullRequestIdentity) => pullRequests.get(identityKey(id)),
      resolveSnapshot: async (head: OpenPrHeadCandidate) => snapshots.get(snapshotKey(head)),
    };
  }

  it('preserves prior admissions, reuses webhook winner, counts new work once, and breaks consecutive alerts', async () => {
    const store = createFullKeyAdmissionStore(allPullRequests);
    const lookups = createLookups();
    const summaries: RecoverySweepSummary[] = [];
    const alerts: Array<{ readonly missedPullRequests: number }> = [];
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

    const repositoryPageCalls: Array<string | null> = [];
    const openHeadPageCalls: Array<{
      readonly repositoryId: string;
      readonly after: string | null;
    }> = [];

    let phase: 'seed' | 'fail-page-2' | 'recover' | 'extra-head' | 'steady' = 'seed';

    const sweep = createOpenPrSweep({
      installationPage: async () => ({ installations: [installation], next: null }),
      repositoryPage: async (source, after): Promise<RepositoryPage> => {
        repositoryPageCalls.push(after);
        if (phase === 'seed') {
          return {
            installationId: source.installationId,
            repositories: [{ repositoryId: repoAlpha }],
            next: null,
          };
        }
        if (after === null) {
          return {
            installationId: source.installationId,
            repositories: [{ repositoryId: repoAlpha }, { repositoryId: repoBeta }],
            next: 'repo-page-2',
          };
        }
        if (phase === 'fail-page-2') {
          throw new Error('Synthetic repository page 2 outage');
        }
        return {
          installationId: source.installationId,
          repositories: [{ repositoryId: repoGamma }],
          next: null,
        };
      },
      openHeadPage: async (_source, repositoryId, after): Promise<OpenHeadPage> => {
        openHeadPageCalls.push({ repositoryId, after });
        if (repositoryId === repoAlpha) {
          if (phase === 'seed') {
            return {
              repositoryId,
              heads: [{ pullNumber: prAlpha12.pullNumber, headSha: prAlpha12.headSha }],
              next: null,
            };
          }
          if (after === null) {
            return {
              repositoryId,
              heads: [{ pullNumber: prAlpha12.pullNumber, headSha: prAlpha12.headSha }],
              next: 'alpha-page-2',
            };
          }
          return {
            repositoryId,
            heads: [{ pullNumber: prAlpha15.pullNumber, headSha: prAlpha15.headSha }],
            next: null,
          };
        }
        if (repositoryId === repoBeta) {
          return {
            repositoryId,
            heads: [{ pullNumber: prBeta12.pullNumber, headSha: prBeta12.headSha }],
            next: null,
          };
        }
        if (repositoryId === repoGamma) {
          const heads =
            phase === 'extra-head' || phase === 'steady'
              ? [
                  { pullNumber: prGamma12.pullNumber, headSha: prGamma12.headSha },
                  { pullNumber: prGamma19.pullNumber, headSha: prGamma19.headSha },
                  { pullNumber: prGamma20.pullNumber, headSha: prGamma20.headSha },
                ]
              : [
                  { pullNumber: prGamma12.pullNumber, headSha: prGamma12.headSha },
                  { pullNumber: prGamma19.pullNumber, headSha: prGamma19.headSha },
                ];
          return { repositoryId, heads, next: null };
        }
        throw new Error(`Unexpected repository: ${repositoryId}`);
      },
      enqueue: createSweepRecoveryEnqueue({
        ...lookups,
        admitOnce: store.admitFromSweep,
      }),
    });

    // 1. Complete positive sweep seeds repo-alpha #12.
    const seedResult = await sweep.run();
    expect(seedResult).toEqual({ admitted: 1, reused: 0, failed: 0 });
    await report(seedResult);

    // 2. Repository page 2 fails after open-head listings for repo-alpha (2 pages) and repo-beta complete.
    phase = 'fail-page-2';
    const failedResult = await sweep.run();
    expect(failedResult).toEqual({ admitted: 2, reused: 1, failed: 1 });
    await report(failedResult);

    // Prior admissions from page 1 survived the repository page 2 failure.
    expect(store.byIdentity.size).toBe(3);
    expect(store.byIdentity.get(identityKey(prAlpha12))?.runId).toBe('run-1');
    expect(store.byIdentity.get(identityKey(prAlpha15))?.runId).toBe('run-2');
    expect(store.byIdentity.get(identityKey(prBeta12))?.runId).toBe('run-3');
    expect(store.byIdentity.has(identityKey(prGamma12))).toBe(false);
    expect(store.byIdentity.has(identityKey(prGamma19))).toBe(false);

    // 3. Before restarting from page 1, a webhook wins for the previously unvisited repo-gamma #12.
    const webhookReceipt = await store.admitFromWebhook(snapGamma12);
    expect(webhookReceipt).toEqual({ status: 'admitted', runId: 'run-4' });

    // 4. Restart the sweep from repository page 1. Page 2 now succeeds.
    phase = 'recover';
    const recoveredResult = await sweep.run();
    expect(recoveredResult).toEqual({ admitted: 1, reused: 4, failed: 0 });
    await report(recoveredResult);

    // 5. Another complete positive sweep triggers the consecutive-miss alert.
    phase = 'extra-head';
    const secondPositiveResult = await sweep.run();
    expect(secondPositiveResult).toEqual({ admitted: 1, reused: 5, failed: 0 });
    await report(secondPositiveResult);

    // 6. Steady-state replay produces only reuse and no additional alert.
    phase = 'steady';
    const steadyResult = await sweep.run();
    expect(steadyResult).toEqual({ admitted: 0, reused: 6, failed: 0 });
    await report(steadyResult);

    // Identical pull number 12 across three repositories keeps distinct full and processing keys.
    expect(
      new Set([identityKey(prAlpha12), identityKey(prBeta12), identityKey(prGamma12)]).size,
    ).toBe(3);
    expect(
      new Set([
        reviewRunProcessingKey(snapAlpha12),
        reviewRunProcessingKey(snapBeta12),
        reviewRunProcessingKey(snapGamma12),
      ]).size,
    ).toBe(3);

    // Exactly one run per tracked head; webhook winner has no second run.
    expect(store.byIdentity.size).toBe(6);
    expect(store.byProcessingKey.size).toBe(6);
    expect(store.admissions.map((entry) => [entry.identityKey, entry.source, entry.runId])).toEqual(
      [
        [identityKey(prAlpha12), 'sweep', 'run-1'],
        [identityKey(prAlpha15), 'sweep', 'run-2'],
        [identityKey(prBeta12), 'sweep', 'run-3'],
        [identityKey(prGamma12), 'webhook', 'run-4'],
        [identityKey(prGamma19), 'sweep', 'run-5'],
        [identityKey(prGamma20), 'sweep', 'run-6'],
      ],
    );

    const gamma12Calls = store.calls.filter((call) => call.identityKey === identityKey(prGamma12));
    expect(gamma12Calls).toEqual([
      {
        source: 'webhook',
        identityKey: identityKey(prGamma12),
        processingKey: reviewRunProcessingKey(snapGamma12),
        status: 'admitted',
        runId: 'run-4',
      },
      {
        source: 'sweep',
        identityKey: identityKey(prGamma12),
        processingKey: reviewRunProcessingKey(snapGamma12),
        status: 'reused',
        runId: 'run-4',
      },
      {
        source: 'sweep',
        identityKey: identityKey(prGamma12),
        processingKey: reviewRunProcessingKey(snapGamma12),
        status: 'reused',
        runId: 'run-4',
      },
      {
        source: 'sweep',
        identityKey: identityKey(prGamma12),
        processingKey: reviewRunProcessingKey(snapGamma12),
        status: 'reused',
        runId: 'run-4',
      },
    ]);

    // Restart began from repository page 1 (after === null) before reaching page 2.
    expect(repositoryPageCalls).toEqual([
      null, // seed
      null,
      'repo-page-2', // fail-page-2
      null,
      'repo-page-2', // recover
      null,
      'repo-page-2', // extra-head
      null,
      'repo-page-2', // steady
    ]);
    expect(openHeadPageCalls.slice(0, 4)).toEqual([
      { repositoryId: repoAlpha, after: null },
      { repositoryId: repoAlpha, after: null },
      { repositoryId: repoAlpha, after: 'alpha-page-2' },
      { repositoryId: repoBeta, after: null },
    ]);

    // Exported counts and consecutive-miss alert continuity:
    // the incomplete sweep breaks the streak between sweep 1 and sweep 3.
    expect(summaries).toEqual([
      { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: false },
      { evidence: 'incomplete', missedPullRequests: null, twoPositiveEligible: null },
      { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: false },
      { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: true },
      { evidence: 'complete', missedPullRequests: 0, twoPositiveEligible: false },
    ]);
    expect(alerts).toEqual([{ missedPullRequests: 1 }]);
  });
});
