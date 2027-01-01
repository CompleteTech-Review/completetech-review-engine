import { describe, expect, it, vi } from 'vitest';
import { reviewRunProcessingKey } from '@ctr/db';
import { createSweepReporter, type RecoverySweepSummary } from '@ctr/observability';
import {
  createOpenPrSweep,
  type OpenHeadPage,
  type SweepResult,
  type SweepInstallation,
} from '../src/open-pr-sweep.js';
import {
  createSweepRecoveryEnqueue,
  type OpenPrHeadCandidate,
  type PullRequestIdentity,
  type ResolvedHeadSnapshot,
  type ResolvedPullRequest,
} from '../src/sweep-recovery-admission.js';

type AdmissionSource = 'sweep' | 'webhook';
type RacePoint = 'before-head-lookup' | 'between-lookup-and-admission' | 'after-sweep-admission';

const instA: SweepInstallation = {
  tenantId: '00000000-0000-4000-8000-0000000000a1',
  installationId: '00000000-0000-4000-8000-0000000000a2',
};
const instB: SweepInstallation = {
  tenantId: '00000000-0000-4000-8000-0000000000b1',
  installationId: '00000000-0000-4000-8000-0000000000b2',
};

const sharedRepositoryId = 'repo-shared';
const sharedPullNumber = 101;
const prA1 = '00000000-0000-4000-8000-0000000000a3';
const prB1 = '00000000-0000-4000-8000-0000000000b3';
const sha1 = '1'.repeat(40);
const sha2 = '2'.repeat(40);
const snapA1V1Id = '00000000-0000-4000-8000-0000000000c1';
const snapA1V2Id = '00000000-0000-4000-8000-0000000000c2';
const snapB1V1Id = '00000000-0000-4000-8000-0000000000d1';

