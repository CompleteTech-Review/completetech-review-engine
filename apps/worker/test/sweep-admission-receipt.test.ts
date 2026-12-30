import { describe, expect, it, vi } from 'vitest';
import { reviewRunProcessingKey } from '@ctr/db';
import { createSweepReporter, type RecoverySweepSummary } from '@ctr/observability';
import {
  createOpenPrSweep,
  type OpenHeadPage,
  type SweepHead,
  type SweepInstallation,
} from '../src/open-pr-sweep.js';
import {
  createSweepRecoveryEnqueue,
  type HeadAdmissionReceipt,
  type OpenPrHeadCandidate,
  type PullRequestIdentity,
  type ResolvedHeadSnapshot,
  type ResolvedPullRequest,
} from '../src/sweep-recovery-admission.js';

const tenantA = '00000000-0000-4000-8000-0000000000a1';
const installationA = '00000000-0000-4000-8000-0000000000a2';
const repositoryId = 'repo-receipt-1';
const pullRequestA1 = '00000000-0000-4000-8000-0000000000a3';
const pullRequestA2 = '00000000-0000-4000-8000-0000000000a4';
const snapshotA1 = '00000000-0000-4000-8000-0000000000c1';
const snapshotA2 = '00000000-0000-4000-8000-0000000000c2';

const sha1 = '1'.repeat(40);
const sha2 = '2'.repeat(40);

const instA: SweepInstallation = { tenantId: tenantA, installationId: installationA };
const headA1: SweepHead = { repositoryId, pullNumber: 101, headSha: sha1 };
const headA2: SweepHead = { repositoryId, pullNumber: 102, headSha: sha2 };

const resolvedA1: ResolvedPullRequest = { ...instA, ...headA1, pullRequestId: pullRequestA1 };
const resolvedA2: ResolvedPullRequest = { ...instA, ...headA2, pullRequestId: pullRequestA2 };

const snapA1: ResolvedHeadSnapshot = {
  tenantId: tenantA,
  installationId: installationA,
  pullRequestId: pullRequestA1,
  headSha: sha1,
  commitSnapshotId: snapshotA1,
};
const snapA2: ResolvedHeadSnapshot = {
  tenantId: tenantA,
  installationId: installationA,
  pullRequestId: pullRequestA2,
  headSha: sha2,
  commitSnapshotId: snapshotA2,
};

function identityKey(identity: PullRequestIdentity): string {
  return `${identity.tenantId}|${identity.installationId}|${identity.repositoryId}|${identity.pullNumber}|${identity.headSha}`;
}

function snapshotKey(head: OpenPrHeadCandidate): string {
  return `${head.tenantId}|${head.installationId}|${head.pullRequestId}|${head.headSha}`;
}

function makeFixtureMaps() {
  const pullRequests = new Map<string, ResolvedPullRequest>([
    [identityKey({ ...instA, ...headA1 }), resolvedA1],
    [identityKey({ ...instA, ...headA2 }), resolvedA2],
  ]);
  const snapshots = new Map<string, ResolvedHeadSnapshot>([
    [snapshotKey({ ...instA, pullRequestId: pullRequestA1, headSha: sha1 }), snapA1],
    [snapshotKey({ ...instA, pullRequestId: pullRequestA2, headSha: sha2 }), snapA2],
  ]);
  return { pullRequests, snapshots };
}

function makeTwoHeadSweep(enqueue: ReturnType<typeof createSweepRecoveryEnqueue>) {
  return createOpenPrSweep({
    installationPage: async () => ({ installations: [instA], next: null }),
    repositoryPage: async (installation) => ({
      installationId: installation.installationId,
      repositories: [{ repositoryId }],
      next: null,
    }),
    openHeadPage: async (_installation, repoId): Promise<OpenHeadPage> => ({
      repositoryId: repoId,
      heads: [
        { pullNumber: headA1.pullNumber, headSha: headA1.headSha },
        { pullNumber: headA2.pullNumber, headSha: headA2.headSha },
      ],
      next: null,
    }),
    enqueue,
  });
}

function expectNoRawIdentifiersOrException(
  summaries: readonly RecoverySweepSummary[],
  forbiddenValues: readonly string[],
) {
  const serialized = JSON.stringify(summaries);
  for (const value of forbiddenValues) {
    expect(serialized).not.toContain(value);
  }
}

