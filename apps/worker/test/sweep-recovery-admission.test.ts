import { describe, expect, it, vi } from 'vitest';
import { reviewRunProcessingKey } from '@ctr/db';
import {
  createOpenPrSweep,
  type OpenHeadPage,
  type SweepHead,
  type SweepInstallation,
} from '../src/open-pr-sweep.js';
import {
  createSweepRecoveryEnqueue,
  type OpenPrHeadCandidate,
  type PullRequestIdentity,
  type ResolvedHeadSnapshot,
  type ResolvedPullRequest,
} from '../src/sweep-recovery-admission.js';

const tenantA = '00000000-0000-4000-8000-0000000000a1';
const tenantB = '00000000-0000-4000-8000-0000000000b1';
const installationA = '00000000-0000-4000-8000-0000000000a2';
const installationB = '00000000-0000-4000-8000-0000000000b2';
const pullRequestA1 = '00000000-0000-4000-8000-0000000000a3';
const pullRequestA2 = '00000000-0000-4000-8000-0000000000a4';
const pullRequestB1 = '00000000-0000-4000-8000-0000000000b3';
const snapshotA1V1 = '00000000-0000-4000-8000-0000000000c1';
const snapshotA1V2 = '00000000-0000-4000-8000-0000000000c2';
const snapshotA2V1 = '00000000-0000-4000-8000-0000000000c3';
const snapshotB1V1 = '00000000-0000-4000-8000-0000000000d1';

