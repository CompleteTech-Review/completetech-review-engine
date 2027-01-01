import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reviewRunProcessingKey } from '@ctr/db';
import { createSweepReporter, type RecoverySweepSummary } from '@ctr/observability';
import {
  createOpenPrSweep,
  type OpenHeadPage,
  type OpenPrSweepPorts,
  type SweepHead,
  type SweepInstallation,
  type SweepResult,
} from '../src/open-pr-sweep.js';
import {
  createSweepRecoveryEnqueue,
  type OpenPrHeadCandidate,
  type PullRequestIdentity,
  type ResolvedHeadSnapshot,
  type ResolvedPullRequest,
} from '../src/sweep-recovery-admission.js';

const installation: SweepInstallation = {
  tenantId: '00000000-0000-4000-8000-000000000101',
  installationId: '00000000-0000-4000-8000-000000000102',
};

const repoAlpha = 'repo-alpha';
const repoBeta = 'repo-beta';

const prAlpha12Id = '00000000-0000-4000-8000-000000000201';
const prAlpha19Id = '00000000-0000-4000-8000-000000000202';
const prBeta12Id = '00000000-0000-4000-8000-000000000203';

const sharedSha = '1'.repeat(40);
const advancedSha = '2'.repeat(40);

const snapshotsByPullAndSha = new Map<string, string>([
  [`${prAlpha12Id}:${sharedSha}`, '00000000-0000-4000-8000-000000000301'],
  [`${prAlpha19Id}:${sharedSha}`, '00000000-0000-4000-8000-000000000302'],
  [`${prAlpha19Id}:${advancedSha}`, '00000000-0000-4000-8000-000000000303'],
  [`${prBeta12Id}:${sharedSha}`, '00000000-0000-4000-8000-000000000304'],
]);

const pullRequestIdsByRepoAndNumber = new Map<string, string>([
  [`${repoAlpha}:12`, prAlpha12Id],
  [`${repoAlpha}:19`, prAlpha19Id],
  [`${repoBeta}:12`, prBeta12Id],
]);

interface AdmissionRecord {
  readonly key: string;
  readonly snapshot: ResolvedHeadSnapshot;
  readonly outcome: 'admitted' | 'reused' | 'failed';
}

interface StoredRun {
  readonly runId: string;
  readonly snapshot: ResolvedHeadSnapshot;
}

function makeSnapshot(pullRequestId: string, headSha: string): ResolvedHeadSnapshot {
  const commitSnapshotId = snapshotsByPullAndSha.get(`${pullRequestId}:${headSha}`);
  if (!commitSnapshotId) {
    throw new Error(`Missing fixture snapshot for ${pullRequestId}@${headSha}`);
  }
  return Object.freeze({
    tenantId: installation.tenantId,
    installationId: installation.installationId,
    pullRequestId,
    headSha,
    commitSnapshotId,
  });
}