describe('sweep admission receipt validation', () => {
  it.each([
    ['admitted', 'opaque:run/42_alpha-9'],
    ['reused', 'run_01JXYZ-opaque.id'],
    ['admitted', '00000000-0000-4000-8000-0000000000f1'],
  ] as const)('preserves valid opaque run IDs for %s (%s)', async (status, runId) => {
    const { pullRequests, snapshots } = makeFixtureMaps();
    const admitOnce = vi.fn(async () => ({ status, runId }) as HeadAdmissionReceipt);
    const enqueue = createSweepRecoveryEnqueue({
      resolvePullRequest: async (id) => pullRequests.get(identityKey(id)),
      resolveSnapshot: async (head) => snapshots.get(snapshotKey(head)),
      admitOnce,
    });

    await expect(enqueue(instA, headA1)).resolves.toBe(status);
    expect(admitOnce).toHaveBeenCalledOnce();
  });

  it.each([
    ['missing runId on admitted', { status: 'admitted' }],
    ['missing runId on reused', { status: 'reused' }],
    ['undefined runId', { status: 'admitted', runId: undefined }],
    ['null runId', { status: 'reused', runId: null }],
    ['empty runId', { status: 'admitted', runId: '' }],
    ['blank spaces runId', { status: 'reused', runId: '   ' }],
    ['tab/newline runId', { status: 'admitted', runId: '\t\n' }],
    ['leading padded runId', { status: 'admitted', runId: ' run-secret-lead' }],
    ['trailing padded runId', { status: 'reused', runId: 'run-secret-trail ' }],
    ['both padded runId', { status: 'admitted', runId: ' run-secret-both\n' }],
    ['number runId', { status: 'admitted', runId: 12345 }],
    ['boolean runId', { status: 'reused', runId: true }],
    ['object runId', { status: 'admitted', runId: { id: 'run-1' } }],
    ['array runId', { status: 'reused', runId: ['run-1'] }],
    ['symbol runId', { status: 'admitted', runId: Symbol('run-1') }],
  ] as const)(
    'rejects %s through the sweep, keeps failed visible, and lets later heads proceed',
    async (_, badOutcome) => {
      const { pullRequests, snapshots } = makeFixtureMaps();
      const recorded: RecoverySweepSummary[] = [];
      const reporter = createSweepReporter(
        { recordRecoverySweep: (summary) => recorded.push(summary) },
        () => undefined,
      );

      const enqueue = createSweepRecoveryEnqueue({
        resolvePullRequest: async (id) => pullRequests.get(identityKey(id)),
        resolveSnapshot: async (head) => snapshots.get(snapshotKey(head)),
        admitOnce: async (_key, snapshot) => {
          if (snapshot.pullRequestId === pullRequestA1) {
            return badOutcome as unknown as HeadAdmissionReceipt;
          }
          return { status: 'admitted', runId: 'opaque:valid/2' };
        },
      });

      await expect(enqueue(instA, headA1)).rejects.toThrow(
        'Open PR head recovery failed: invalid receipt',
      );

      const sweep = makeTwoHeadSweep(enqueue);
      const result = await sweep.run();
      expect(result).toEqual({ admitted: 1, reused: 0, failed: 1 });

      await reporter(result);
      expect(recorded).toEqual([
        { evidence: 'incomplete', missedPullRequests: null, twoPositiveEligible: null },
      ]);
      expectNoRawIdentifiersOrException(recorded, [
        tenantA,
        installationA,
        repositoryId,
        pullRequestA1,
        pullRequestA2,
        snapshotA1,
        snapshotA2,
        sha1,
        sha2,
        'run-secret-lead',
        'run-secret-trail',
        'run-secret-both',
        'opaque:valid/2',
      ]);
    },
  );

  it.each([
    ['undefined outcome', undefined],
    ['null outcome', null],
    ['string outcome', 'admitted'],
    ['number outcome', 42],
    ['boolean outcome', true],
    ['array outcome', ['admitted', 'run-1']],
    ['missing status', { runId: 'run-1' }],
    ['unknown status with raw id', { status: 'raw-secret-status-xyz', runId: 'run-raw-xyz' }],
    ['padded admitted status', { status: 'admitted ', runId: 'run-1' }],
    ['padded reused status', { status: ' reused', runId: 'run-1' }],
    ['number status', { status: 200, runId: 'run-1' }],
  ] as const)(
    'rejects malformed outcome (%s) without echoing raw values and keeps later heads moving',
    async (_, badOutcome) => {
      const { pullRequests, snapshots } = makeFixtureMaps();
      const enqueue = createSweepRecoveryEnqueue({
        resolvePullRequest: async (id) => pullRequests.get(identityKey(id)),
        resolveSnapshot: async (head) => snapshots.get(snapshotKey(head)),
        admitOnce: async (_key, snapshot) => {
          if (snapshot.pullRequestId === pullRequestA1) {
            return badOutcome as unknown as HeadAdmissionReceipt;
          }
          return { status: 'admitted', runId: 'run-ok-2' };
        },
      });

      await expect(enqueue(instA, headA1)).rejects.toThrow(
        'Open PR head recovery failed: invalid receipt',
      );
      await expect(enqueue(instA, headA1)).rejects.not.toThrow(/raw-secret-status-xyz|run-raw-xyz/);

      const result = await makeTwoHeadSweep(enqueue).run();
      expect(result).toEqual({ admitted: 1, reused: 0, failed: 1 });
    },
  );

  it('captures status and runId once so later getter mutations cannot alter validation', async () => {
    const { pullRequests, snapshots } = makeFixtureMaps();
    let statusReads = 0;
    let runIdReads = 0;
    const outcome = {
      get status() {
        statusReads += 1;
        return statusReads === 1 ? 'admitted' : 'invalid';
      },
      get runId() {
        runIdReads += 1;
        return runIdReads === 1 ? 'opaque:captured-once' : '   ';
      },
    };

    const enqueue = createSweepRecoveryEnqueue({
      resolvePullRequest: async (id) => pullRequests.get(identityKey(id)),
      resolveSnapshot: async (head) => snapshots.get(snapshotKey(head)),
      admitOnce: async () => outcome as unknown as HeadAdmissionReceipt,
    });

    await expect(enqueue(instA, headA1)).resolves.toBe('admitted');
    expect(statusReads).toBe(1);
    expect(runIdReads).toBe(1);
  });

  it('recovers a committed admission whose reply was lost via a reused receipt without a second enqueue', async () => {
    const { pullRequests, snapshots } = makeFixtureMaps();
    const runs = new Map<string, { runId: string; snapshot: ResolvedHeadSnapshot }>();
    const admissions: Array<{ key: string; runId: string }> = [];
    let lostReplyOnce = true;

    const recorded: RecoverySweepSummary[] = [];
    const reporter = createSweepReporter(
      { recordRecoverySweep: (summary) => recorded.push(summary) },
      () => undefined,
    );

    const enqueue = createSweepRecoveryEnqueue({
      resolvePullRequest: async (id) => pullRequests.get(identityKey(id)),
      resolveSnapshot: async (head) => snapshots.get(snapshotKey(head)),
      admitOnce: async (processingKey, snapshot) => {
        const expectedKey = reviewRunProcessingKey(snapshot);
        if (expectedKey !== processingKey) {
          throw new Error('Processing key does not match snapshot identity');
        }
        const existing = runs.get(processingKey);
        if (existing) {
          return { status: 'reused', runId: existing.runId };
        }
        const runId = `opaque:run-${runs.size + 1}`;
        runs.set(processingKey, { runId, snapshot: Object.freeze({ ...snapshot }) });
        admissions.push({ key: processingKey, runId });
        if (snapshot.pullRequestId === pullRequestA1 && lostReplyOnce) {
          lostReplyOnce = false;
          throw new Error(`lost reply for ${runId} on ${pullRequestA1}`);
        }
        return { status: 'admitted', runId };
      },
    });

    const sweep = makeTwoHeadSweep(enqueue);

    const firstResult = await sweep.run();
    expect(firstResult).toEqual({ admitted: 1, reused: 0, failed: 1 });
    expect(runs.size).toBe(2);
    expect(admissions).toHaveLength(2);
    await reporter(firstResult);

    const secondResult = await sweep.run();
    expect(secondResult).toEqual({ admitted: 0, reused: 2, failed: 0 });
    expect(runs.size).toBe(2);
    expect(admissions).toHaveLength(2);
    await reporter(secondResult);

    expect(recorded).toEqual([
      { evidence: 'incomplete', missedPullRequests: null, twoPositiveEligible: null },
      { evidence: 'complete', missedPullRequests: 0, twoPositiveEligible: false },
    ]);
    expectNoRawIdentifiersOrException(recorded, [
      tenantA,
      installationA,
      repositoryId,
      pullRequestA1,
      pullRequestA2,
      snapshotA1,
      snapshotA2,
      sha1,
      sha2,
      'opaque:run-1',
      'opaque:run-2',
      'lost reply',
    ]);
  });

  it('keeps invalid committed reply visible as failed and recovers cleanly on the next sweep', async () => {
    const { pullRequests, snapshots } = makeFixtureMaps();
    const runs = new Map<string, { runId: string }>();
    const admissions: string[] = [];
    let corruptReplyOnce = true;

    const enqueue = createSweepRecoveryEnqueue({
      resolvePullRequest: async (id) => pullRequests.get(identityKey(id)),
      resolveSnapshot: async (head) => snapshots.get(snapshotKey(head)),
      admitOnce: async (processingKey, snapshot) => {
        const existing = runs.get(processingKey);
        if (existing) {
          return { status: 'reused', runId: existing.runId };
        }
        const runId = `opaque:committed-${runs.size + 1}`;
        runs.set(processingKey, { runId });
        admissions.push(processingKey);
        if (snapshot.pullRequestId === pullRequestA1 && corruptReplyOnce) {
          corruptReplyOnce = false;
          return { status: 'admitted', runId: '   ' };
        }
        return { status: 'admitted', runId };
      },
    });

    const sweep = makeTwoHeadSweep(enqueue);

    await expect(sweep.run()).resolves.toEqual({ admitted: 1, reused: 0, failed: 1 });
    expect(admissions).toHaveLength(2);

    await expect(sweep.run()).resolves.toEqual({ admitted: 0, reused: 2, failed: 0 });
    expect(admissions).toHaveLength(2);
  });
});