const snapA1V1: ResolvedHeadSnapshot = Object.freeze({
  ...instA,
  pullRequestId: prA1,
  headSha: sha1,
  commitSnapshotId: snapA1V1Id,
});
const snapA1V2: ResolvedHeadSnapshot = Object.freeze({
  ...instA,
  pullRequestId: prA1,
  headSha: sha2,
  commitSnapshotId: snapA1V2Id,
});
const snapB1V1: ResolvedHeadSnapshot = Object.freeze({
  ...instB,
  pullRequestId: prB1,
  headSha: sha1,
  commitSnapshotId: snapB1V1Id,
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

interface RecordedHandoff {
  readonly key: string;
  readonly runId: string;
  readonly source: AdmissionSource;
  readonly snapshot: ResolvedHeadSnapshot;
}

interface RecordedEvent {
  readonly key: string;
  readonly runId: string;
  readonly source: AdmissionSource;
  readonly status: 'admitted' | 'reused';
}

function createRecordingAdmissionFixture() {
  const runs = new Map<string, RecordedHandoff>();
  const handoffs: RecordedHandoff[] = [];
  const events: RecordedEvent[] = [];

  async function commit(
    source: AdmissionSource,
    processingKey: string,
    snapshot: ResolvedHeadSnapshot,
  ): Promise<{ readonly status: 'admitted' | 'reused'; readonly runId: string }> {
    if (reviewRunProcessingKey(snapshot) !== processingKey) {
      throw new Error('Processing key mismatch');
    }
    const existing = runs.get(processingKey);
    if (existing) {
      events.push({ key: processingKey, runId: existing.runId, source, status: 'reused' });
      return { status: 'reused', runId: existing.runId };
    }
    const frozen = Object.freeze({ ...snapshot });
    const record: RecordedHandoff = Object.freeze({
      key: processingKey,
      runId: `run-${runs.size + 1}`,
      source,
      snapshot: frozen,
    });
    runs.set(processingKey, record);
    handoffs.push(record);
    events.push({ key: processingKey, runId: record.runId, source, status: 'admitted' });
    return { status: 'admitted', runId: record.runId };
  }

  return {
    runs,
    handoffs,
    events,
    admitFromSweep: (key: string, snapshot: ResolvedHeadSnapshot) => commit('sweep', key, snapshot),
    admitFromWebhook: (snapshot: ResolvedHeadSnapshot) =>
      commit('webhook', reviewRunProcessingKey(snapshot), snapshot),
  };
}

function createHarness(racePoint: RacePoint | null) {
  const fixture = createRecordingAdmissionFixture();
  const reachedBarrier = deferred();
  const releaseSweep = deferred();
  const lookupCalls: PullRequestIdentity[] = [];
  let barrierArmed = racePoint !== null;
  let headASha = sha1;
  let headASnapshot = snapA1V1;
  let failHeadASnapshot = false;

  const isTargetA1 = (identity: { tenantId: string; headSha: string }) =>
    identity.tenantId === instA.tenantId && identity.headSha === sha1;

  const resolvePullRequest = async (
    identity: PullRequestIdentity,
  ): Promise<ResolvedPullRequest | undefined> => {
    lookupCalls.push({ ...identity });
    if (
      identity.tenantId === instA.tenantId &&
      identity.installationId === instA.installationId &&
      identity.repositoryId === sharedRepositoryId &&
      identity.pullNumber === sharedPullNumber &&
      identity.headSha === headASha
    ) {
      return { ...identity, pullRequestId: prA1 };
    }
    if (
      identity.tenantId === instB.tenantId &&
      identity.installationId === instB.installationId &&
      identity.repositoryId === sharedRepositoryId &&
      identity.pullNumber === sharedPullNumber &&
      identity.headSha === sha1
    ) {
      return { ...identity, pullRequestId: prB1 };
    }
    return undefined;
  };

  const resolveSnapshot = async (
    candidate: OpenPrHeadCandidate,
  ): Promise<ResolvedHeadSnapshot | undefined> => {
    if (candidate.tenantId === instA.tenantId && candidate.pullRequestId === prA1) {
      if (barrierArmed && racePoint === 'between-lookup-and-admission' && isTargetA1(candidate)) {
        barrierArmed = false;
        reachedBarrier.resolve();
        await releaseSweep.promise;
      }
      if (failHeadASnapshot) return undefined;
      return headASnapshot;
    }
    if (candidate.tenantId === instB.tenantId && candidate.pullRequestId === prB1) {
      return snapB1V1;
    }
    return undefined;
  };

  const admitOnce = async (processingKey: string, snapshot: ResolvedHeadSnapshot) => {
    const receipt = await fixture.admitFromSweep(processingKey, snapshot);
    if (barrierArmed && racePoint === 'after-sweep-admission' && isTargetA1(snapshot)) {
      barrierArmed = false;
      reachedBarrier.resolve();
      await releaseSweep.promise;
    }
    return receipt;
  };

  const sweep = createOpenPrSweep({
    installationPage: async (after) =>
      after === null
        ? { installations: [instA], next: 'inst-page-2' }
        : { installations: [instB], next: null },
    repositoryPage: async (installation) => ({
      installationId: installation.installationId,
      repositories: [{ repositoryId: sharedRepositoryId }],
      next: null,
    }),
    openHeadPage: async (installation, repositoryId): Promise<OpenHeadPage> => {
      if (
        barrierArmed &&
        racePoint === 'before-head-lookup' &&
        installation.tenantId === instA.tenantId
      ) {
        barrierArmed = false;
        reachedBarrier.resolve();
        await releaseSweep.promise;
      }
      return {
        repositoryId,
        heads: [
          {
            pullNumber: sharedPullNumber,
            headSha: installation.tenantId === instA.tenantId ? headASha : sha1,
          },
        ],
        next: null,
      };
    },
    enqueue: createSweepRecoveryEnqueue({ resolvePullRequest, resolveSnapshot, admitOnce }),
  });

  return {
    fixture,
    sweep,
    reachedBarrier,
    releaseSweep,
    lookupCalls,
    advanceHeadAToSha2: () => {
      headASha = sha2;
      headASnapshot = snapA1V2;
    },
    setFailHeadASnapshot: (fail: boolean) => {
      failHeadASnapshot = fail;
    },
  };
}

function createReporterRecorder() {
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
  return { summaries, alerts, report };
}

describe('sweep and webhook race matrix', () => {
  const cases: ReadonlyArray<{
    readonly racePoint: RacePoint;
    readonly expectedFirst: SweepResult;
    readonly expectedA1Order: readonly RecordedEvent['source'][];
    readonly expectedA1Statuses: readonly RecordedEvent['status'][];
  }> = [
    {
      racePoint: 'before-head-lookup',
      expectedFirst: { admitted: 1, reused: 1, failed: 0 },
      expectedA1Order: ['webhook', 'sweep'],
      expectedA1Statuses: ['admitted', 'reused'],
    },
    {
      racePoint: 'between-lookup-and-admission',
      expectedFirst: { admitted: 1, reused: 1, failed: 0 },
      expectedA1Order: ['webhook', 'sweep'],
      expectedA1Statuses: ['admitted', 'reused'],
    },
    {
      racePoint: 'after-sweep-admission',
      expectedFirst: { admitted: 2, reused: 0, failed: 0 },
      expectedA1Order: ['sweep', 'webhook'],
      expectedA1Statuses: ['admitted', 'reused'],
    },
  ];

  const keyA1V1 = reviewRunProcessingKey(snapA1V1);
  const keyA1V2 = reviewRunProcessingKey(snapA1V2);
  const keyB1V1 = reviewRunProcessingKey(snapB1V1);

  it.each(cases)(
    'produces one handoff per head and exact totals when webhook commits $racePoint',
    async ({ racePoint, expectedFirst, expectedA1Order, expectedA1Statuses }) => {
      const h = createHarness(racePoint);

      const pendingSweep = h.sweep.run();
      await h.reachedBarrier.promise;

      const webhookReceipt = await h.fixture.admitFromWebhook(snapA1V1);
      expect(webhookReceipt.status).toBe(
        racePoint === 'after-sweep-admission' ? 'reused' : 'admitted',
      );
      h.releaseSweep.resolve();

      const first = await pendingSweep;
      expect(first).toEqual(expectedFirst);
      expect(keyA1V1).not.toBe(keyB1V1);
      expect(h.fixture.runs.size).toBe(2);
      expect(h.fixture.handoffs).toHaveLength(2);
      expect(h.fixture.handoffs.map((entry) => entry.key).sort()).toEqual(
        [keyA1V1, keyB1V1].sort(),
      );

      const a1Events = h.fixture.events.filter((event) => event.key === keyA1V1);
      expect(a1Events.map((event) => event.source)).toEqual(expectedA1Order);
      expect(a1Events.map((event) => event.status)).toEqual(expectedA1Statuses);
      expect(new Set(a1Events.map((event) => event.runId)).size).toBe(1);

      const repeat = await h.sweep.run();
      expect(repeat).toEqual({ admitted: 0, reused: 2, failed: 0 });
      expect(h.fixture.handoffs).toHaveLength(2);

      h.advanceHeadAToSha2();
      const advanced = await h.sweep.run();
      expect(advanced).toEqual({ admitted: 1, reused: 1, failed: 0 });
      expect(h.fixture.runs.size).toBe(3);
      expect(h.fixture.handoffs).toHaveLength(3);
      expect(h.fixture.runs.has(keyA1V2)).toBe(true);

      const recorder = createReporterRecorder();
      await recorder.report(first);
      await recorder.report(repeat);
      await recorder.report(advanced);
      expect(recorder.summaries).toEqual([
        {
          evidence: 'complete',
          missedPullRequests: expectedFirst.admitted,
          twoPositiveEligible: false,
        },
        { evidence: 'complete', missedPullRequests: 0, twoPositiveEligible: false },
        { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: false },
      ]);
      expect(recorder.alerts).toEqual([]);
    },
  );

  it('alerts only on two consecutive complete sweeps with newly admitted heads', async () => {
    const h = createHarness('between-lookup-and-admission');
    const recorder = createReporterRecorder();

    const pendingFirst = h.sweep.run();
    await h.reachedBarrier.promise;
    const webhookReceipt = await h.fixture.admitFromWebhook(snapA1V1);
    expect(webhookReceipt.status).toBe('admitted');
    h.releaseSweep.resolve();

    const first = await pendingFirst;
    await recorder.report(first);

    h.advanceHeadAToSha2();
    const second = await h.sweep.run();
    await recorder.report(second);

    expect(first).toEqual({ admitted: 1, reused: 1, failed: 0 });
    expect(second).toEqual({ admitted: 1, reused: 1, failed: 0 });
    expect(h.fixture.handoffs).toHaveLength(3);
    expect(recorder.summaries).toEqual([
      { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: false },
      { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: true },
    ]);
    expect(recorder.alerts).toEqual([{ missedPullRequests: 1 }]);
  });

  it('breaks the consecutive-miss streak when an intermediate sweep is incomplete', async () => {
    const h = createHarness('before-head-lookup');
    const recorder = createReporterRecorder();

    const pendingFirst = h.sweep.run();
    await h.reachedBarrier.promise;
    await h.fixture.admitFromWebhook(snapA1V1);
    h.releaseSweep.resolve();

    const first = await pendingFirst;
    await recorder.report(first);

    h.advanceHeadAToSha2();
    h.setFailHeadASnapshot(true);
    const incomplete = await h.sweep.run();
    await recorder.report(incomplete);

    h.setFailHeadASnapshot(false);
    const recovered = await h.sweep.run();
    await recorder.report(recovered);

    expect(first).toEqual({ admitted: 1, reused: 1, failed: 0 });
    expect(incomplete).toEqual({ admitted: 0, reused: 1, failed: 1 });
    expect(recovered).toEqual({ admitted: 1, reused: 1, failed: 0 });
    expect(h.fixture.handoffs).toHaveLength(3);
    expect(recorder.summaries).toEqual([
      { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: false },
      { evidence: 'incomplete', missedPullRequests: null, twoPositiveEligible: null },
      { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: false },
    ]);
    expect(recorder.alerts).toEqual([]);
  });

  it('reports actual scheduled sweep results while competing with a webhook commit', async () => {
    vi.useFakeTimers();
    try {
      const h = createHarness('after-sweep-admission');
      const recorder = createReporterRecorder();
      const reportErrors: unknown[] = [];

      const stop = h.sweep.schedule(100, recorder.report, (_result, error) => {
        reportErrors.push(error);
      });
      try {
        await vi.advanceTimersByTimeAsync(100);
        await h.reachedBarrier.promise;

        const webhookReceipt = await h.fixture.admitFromWebhook(snapA1V1);
        expect(webhookReceipt.status).toBe('reused');
        h.releaseSweep.resolve();

        await vi.advanceTimersByTimeAsync(0);
        expect(h.fixture.handoffs).toHaveLength(2);

        h.advanceHeadAToSha2();
        await vi.advanceTimersByTimeAsync(100);

        expect(reportErrors).toEqual([]);
        expect(h.fixture.handoffs).toHaveLength(3);
        expect(recorder.summaries).toEqual([
          { evidence: 'complete', missedPullRequests: 2, twoPositiveEligible: false },
          { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: true },
        ]);
        expect(recorder.alerts).toEqual([{ missedPullRequests: 1 }]);
      } finally {
        stop();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