function createLocalRecoveryStore(failKeyOnce: string) {
  const runs = new Map<string, StoredRun>();
  const pullLookupKeys: PullRequestIdentity[] = [];
  const snapshotLookupKeys: OpenPrHeadCandidate[] = [];
  const admissionRecords: AdmissionRecord[] = [];
  let failRemaining = 1;

  function seedPreAdmitted(snapshot: ResolvedHeadSnapshot): string {
    const key = reviewRunProcessingKey(snapshot);
    runs.set(key, { runId: 'run-pre-existing-1', snapshot });
    return key;
  }

  async function resolvePullRequest(
    identity: PullRequestIdentity,
  ): Promise<ResolvedPullRequest | undefined> {
    pullLookupKeys.push({ ...identity });
    const pullRequestId = pullRequestIdsByRepoAndNumber.get(
      `${identity.repositoryId}:${identity.pullNumber}`,
    );
    if (!pullRequestId) return undefined;
    return { ...identity, pullRequestId };
  }

  async function resolveSnapshot(
    candidate: OpenPrHeadCandidate,
  ): Promise<ResolvedHeadSnapshot | undefined> {
    snapshotLookupKeys.push({ ...candidate });
    const commitSnapshotId = snapshotsByPullAndSha.get(
      `${candidate.pullRequestId}:${candidate.headSha}`,
    );
    if (!commitSnapshotId) return undefined;
    return { ...candidate, commitSnapshotId };
  }

  async function admitOnce(
    processingKey: string,
    snapshot: ResolvedHeadSnapshot,
  ): Promise<{ status: 'admitted' | 'reused'; runId: string }> {
    const expectedKey = reviewRunProcessingKey(snapshot);
    if (processingKey !== expectedKey) {
      throw new Error('Processing key mismatch');
    }
    if (processingKey === failKeyOnce && failRemaining > 0) {
      failRemaining--;
      admissionRecords.push({ key: processingKey, snapshot, outcome: 'failed' });
      throw new Error('Simulated transient admission failure');
    }
    const existing = runs.get(processingKey);
    if (existing) {
      admissionRecords.push({ key: processingKey, snapshot, outcome: 'reused' });
      return { status: 'reused', runId: existing.runId };
    }
    const runId = `run-sweep-${runs.size + 1}`;
    runs.set(processingKey, { runId, snapshot });
    admissionRecords.push({ key: processingKey, snapshot, outcome: 'admitted' });
    return { status: 'admitted', runId };
  }

  return {
    runs,
    pullLookupKeys,
    snapshotLookupKeys,
    admissionRecords,
    seedPreAdmitted,
    ports: { resolvePullRequest, resolveSnapshot, admitOnce },
  };
}

function buildInventoryPorts(
  mode: 'paged' | 'legacy',
  state: { advancedAlpha19: boolean },
  openHeadPageCalls: Array<{ repositoryId: string; after: string | null }>,
  enqueue: OpenPrSweepPorts['enqueue'],
): OpenPrSweepPorts {
  const alpha19Head = (): string => (state.advancedAlpha19 ? advancedSha : sharedSha);

  if (mode === 'paged') {
    return {
      installationPage: async () => ({ installations: [installation], next: null }),
      repositoryPage: async (source) => ({
        installationId: source.installationId,
        repositories: [{ repositoryId: repoAlpha }, { repositoryId: repoBeta }],
        next: null,
      }),
      openHeadPage: async (_source, repositoryId, after): Promise<OpenHeadPage> => {
        openHeadPageCalls.push({ repositoryId, after });
        if (repositoryId === repoAlpha && after === null) {
          return {
            repositoryId,
            heads: [{ pullNumber: 12, headSha: sharedSha }],
            next: 'repo-alpha-p2',
          };
        }
        if (repositoryId === repoAlpha && after === 'repo-alpha-p2') {
          return {
            repositoryId,
            heads: [{ pullNumber: 19, headSha: alpha19Head() }],
            next: null,
          };
        }
        if (repositoryId === repoBeta && after === null) {
          return {
            repositoryId,
            heads: [{ pullNumber: 12, headSha: sharedSha }],
            next: null,
          };
        }
        throw new Error(`Unexpected page request for ${repositoryId} after ${String(after)}`);
      },
      enqueue,
    };
  }

  return {
    installations: async function* () {
      yield installation;
    },
    openHeads: async function* (): AsyncGenerator<SweepHead> {
      yield { repositoryId: repoAlpha, pullNumber: 12, headSha: sharedSha };
      yield { repositoryId: repoAlpha, pullNumber: 19, headSha: alpha19Head() };
      yield { repositoryId: repoBeta, pullNumber: 12, headSha: sharedSha };
    },
    enqueue,
  };
}