const sha1 = '1'.repeat(40);
const sha2 = '2'.repeat(40);
const sha3 = '3'.repeat(40);

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createAtomicAdmissionStandIn() {
  const runs = new Map<string, { runId: string; snapshot: ResolvedHeadSnapshot }>();
  const admissions: Array<{ key: string; runId: string; source: 'sweep' | 'webhook' }> = [];

  async function admit(
    source: 'sweep' | 'webhook',
    processingKey: string,
    snapshot: ResolvedHeadSnapshot,
  ): Promise<{ readonly status: 'admitted' | 'reused'; readonly runId: string }> {
    const derivedKey = reviewRunProcessingKey(snapshot);
    if (derivedKey !== processingKey) {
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
  return `${identity.tenantId}|${identity.installationId}|${identity.repositoryId}|${identity.pullNumber}|${identity.headSha}`;
}

function snapshotKey(head: OpenPrHeadCandidate): string {
  return `${head.tenantId}|${head.installationId}|${head.pullRequestId}|${head.headSha}`;
}

describe('sweep recovery admission adapter', () => {
  const instA: SweepInstallation = { tenantId: tenantA, installationId: installationA };
  const headA1: SweepHead = { repositoryId: 'repo-1', pullNumber: 101, headSha: sha1 };
  const resolvedA1: ResolvedPullRequest = {
    ...instA,
    ...headA1,
    pullRequestId: pullRequestA1,
  };
  const snapA1: ResolvedHeadSnapshot = {
    tenantId: tenantA,
    installationId: installationA,
    pullRequestId: pullRequestA1,
    headSha: sha1,
    commitSnapshotId: snapshotA1V1,
  };

  it('rejects unresolved pull request lookup before snapshot resolution or admission', async () => {
    const resolvePullRequest = vi.fn(async () => undefined);
    const resolveSnapshot = vi.fn(async () => snapA1);
    const admitOnce = vi.fn(async () => ({ status: 'admitted' as const, runId: 'run-1' }));
    const enqueue = createSweepRecoveryEnqueue({ resolvePullRequest, resolveSnapshot, admitOnce });

    await expect(enqueue(instA, headA1)).rejects.toThrow(/unresolved/i);
    expect(resolvePullRequest).toHaveBeenCalledOnce();
    expect(resolveSnapshot).not.toHaveBeenCalled();
    expect(admitOnce).not.toHaveBeenCalled();
  });

  it.each([
    ['tenant', { ...resolvedA1, tenantId: tenantB }],
    ['installation', { ...resolvedA1, installationId: installationB }],
    ['repository', { ...resolvedA1, repositoryId: 'repo-other' }],
    ['pull number', { ...resolvedA1, pullNumber: 999 }],
    ['head sha', { ...resolvedA1, headSha: sha2 }],
    ['blank pull request id', { ...resolvedA1, pullRequestId: '   ' }],
  ] as const)(
    'rejects mismatched or invalid pull request lookup (%s) with no side effects',
    async (_, badResolved) => {
      const resolvePullRequest = vi.fn(async () => badResolved);
      const resolveSnapshot = vi.fn(async () => snapA1);
      const admitOnce = vi.fn(async () => ({ status: 'admitted' as const, runId: 'run-1' }));
      const enqueue = createSweepRecoveryEnqueue({
        resolvePullRequest,
        resolveSnapshot,
        admitOnce,
      });

      await expect(enqueue(instA, headA1)).rejects.toThrow();
      expect(resolveSnapshot).not.toHaveBeenCalled();
      expect(admitOnce).not.toHaveBeenCalled();
    },
  );

  it('captures candidate identity and lookup result immutably across async boundaries', async () => {
    const lookupBarrier = deferred();
    const snapshotEntered = deferred();
    const snapshotBarrier = deferred();
    const mutableInst = { ...instA };
    const mutableHead = { ...headA1 };
    const mutableResolved = { ...resolvedA1 };
    const standIn = createAtomicAdmissionStandIn();

    const enqueue = createSweepRecoveryEnqueue({
      resolvePullRequest: async () => {
        await lookupBarrier.promise;
        return mutableResolved;
      },
      resolveSnapshot: async (candidate) => {
        snapshotEntered.resolve();
        await snapshotBarrier.promise;
        return { ...candidate, commitSnapshotId: snapshotA1V1 };
      },
      admitOnce: standIn.admitFromSweep,
    });

    const pending = enqueue(mutableInst, mutableHead);
    mutableInst.tenantId = tenantB;
    mutableInst.installationId = installationB;
    mutableHead.repositoryId = 'repo-mutated';
    mutableHead.pullNumber = 777;
    mutableHead.headSha = sha3;
    lookupBarrier.resolve();

    await snapshotEntered.promise;
    mutableResolved.tenantId = tenantB;
    mutableResolved.installationId = installationB;
    mutableResolved.pullRequestId = pullRequestB1;
    mutableResolved.headSha = sha3;
    snapshotBarrier.resolve();

    await expect(pending).resolves.toBe('admitted');
    expect(standIn.admissions).toEqual([
      { key: reviewRunProcessingKey(snapA1), runId: 'run-1', source: 'sweep' },
    ]);
  });

  it('surfaces unresolved and mismatched snapshots as sweep failures while admitting valid heads', async () => {
    const headMissingSnapshot: SweepHead = {
      repositoryId: 'repo-1',
      pullNumber: 102,
      headSha: sha2,
    };
    const headBadSnapshot: SweepHead = { repositoryId: 'repo-1', pullNumber: 103, headSha: sha3 };

    const pullRequests = new Map<string, ResolvedPullRequest>([
      [identityKey({ ...instA, ...headA1 }), resolvedA1],
      [
        identityKey({ ...instA, ...headMissingSnapshot }),
        { ...instA, ...headMissingSnapshot, pullRequestId: pullRequestA2 },
      ],
      [
        identityKey({ ...instA, ...headBadSnapshot }),
        { ...instA, ...headBadSnapshot, pullRequestId: pullRequestB1 },
      ],
    ]);
    const snapshots = new Map<string, ResolvedHeadSnapshot>([
      [snapshotKey({ ...instA, pullRequestId: pullRequestA1, headSha: sha1 }), snapA1],
      [
        snapshotKey({ ...instA, pullRequestId: pullRequestB1, headSha: sha3 }),
        {
          tenantId: tenantB,
          installationId: installationA,
          pullRequestId: pullRequestB1,
          headSha: sha3,
          commitSnapshotId: snapshotB1V1,
        },
      ],
    ]);
    const standIn = createAtomicAdmissionStandIn();
    const sweep = createOpenPrSweep({
      installationPage: async () => ({ installations: [instA], next: null }),
      repositoryPage: async (installation) => ({
        installationId: installation.installationId,
        repositories: [{ repositoryId: 'repo-1' }],
        next: null,
      }),
      openHeadPage: async (_installation, repositoryId): Promise<OpenHeadPage> => ({
        repositoryId,
        heads: [
          { pullNumber: headA1.pullNumber, headSha: headA1.headSha },
          { pullNumber: headMissingSnapshot.pullNumber, headSha: headMissingSnapshot.headSha },
          { pullNumber: headBadSnapshot.pullNumber, headSha: headBadSnapshot.headSha },
        ],
        next: null,
      }),
      enqueue: createSweepRecoveryEnqueue({
        resolvePullRequest: async (id) => pullRequests.get(identityKey(id)),
        resolveSnapshot: async (head) => snapshots.get(snapshotKey(head)),
        admitOnce: standIn.admitFromSweep,
      }),
    });

    await expect(sweep.run()).resolves.toEqual({ admitted: 1, reused: 0, failed: 2 });
    expect(standIn.runs.size).toBe(1);
    expect([...standIn.runs.keys()]).toEqual([reviewRunProcessingKey(snapA1)]);
  });

  it('races webhook and sweep in both orders against one shared atomic admission stand-in', async () => {
    const webhookFirstStandIn = createAtomicAdmissionStandIn();
    const webhookFirstSweep = createOpenPrSweep({
      installationPage: async () => ({ installations: [instA], next: null }),
      repositoryPage: async (installation) => ({
        installationId: installation.installationId,
        repositories: [{ repositoryId: 'repo-1' }],
        next: null,
      }),
      openHeadPage: async (_installation, repositoryId) => ({
        repositoryId,
        heads: [{ pullNumber: headA1.pullNumber, headSha: headA1.headSha }],
        next: null,
      }),
      enqueue: createSweepRecoveryEnqueue({
        resolvePullRequest: async () => resolvedA1,
        resolveSnapshot: async () => snapA1,
        admitOnce: webhookFirstStandIn.admitFromSweep,
      }),
    });

    const firstWebhook = await webhookFirstStandIn.admitFromWebhook(snapA1);
    const firstSweepResult = await webhookFirstSweep.run();
    expect(firstWebhook.status).toBe('admitted');
    expect(firstSweepResult).toEqual({ admitted: 0, reused: 1, failed: 0 });
    expect(webhookFirstStandIn.runs.size).toBe(1);
    expect(webhookFirstStandIn.admissions).toEqual([
      { key: reviewRunProcessingKey(snapA1), runId: 'run-1', source: 'webhook' },
    ]);

    const sweepFirstStandIn = createAtomicAdmissionStandIn();
    const sweepFirstSweep = createOpenPrSweep({
      installationPage: async () => ({ installations: [instA], next: null }),
      repositoryPage: async (installation) => ({
        installationId: installation.installationId,
        repositories: [{ repositoryId: 'repo-1' }],
        next: null,
      }),
      openHeadPage: async (_installation, repositoryId) => ({
        repositoryId,
        heads: [{ pullNumber: headA1.pullNumber, headSha: headA1.headSha }],
        next: null,
      }),
      enqueue: createSweepRecoveryEnqueue({
        resolvePullRequest: async () => resolvedA1,
        resolveSnapshot: async () => snapA1,
        admitOnce: sweepFirstStandIn.admitFromSweep,
      }),
    });

    const secondSweepResult = await sweepFirstSweep.run();
    const secondWebhook = await sweepFirstStandIn.admitFromWebhook(snapA1);
    expect(secondSweepResult).toEqual({ admitted: 1, reused: 0, failed: 0 });
    expect(secondWebhook).toEqual({ status: 'reused', runId: 'run-1' });
    expect(sweepFirstStandIn.runs.size).toBe(1);
    expect(sweepFirstStandIn.admissions).toEqual([
      { key: reviewRunProcessingKey(snapA1), runId: 'run-1', source: 'sweep' },
    ]);
  });

  it('handles repeated pages, one advanced head, concurrent webhook admission, and tenant isolation', async () => {
    const instB: SweepInstallation = { tenantId: tenantB, installationId: installationB };
    const headA2: SweepHead = { repositoryId: 'repo-1', pullNumber: 102, headSha: sha2 };
    const headB1: SweepHead = { repositoryId: 'repo-1', pullNumber: 101, headSha: sha1 };

    let currentA1Sha = sha1;
    let currentA1SnapshotId = snapshotA1V1;

    const standIn = createAtomicAdmissionStandIn();
    const sweep = createOpenPrSweep({
      installationPage: async (after) =>
        after === null
          ? { installations: [instA], next: 'inst-page-2' }
          : { installations: [instB], next: null },
      repositoryPage: async (installation) => ({
        installationId: installation.installationId,
        repositories: [{ repositoryId: 'repo-1' }],
        next: null,
      }),
      openHeadPage: async (installation, repositoryId, after) => {
        if (installation.tenantId === tenantA) {
          if (after === null) {
            return {
              repositoryId,
              heads: [{ pullNumber: 101, headSha: currentA1Sha }],
              next: 'a-page-2',
            };
          }
          return {
            repositoryId,
            heads: [{ pullNumber: headA2.pullNumber, headSha: headA2.headSha }],
            next: null,
          };
        }
        return {
          repositoryId,
          heads: [{ pullNumber: headB1.pullNumber, headSha: headB1.headSha }],
          next: null,
        };
      },
      enqueue: createSweepRecoveryEnqueue({
        resolvePullRequest: async (identity) => {
          if (
            identity.tenantId === tenantA &&
            identity.installationId === installationA &&
            identity.repositoryId === 'repo-1' &&
            identity.pullNumber === 101 &&
            identity.headSha === currentA1Sha
          ) {
            return { ...identity, pullRequestId: pullRequestA1 };
          }
          if (
            identity.tenantId === tenantA &&
            identity.installationId === installationA &&
            identity.repositoryId === 'repo-1' &&
            identity.pullNumber === 102 &&
            identity.headSha === sha2
          ) {
            return { ...identity, pullRequestId: pullRequestA2 };
          }
          if (
            identity.tenantId === tenantB &&
            identity.installationId === installationB &&
            identity.repositoryId === 'repo-1' &&
            identity.pullNumber === 101 &&
            identity.headSha === sha1
          ) {
            return { ...identity, pullRequestId: pullRequestB1 };
          }
          return undefined;
        },
        resolveSnapshot: async (head) => {
          if (head.tenantId === tenantA && head.pullRequestId === pullRequestA1) {
            return { ...head, commitSnapshotId: currentA1SnapshotId };
          }
          if (head.tenantId === tenantA && head.pullRequestId === pullRequestA2) {
            return { ...head, commitSnapshotId: snapshotA2V1 };
          }
          if (head.tenantId === tenantB && head.pullRequestId === pullRequestB1) {
            return { ...head, commitSnapshotId: snapshotB1V1 };
          }
          return undefined;
        },
        admitOnce: standIn.admitFromSweep,
      }),
    });

    const snapB1: ResolvedHeadSnapshot = {
      tenantId: tenantB,
      installationId: installationB,
      pullRequestId: pullRequestB1,
      headSha: sha1,
      commitSnapshotId: snapshotB1V1,
    };

    // First sweep races a webhook admission for tenant B's PR #101 (same repo/number/sha as tenant A's).
    const [firstSweep, webhookB1] = await Promise.all([
      sweep.run(),
      standIn.admitFromWebhook(snapB1),
    ]);

    expect(firstSweep.failed).toBe(0);
    expect(firstSweep.admitted + firstSweep.reused).toBe(3);
    expect(standIn.runs.size).toBe(3);
    expect(webhookB1.status === 'admitted' ? firstSweep.admitted : firstSweep.admitted - 1).toBe(2);

    // Repeat the same pages on the next sweep: every head is reused.
    await expect(sweep.run()).resolves.toEqual({ admitted: 0, reused: 3, failed: 0 });
    expect(standIn.runs.size).toBe(3);

    // Advance tenant A's PR #101 to a new head and snapshot; others stay reused.
    currentA1Sha = sha3;
    currentA1SnapshotId = snapshotA1V2;
    await expect(sweep.run()).resolves.toEqual({ admitted: 1, reused: 2, failed: 0 });
    expect(standIn.runs.size).toBe(4);

    const keyA1V1 = reviewRunProcessingKey(snapA1);
    const keyA1V2 = reviewRunProcessingKey({
      tenantId: tenantA,
      pullRequestId: pullRequestA1,
      headSha: sha3,
      commitSnapshotId: snapshotA1V2,
    });
    const keyA2V1 = reviewRunProcessingKey({
      tenantId: tenantA,
      pullRequestId: pullRequestA2,
      headSha: sha2,
      commitSnapshotId: snapshotA2V1,
    });
    const keyB1V1 = reviewRunProcessingKey(snapB1);

    expect(keyA1V1).not.toBe(keyB1V1);
    expect(standIn.runs.has(keyA1V1)).toBe(true);
    expect(standIn.runs.has(keyA1V2)).toBe(true);
    expect(standIn.runs.has(keyA2V1)).toBe(true);
    expect(standIn.runs.has(keyB1V1)).toBe(true);
  });
});
