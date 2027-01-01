import { describe, expect, it } from 'vitest';
import { reviewRunProcessingKey } from '@ctr/db';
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

const tenantId = '00000000-0000-4000-8000-0000000000e1';
const installationId = '00000000-0000-4000-8000-0000000000e2';
const pullRequestFirst = '00000000-0000-4000-8000-0000000000e3';
const pullRequestMissed = '00000000-0000-4000-8000-0000000000e4';
const pullRequestOtherRepo = '00000000-0000-4000-8000-0000000000e5';
const snapshotFirstV1 = '00000000-0000-4000-8000-0000000000f1';
const snapshotFirstV2 = '00000000-0000-4000-8000-0000000000f2';
const snapshotMissed = '00000000-0000-4000-8000-0000000000f3';
const snapshotOtherRepo = '00000000-0000-4000-8000-0000000000f4';
const shaFirstV1 = '1'.repeat(40);
const shaFirstV2 = '2'.repeat(40);
const shaMissed = '3'.repeat(40);
const shaOtherRepo = '4'.repeat(40);

function createAtomicAdmissionStandIn() {
  const runs = new Map<string, { runId: string; snapshot: ResolvedHeadSnapshot }>();
  const admissions: Array<{ key: string; runId: string; source: 'sweep' | 'webhook' }> = [];

  async function admit(
    source: 'sweep' | 'webhook',
    processingKey: string,
    snapshot: ResolvedHeadSnapshot,
  ): Promise<{ readonly status: 'admitted' | 'reused'; readonly runId: string }> {
    if (reviewRunProcessingKey(snapshot) !== processingKey) {
      throw new Error('Processing key does not match snapshot identity');
    }
    const existing = runs.get(processingKey);
    if (existing) return { status: 'reused', runId: existing.runId };
    const runId = `run-${runs.size + 1}`;
    runs.set(processingKey, { runId, snapshot: Object.freeze({ ...snapshot }) });
    admissions.push({ key: processingKey, runId, source });
    return { status: 'admitted', runId };
  }

  return {
    runs,
    admissions,
    admitFromSweep: (key: string, snapshot: ResolvedHeadSnapshot) => admit('sweep', key, snapshot),
    admitFromWebhook: (snapshot: ResolvedHeadSnapshot) =>
      admit('webhook', reviewRunProcessingKey(snapshot), snapshot),
  };
}

function identityKey(identity: PullRequestIdentity): string {
  return `${identity.repositoryId}|${identity.pullNumber}|${identity.headSha}`;
}

function snapshotKey(snapshot: Pick<ResolvedHeadSnapshot, 'pullRequestId' | 'headSha'>): string {
  return `${snapshot.pullRequestId}|${snapshot.headSha}`;
}