describe('open PR recovery distinguishes same-SHA pulls across repositories', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(['paged', 'legacy'] as const)(
    'tracks distinct run bindings, page splits, one advance, and failed-admission recovery in %s mode',
    async (mode) => {
      const alpha12Shared = makeSnapshot(prAlpha12Id, sharedSha);
      const alpha19Shared = makeSnapshot(prAlpha19Id, sharedSha);
      const alpha19Advanced = makeSnapshot(prAlpha19Id, advancedSha);
      const beta12Shared = makeSnapshot(prBeta12Id, sharedSha);

      const keyAlpha12Shared = reviewRunProcessingKey(alpha12Shared);
      const keyAlpha19Shared = reviewRunProcessingKey(alpha19Shared);
      const keyAlpha19Advanced = reviewRunProcessingKey(alpha19Advanced);
      const keyBeta12Shared = reviewRunProcessingKey(beta12Shared);

      expect(
        new Set([keyAlpha12Shared, keyAlpha19Shared, keyAlpha19Advanced, keyBeta12Shared]).size,
      ).toBe(4);

      const store = createLocalRecoveryStore(keyBeta12Shared);
      expect(store.seedPreAdmitted(alpha12Shared)).toBe(keyAlpha12Shared);

      const state = { advancedAlpha19: false };
      const openHeadPageCalls: Array<{ repositoryId: string; after: string | null }> = [];
      const enqueue = createSweepRecoveryEnqueue(store.ports);
      const sweep = createOpenPrSweep(buildInventoryPorts(mode, state, openHeadPageCalls, enqueue));

      const rawReports: SweepResult[] = [];
      const summaries: RecoverySweepSummary[] = [];
      const alerts: Array<{ missedPullRequests: number }> = [];
      const reportErrors: unknown[] = [];

      const reporter = createSweepReporter(
        {
          recordRecoverySweep: (summary) => {
            summaries.push(summary);
          },
        },
        (event) => {
          alerts.push(event);
        },
      );

      const stop = sweep.schedule(
        1_000,
        async (result) => {
          rawReports.push(result);
          await reporter(result);
        },
        (_result, error) => {
          reportErrors.push(error);
        },
      );

      try {
        // Tick 1: alpha#12 reused (pre-admitted), alpha#19 admitted, beta#12 fails admission once.
        const beforeTick1 = store.runs.size;
        await vi.advanceTimersByTimeAsync(1_000);
        const afterTick1 = store.runs.size;

        expect(rawReports[0]).toEqual({ admitted: 1, reused: 1, failed: 1 });
        expect(afterTick1 - beforeTick1).toBe(rawReports[0]?.admitted);
        expect([...store.runs.keys()]).toEqual([keyAlpha12Shared, keyAlpha19Shared]);
        expect(store.runs.has(keyBeta12Shared)).toBe(false);
        expect(summaries[0]).toEqual({
          evidence: 'incomplete',
          missedPullRequests: null,
          twoPositiveEligible: null,
        });

        if (mode === 'paged') {
          expect(openHeadPageCalls).toEqual([
            { repositoryId: repoAlpha, after: null },
            { repositoryId: repoAlpha, after: 'repo-alpha-p2' },
            { repositoryId: repoBeta, after: null },
          ]);
        } else {
          expect(openHeadPageCalls).toEqual([]);
        }

        // Tick 2: advance only alpha#19; beta#12 retries and recovers independently.
        state.advancedAlpha19 = true;
        const beforeTick2 = store.runs.size;
        await vi.advanceTimersByTimeAsync(1_000);
        const afterTick2 = store.runs.size;

        expect(rawReports[1]).toEqual({ admitted: 2, reused: 1, failed: 0 });
        expect(afterTick2 - beforeTick2).toBe(rawReports[1]?.admitted);
        expect([...store.runs.keys()]).toEqual([
          keyAlpha12Shared,
          keyAlpha19Shared,
          keyAlpha19Advanced,
          keyBeta12Shared,
        ]);
        expect(summaries[1]).toEqual({
          evidence: 'complete',
          missedPullRequests: 2,
          twoPositiveEligible: false,
        });

        // Tick 3: steady state, all three open heads reuse their durable runs.
        const beforeTick3 = store.runs.size;
        await vi.advanceTimersByTimeAsync(1_000);
        const afterTick3 = store.runs.size;

        expect(rawReports[2]).toEqual({ admitted: 0, reused: 3, failed: 0 });
        expect(afterTick3 - beforeTick3).toBe(rawReports[2]?.admitted);
        expect(store.runs.size).toBe(4);
        expect(summaries[2]).toEqual({
          evidence: 'complete',
          missedPullRequests: 0,
          twoPositiveEligible: false,
        });
      } finally {
        stop();
      }

      expect(reportErrors).toEqual([]);
      expect(alerts).toEqual([]);

      // Verify recorded pull-request lookup keys across all three ticks.
      expect(store.pullLookupKeys).toEqual([
        { ...installation, repositoryId: repoAlpha, pullNumber: 12, headSha: sharedSha },
        { ...installation, repositoryId: repoAlpha, pullNumber: 19, headSha: sharedSha },
        { ...installation, repositoryId: repoBeta, pullNumber: 12, headSha: sharedSha },
        { ...installation, repositoryId: repoAlpha, pullNumber: 12, headSha: sharedSha },
        { ...installation, repositoryId: repoAlpha, pullNumber: 19, headSha: advancedSha },
        { ...installation, repositoryId: repoBeta, pullNumber: 12, headSha: sharedSha },
        { ...installation, repositoryId: repoAlpha, pullNumber: 12, headSha: sharedSha },
        { ...installation, repositoryId: repoAlpha, pullNumber: 19, headSha: advancedSha },
        { ...installation, repositoryId: repoBeta, pullNumber: 12, headSha: sharedSha },
      ]);

      // Verify recorded snapshot lookup keys use distinct pullRequestId values.
      expect(store.snapshotLookupKeys).toEqual([
        { ...installation, pullRequestId: prAlpha12Id, headSha: sharedSha },
        { ...installation, pullRequestId: prAlpha19Id, headSha: sharedSha },
        { ...installation, pullRequestId: prBeta12Id, headSha: sharedSha },
        { ...installation, pullRequestId: prAlpha12Id, headSha: sharedSha },
        { ...installation, pullRequestId: prAlpha19Id, headSha: advancedSha },
        { ...installation, pullRequestId: prBeta12Id, headSha: sharedSha },
        { ...installation, pullRequestId: prAlpha12Id, headSha: sharedSha },
        { ...installation, pullRequestId: prAlpha19Id, headSha: advancedSha },
        { ...installation, pullRequestId: prBeta12Id, headSha: sharedSha },
      ]);

      // Verify actual admission keys and outcomes match durable state transitions.
      expect(store.admissionRecords.map(({ key, outcome }) => ({ key, outcome }))).toEqual([
        { key: keyAlpha12Shared, outcome: 'reused' },
        { key: keyAlpha19Shared, outcome: 'admitted' },
        { key: keyBeta12Shared, outcome: 'failed' },
        { key: keyAlpha12Shared, outcome: 'reused' },
        { key: keyAlpha19Advanced, outcome: 'admitted' },
        { key: keyBeta12Shared, outcome: 'admitted' },
        { key: keyAlpha12Shared, outcome: 'reused' },
        { key: keyAlpha19Advanced, outcome: 'reused' },
        { key: keyBeta12Shared, outcome: 'reused' },
      ]);

      // Verify the failed-admission pull recovered with its own distinct runId.
      const runIds = new Set([...store.runs.values()].map((entry) => entry.runId));
      expect(runIds.size).toBe(4);
      expect(store.runs.get(keyBeta12Shared)?.snapshot).toEqual(beta12Shared);
      expect(store.runs.get(keyAlpha12Shared)?.snapshot).toEqual(alpha12Shared);
      expect(store.runs.get(keyAlpha19Shared)?.snapshot).toEqual(alpha19Shared);
      expect(store.runs.get(keyAlpha19Advanced)?.snapshot).toEqual(alpha19Advanced);
    },
  );
});