describe('interrupted sweep page recovery across coordinator restart', () => {
  it('reuses webhook and prior admissions after continuation failure and inventory repartition', async () => {
    const installation: SweepInstallation = { tenantId, installationId };
    const standIn = createAtomicAdmissionStandIn();
    const snapshots = new Map<string, ResolvedHeadSnapshot>([
      [
        snapshotKey({ pullRequestId: pullRequestFirst, headSha: shaFirstV1 }),
        {
          tenantId,
          installationId,
          pullRequestId: pullRequestFirst,
          headSha: shaFirstV1,
          commitSnapshotId: snapshotFirstV1,
        },
      ],
      [
        snapshotKey({ pullRequestId: pullRequestFirst, headSha: shaFirstV2 }),
        {
          tenantId,
          installationId,
          pullRequestId: pullRequestFirst,
          headSha: shaFirstV2,
          commitSnapshotId: snapshotFirstV2,
        },
      ],
      [
        snapshotKey({ pullRequestId: pullRequestMissed, headSha: shaMissed }),
        {
          tenantId,
          installationId,
          pullRequestId: pullRequestMissed,
          headSha: shaMissed,
          commitSnapshotId: snapshotMissed,
        },
      ],
      [
        snapshotKey({ pullRequestId: pullRequestOtherRepo, headSha: shaOtherRepo }),
        {
          tenantId,
          installationId,
          pullRequestId: pullRequestOtherRepo,
          headSha: shaOtherRepo,
          commitSnapshotId: snapshotOtherRepo,
        },
      ],
    ]);
    const firstIdentity: ResolvedPullRequest = {
      tenantId,
      installationId,
      repositoryId: 'repo-a',
      pullNumber: 11,
      headSha: shaFirstV1,
      pullRequestId: pullRequestFirst,
    };
    const missedIdentity: ResolvedPullRequest = {
      tenantId,
      installationId,
      repositoryId: 'repo-a',
      pullNumber: 12,
      headSha: shaMissed,
      pullRequestId: pullRequestMissed,
    };
    const otherRepoIdentity: ResolvedPullRequest = {
      tenantId,
      installationId,
      repositoryId: 'repo-b',
      pullNumber: 21,
      headSha: shaOtherRepo,
      pullRequestId: pullRequestOtherRepo,
    };
    const advancedIdentity: ResolvedPullRequest = { ...firstIdentity, headSha: shaFirstV2 };
    let failContinuation = true;
    let firstPageHeads = [{ pullNumber: 11, headSha: shaFirstV1 }];
    let secondPageHeads = [{ pullNumber: 12, headSha: shaMissed }];

    const makeCoordinator = () =>
      createOpenPrSweep({
        installationPage: async () => ({ installations: [installation], next: null }),
        repositoryPage: async (current) => ({
          installationId: current.installationId,
          repositories: [{ repositoryId: 'repo-a' }, { repositoryId: 'repo-b' }],
          next: null,
        }),
        openHeadPage: async (_current, repositoryId, after): Promise<OpenHeadPage> => {
          if (repositoryId === 'repo-b') {
            return { repositoryId, heads: [{ pullNumber: 21, headSha: shaOtherRepo }], next: null };
          }
          if (after === null) return { repositoryId, heads: firstPageHeads, next: 'repo-a-page-2' };
          if (failContinuation) throw new Error('continuation unavailable');
          return { repositoryId, heads: secondPageHeads, next: null };
        },
        enqueue: createSweepRecoveryEnqueue({
          resolvePullRequest: async (identity) => {
            const key = identityKey(identity);
            if (key === identityKey(firstIdentity)) return firstIdentity;
            if (key === identityKey(missedIdentity)) return missedIdentity;
            if (key === identityKey(otherRepoIdentity)) return otherRepoIdentity;
            if (key === identityKey(advancedIdentity)) return advancedIdentity;
            return undefined;
          },
          resolveSnapshot: async (candidate) => snapshots.get(snapshotKey(candidate)),
          admitOnce: standIn.admitFromSweep,
        }),
      });

    let coordinator: ReturnType<typeof makeCoordinator> | undefined = makeCoordinator();
    await expect(coordinator.run()).resolves.toEqual({ admitted: 2, reused: 0, failed: 1 });
    expect(standIn.runs.size).toBe(2);
    coordinator = undefined;

    const webhookSnapshot = snapshots.get(
      snapshotKey({
        pullRequestId: pullRequestMissed,
        headSha: shaMissed,
      }),
    );
    expect(webhookSnapshot).toBeDefined();
    await expect(standIn.admitFromWebhook(webhookSnapshot!)).resolves.toEqual({
      status: 'admitted',
      runId: 'run-3',
    });
    expect(coordinator).toBeUndefined();

    // On restart the missed head occupies page one; the committed head moves to page two
    // and has advanced to a new SHA. Repository B remains in the inventory throughout.
    firstPageHeads = [{ pullNumber: 12, headSha: shaMissed }];
    secondPageHeads = [{ pullNumber: 11, headSha: shaFirstV2 }];
    failContinuation = false;
    coordinator = makeCoordinator();
    await expect(coordinator.run()).resolves.toEqual({ admitted: 1, reused: 2, failed: 0 });

    const expectedSnapshots = [
      snapshots.get(snapshotKey({ pullRequestId: pullRequestFirst, headSha: shaFirstV1 }))!,
      snapshots.get(snapshotKey({ pullRequestId: pullRequestFirst, headSha: shaFirstV2 }))!,
      webhookSnapshot!,
      snapshots.get(snapshotKey({ pullRequestId: pullRequestOtherRepo, headSha: shaOtherRepo }))!,
    ];
    const expectedKeys = expectedSnapshots.map(reviewRunProcessingKey);
    expect(new Set(expectedKeys).size).toBe(4);
    expect(standIn.runs.size).toBe(4);
    expect([...standIn.runs.keys()].sort()).toEqual([...expectedKeys].sort());
    expect(standIn.admissions).toEqual([
      { key: reviewRunProcessingKey(expectedSnapshots[0]!), runId: 'run-1', source: 'sweep' },
      { key: reviewRunProcessingKey(expectedSnapshots[3]!), runId: 'run-2', source: 'sweep' },
      { key: reviewRunProcessingKey(expectedSnapshots[2]!), runId: 'run-3', source: 'webhook' },
      { key: reviewRunProcessingKey(expectedSnapshots[1]!), runId: 'run-4', source: 'sweep' },
    ]);
    expect(standIn.runs.get(reviewRunProcessingKey(expectedSnapshots[1]!))?.snapshot.headSha).toBe(
      shaFirstV2,
    );
    expect(standIn.runs.has(reviewRunProcessingKey(expectedSnapshots[3]!))).toBe(true);
  });
});
