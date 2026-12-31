import { describe, expect, it, vi } from 'vitest';
import { reviewRunProcessingKey } from '@ctr/db';
import { createSweepReporter, type RecoverySweepSummary } from '@ctr/observability';
import {
  createOpenPrSweep,
  type OpenHeadPage,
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

const tenantA = '00000000-0000-4000-8000-0000000000a1';
const installationA = '00000000-0000-4000-8000-0000000000a2';
const installation: SweepInstallation = { tenantId: tenantA, installationId: installationA };

const prRepo1Number101 = '00000000-0000-4000-8000-000000000101';
const prRepo1Number102 = '00000000-0000-4000-8000-000000000102';
const prRepo1Number103 = '00000000-0000-4000-8000-000000000103';
const prRepo1Number104 = '00000000-0000-4000-8000-000000000104';
const prRepo2Number101 = '00000000-0000-4000-8000-000000000201';
const prRepo2Number105 = '00000000-0000-4000-8000-000000000205';

const sha1 = '1'.repeat(40);
const sha2 = '2'.repeat(40);
const sha3 = '3'.repeat(40);
const sha4 = '4'.repeat(40);
const sha5 = '5'.repeat(40);
const sha6 = '6'.repeat(40);
const sha7 = '7'.repeat(40);

const snapRepo1Pr101Sha1 = '00000000-0000-4000-8000-000000001101';
const snapRepo1Pr102Sha2 = '00000000-0000-4000-8000-000000001102';
const snapRepo1Pr103Sha3 = '00000000-0000-4000-8000-000000001103';
const snapRepo1Pr102Sha4 = '00000000-0000-4000-8000-000000001104';
const snapRepo1Pr104Sha5 = '00000000-0000-4000-8000-000000001105';
const snapRepo2Pr101Sha1 = '00000000-0000-4000-8000-000000002101';
const snapRepo2Pr105Sha6 = '00000000-0000-4000-8000-000000002106';
const snapRepo1Pr103Sha7 = '00000000-0000-4000-8000-000000001107';

interface HeadEntry {
  readonly repositoryId: string;
  readonly pullNumber: number;
  readonly headSha: string;
  readonly pullRequestId: string;
  readonly commitSnapshotId: string;
}

const catalog: readonly HeadEntry[] = [
  {
    repositoryId: 'repo-1',
    pullNumber: 101,
    headSha: sha1,
    pullRequestId: prRepo1Number101,
    commitSnapshotId: snapRepo1Pr101Sha1,
  },
  {
    repositoryId: 'repo-1',
    pullNumber: 102,
    headSha: sha2,
    pullRequestId: prRepo1Number102,
    commitSnapshotId: snapRepo1Pr102Sha2,
  },
  {
    repositoryId: 'repo-1',
    pullNumber: 103,
    headSha: sha3,
    pullRequestId: prRepo1Number103,
    commitSnapshotId: snapRepo1Pr103Sha3,
  },
  {
    repositoryId: 'repo-1',
    pullNumber: 102,
    headSha: sha4,
    pullRequestId: prRepo1Number102,
    commitSnapshotId: snapRepo1Pr102Sha4,
  },
  {
    repositoryId: 'repo-1',
    pullNumber: 104,
    headSha: sha5,
    pullRequestId: prRepo1Number104,
    commitSnapshotId: snapRepo1Pr104Sha5,
  },
  {
    repositoryId: 'repo-2',
    pullNumber: 101,
    headSha: sha1,
    pullRequestId: prRepo2Number101,
    commitSnapshotId: snapRepo2Pr101Sha1,
  },
  {
    repositoryId: 'repo-2',
    pullNumber: 105,
    headSha: sha6,
    pullRequestId: prRepo2Number105,
    commitSnapshotId: snapRepo2Pr105Sha6,
  },
  {
    repositoryId: 'repo-1',
    pullNumber: 103,
    headSha: sha7,
    pullRequestId: prRepo1Number103,
    commitSnapshotId: snapRepo1Pr103Sha7,
  },
];

function identityKey(identity: PullRequestIdentity): string {
  return `${identity.tenantId}|${identity.installationId}|${identity.repositoryId}|${identity.pullNumber}|${identity.headSha}`;
}

function snapshotKey(head: OpenPrHeadCandidate): string {
  return `${head.tenantId}|${head.installationId}|${head.pullRequestId}|${head.headSha}`;
}

function snapshotFor(entry: HeadEntry): ResolvedHeadSnapshot {
  return {
    tenantId: installation.tenantId,
    installationId: installation.installationId,
    pullRequestId: entry.pullRequestId,
    headSha: entry.headSha,
    commitSnapshotId: entry.commitSnapshotId,
  };
}

function buildLookupPorts() {
  const pullRequests = new Map<string, ResolvedPullRequest>();
  const snapshots = new Map<string, ResolvedHeadSnapshot>();
  for (const entry of catalog) {
    const id: PullRequestIdentity = {
      tenantId: installation.tenantId,
      installationId: installation.installationId,
      repositoryId: entry.repositoryId,
      pullNumber: entry.pullNumber,
      headSha: entry.headSha,
    };
    pullRequests.set(identityKey(id), { ...id, pullRequestId: entry.pullRequestId });
    const snapshot = snapshotFor(entry);
    snapshots.set(snapshotKey(snapshot), snapshot);
  }
  return {
    resolvePullRequest: async (identity: PullRequestIdentity) =>
      pullRequests.get(identityKey(identity)),
    resolveSnapshot: async (head: OpenPrHeadCandidate) => snapshots.get(snapshotKey(head)),
  };
}

function createAtomicAdmissionMap() {
  const runs = new Map<string, { runId: string; snapshot: ResolvedHeadSnapshot }>();
  const admissions: Array<{ key: string; runId: string; source: 'webhook' | 'sweep' }> = [];
  const reuseCounts = new Map<string, number>();

  async function admit(
    source: 'webhook' | 'sweep',
    processingKey: string,
    snapshot: ResolvedHeadSnapshot,
  ): Promise<{ readonly status: 'admitted' | 'reused'; readonly runId: string }> {
    const expectedKey = reviewRunProcessingKey(snapshot);
    if (expectedKey !== processingKey) {
      throw new Error('Processing key does not match snapshot identity');
    }
    const existing = runs.get(processingKey);
    if (existing) {
      reuseCounts.set(processingKey, (reuseCounts.get(processingKey) ?? 0) + 1);
      return { status: 'reused', runId: existing.runId };
    }
    const runId = `run-${runs.size + 1}`;
    runs.set(processingKey, { runId, snapshot: Object.freeze({ ...snapshot }) });
    admissions.push({ key: processingKey, runId, source });
    return { status: 'admitted', runId };
  }

  return {
    runs,
    admissions,
    reuseCounts,
    admitFromSweep: (key: string, snapshot: ResolvedHeadSnapshot) => admit('sweep', key, snapshot),
    admitFromWebhook: (snapshot: ResolvedHeadSnapshot) =>
      admit('webhook', reviewRunProcessingKey(snapshot), snapshot),
  };
}

function createRecorder() {
  const summaries: RecoverySweepSummary[] = [];
  const measuredMissTotals: number[] = [];
  return {
    summaries,
    measuredMissTotals,
    recordRecoverySweep(summary: RecoverySweepSummary) {
      summaries.push(summary);
      if (summary.evidence === 'complete') {
        measuredMissTotals.push(summary.missedPullRequests);
      }
    },
  };
}

type RepoPages = Record<string, ReadonlyArray<OpenHeadPage | Error>>;

function createPagedReader(pagesByRepo: () => RepoPages) {
  return {
    installationPage: async () => ({ installations: [installation], next: null }),
    repositoryPage: async (inst: SweepInstallation) => ({
      installationId: inst.installationId,
      repositories: [{ repositoryId: 'repo-1' }, { repositoryId: 'repo-2' }],
      next: null,
    }),
    openHeadPage: async (
      _inst: SweepInstallation,
      repositoryId: string,
      after: string | null,
    ): Promise<OpenHeadPage> => {
      const pages = pagesByRepo()[repositoryId] ?? [];
      const index = after === null ? 0 : Number(after.split('-').pop());
      const page = pages[index];
      if (!page) {
        throw new Error(`Missing synthetic page ${repositoryId}:${String(after)}`);
      }
      if (page instanceof Error) {
        throw page;
      }
      return page;
    },
  };
}

describe('overlapping open-head pages through recovery and reporting', () => {
  it('admits each new processing key once, reuses repeated and webhook keys, and isolates repositories', async () => {
    const admissionMap = createAtomicAdmissionMap();
    const webhookSnap = snapshotFor(catalog[0]!);
    const repo2SameNumberSnap = snapshotFor(catalog[5]!);
    const webhookKey = reviewRunProcessingKey(webhookSnap);
    const repeatedPageKey = reviewRunProcessingKey(snapshotFor(catalog[1]!));
    const repo1Pr103Key = reviewRunProcessingKey(snapshotFor(catalog[2]!));
    const repo2Pr101Key = reviewRunProcessingKey(repo2SameNumberSnap);

    expect(await admissionMap.admitFromWebhook(webhookSnap)).toEqual({
      status: 'admitted',
      runId: 'run-1',
    });

    const pages: RepoPages = {
      'repo-1': [
        {
          repositoryId: 'repo-1',
          heads: [
            { pullNumber: 101, headSha: sha1 },
            { pullNumber: 102, headSha: sha2 },
          ],
          next: 'repo-1-page-1',
        },
        {
          repositoryId: 'repo-1',
          heads: [
            { pullNumber: 102, headSha: sha2 },
            { pullNumber: 103, headSha: sha3 },
          ],
          next: null,
        },
      ],
      'repo-2': [
        {
          repositoryId: 'repo-2',
          heads: [{ pullNumber: 101, headSha: sha1 }],
          next: null,
        },
      ],
    };

    const recorder = createRecorder();
    const alert = vi.fn(async () => undefined);
    const report = createSweepReporter(recorder, alert);
    const sweep = createOpenPrSweep({
      ...createPagedReader(() => pages),
      enqueue: createSweepRecoveryEnqueue({
        ...buildLookupPorts(),
        admitOnce: admissionMap.admitFromSweep,
      }),
    });

    const result = await sweep.run();
    await report(result);

    expect(result).toEqual({ admitted: 3, reused: 2, failed: 0 });
    expect(webhookKey).not.toBe(repo2Pr101Key);
    expect(admissionMap.runs.size).toBe(4);
    expect(new Set(admissionMap.admissions.map((entry) => entry.key)).size).toBe(4);
    expect(admissionMap.admissions).toEqual([
      { key: webhookKey, runId: 'run-1', source: 'webhook' },
      { key: repeatedPageKey, runId: 'run-2', source: 'sweep' },
      { key: repo1Pr103Key, runId: 'run-3', source: 'sweep' },
      { key: repo2Pr101Key, runId: 'run-4', source: 'sweep' },
    ]);
    expect(admissionMap.reuseCounts.get(webhookKey)).toBe(1);
    expect(admissionMap.reuseCounts.get(repeatedPageKey)).toBe(1);
    expect(admissionMap.reuseCounts.get(repo1Pr103Key)).toBeUndefined();
    expect(admissionMap.reuseCounts.get(repo2Pr101Key)).toBeUndefined();
    expect(recorder.measuredMissTotals).toEqual([3]);
    expect(recorder.summaries).toEqual([
      { evidence: 'complete', missedPullRequests: 3, twoPositiveEligible: false },
    ]);
    expect(alert).not.toHaveBeenCalled();
  });

  it('resets the alert sequence on an interrupted listing and reuses committed partial admissions', async () => {
    vi.useFakeTimers();
    try {
      const admissionMap = createAtomicAdmissionMap();
      const webhookSnap = snapshotFor(catalog[0]!);
      const partialSnap = snapshotFor(catalog[4]!);
      const partialKey = reviewRunProcessingKey(partialSnap);

      await admissionMap.admitFromWebhook(webhookSnap);

      const ticks: RepoPages[] = [
        // Tick 1: reused-only pass across overlapping pages.
        {
          'repo-1': [
            {
              repositoryId: 'repo-1',
              heads: [{ pullNumber: 101, headSha: sha1 }],
              next: 'repo-1-page-1',
            },
            {
              repositoryId: 'repo-1',
              heads: [{ pullNumber: 101, headSha: sha1 }],
              next: null,
            },
          ],
          'repo-2': [{ repositoryId: 'repo-2', heads: [], next: null }],
        },
        // Tick 2: first positive pass with repeated page head and same PR number in repo-2.
        {
          'repo-1': [
            {
              repositoryId: 'repo-1',
              heads: [
                { pullNumber: 101, headSha: sha1 },
                { pullNumber: 102, headSha: sha2 },
              ],
              next: 'repo-1-page-1',
            },
            {
              repositoryId: 'repo-1',
              heads: [
                { pullNumber: 102, headSha: sha2 },
                { pullNumber: 103, headSha: sha3 },
              ],
              next: null,
            },
          ],
          'repo-2': [
            {
              repositoryId: 'repo-2',
              heads: [{ pullNumber: 101, headSha: sha1 }],
              next: null,
            },
          ],
        },
        // Tick 3: second consecutive positive pass (PR #102 advances to sha4, repeated across pages).
        {
          'repo-1': [
            {
              repositoryId: 'repo-1',
              heads: [
                { pullNumber: 101, headSha: sha1 },
                { pullNumber: 102, headSha: sha4 },
              ],
              next: 'repo-1-page-1',
            },
            {
              repositoryId: 'repo-1',
              heads: [
                { pullNumber: 102, headSha: sha4 },
                { pullNumber: 103, headSha: sha3 },
              ],
              next: null,
            },
          ],
          'repo-2': [
            {
              repositoryId: 'repo-2',
              heads: [{ pullNumber: 101, headSha: sha1 }],
              next: null,
            },
          ],
        },
        // Tick 4: interrupted listing after committing partial admission for PR #104 (sha5).
        {
          'repo-1': [
            {
              repositoryId: 'repo-1',
              heads: [
                { pullNumber: 101, headSha: sha1 },
                { pullNumber: 104, headSha: sha5 },
              ],
              next: 'repo-1-page-1',
            },
            new Error('open-head page interrupted'),
          ],
          'repo-2': [
            {
              repositoryId: 'repo-2',
              heads: [{ pullNumber: 101, headSha: sha1 }],
              next: null,
            },
          ],
        },
        // Tick 5: recovery pass reuses committed PR #104 (sha5) and admits PR #105 (sha6).
        {
          'repo-1': [
            {
              repositoryId: 'repo-1',
              heads: [
                { pullNumber: 101, headSha: sha1 },
                { pullNumber: 104, headSha: sha5 },
              ],
              next: 'repo-1-page-1',
            },
            {
              repositoryId: 'repo-1',
              heads: [
                { pullNumber: 104, headSha: sha5 },
                { pullNumber: 102, headSha: sha4 },
                { pullNumber: 103, headSha: sha3 },
              ],
              next: null,
            },
          ],
          'repo-2': [
            {
              repositoryId: 'repo-2',
              heads: [
                { pullNumber: 101, headSha: sha1 },
                { pullNumber: 105, headSha: sha6 },
              ],
              next: null,
            },
          ],
        },
        // Tick 6: second consecutive positive pass after the incomplete-evidence reset.
        {
          'repo-1': [
            {
              repositoryId: 'repo-1',
              heads: [
                { pullNumber: 101, headSha: sha1 },
                { pullNumber: 103, headSha: sha7 },
              ],
              next: 'repo-1-page-1',
            },
            {
              repositoryId: 'repo-1',
              heads: [
                { pullNumber: 103, headSha: sha7 },
                { pullNumber: 104, headSha: sha5 },
                { pullNumber: 102, headSha: sha4 },
              ],
              next: null,
            },
          ],
          'repo-2': [
            {
              repositoryId: 'repo-2',
              heads: [
                { pullNumber: 101, headSha: sha1 },
                { pullNumber: 105, headSha: sha6 },
              ],
              next: null,
            },
          ],
        },
      ];

      let currentTick: RepoPages = {};
      const recorder = createRecorder();
      const alert = vi.fn(async () => undefined);
      const baseReport = createSweepReporter(recorder, alert);
      const reports: SweepResult[] = [];
      const onReportError = vi.fn();

      const sweep = createOpenPrSweep({
        ...createPagedReader(() => currentTick),
        enqueue: createSweepRecoveryEnqueue({
          ...buildLookupPorts(),
          admitOnce: admissionMap.admitFromSweep,
        }),
      });

      const stop = sweep.schedule(
        100,
        async (result) => {
          reports.push(result);
          await baseReport(result);
        },
        onReportError,
      );

      for (const tick of ticks) {
        currentTick = tick;
        await vi.advanceTimersByTimeAsync(100);
      }
      stop();

      expect(onReportError).not.toHaveBeenCalled();
      expect(reports).toEqual([
        { admitted: 0, reused: 2, failed: 0 },
        { admitted: 3, reused: 2, failed: 0 },
        { admitted: 1, reused: 4, failed: 0 },
        { admitted: 1, reused: 2, failed: 1 },
        { admitted: 1, reused: 6, failed: 0 },
        { admitted: 1, reused: 6, failed: 0 },
      ]);
      expect(recorder.measuredMissTotals).toEqual([0, 3, 1, 1, 1]);
      expect(recorder.summaries).toEqual([
        { evidence: 'complete', missedPullRequests: 0, twoPositiveEligible: false },
        { evidence: 'complete', missedPullRequests: 3, twoPositiveEligible: false },
        { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: true },
        { evidence: 'incomplete', missedPullRequests: null, twoPositiveEligible: null },
        { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: false },
        { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: true },
      ]);
      expect(alert).toHaveBeenCalledTimes(2);
      expect(alert).toHaveBeenNthCalledWith(1, { missedPullRequests: 1 });
      expect(alert).toHaveBeenNthCalledWith(2, { missedPullRequests: 1 });

      // Total committed keys: 1 webhook + 7 distinct sweep admissions.
      expect(admissionMap.runs.size).toBe(8);
      expect(new Set(admissionMap.admissions.map((entry) => entry.key)).size).toBe(8);
      expect(admissionMap.admissions.filter((entry) => entry.source === 'webhook')).toHaveLength(1);
      expect(admissionMap.admissions.filter((entry) => entry.source === 'sweep')).toHaveLength(7);

      // Partial admission from tick 4 was committed once and reused across ticks 5 and 6.
      expect(admissionMap.runs.has(partialKey)).toBe(true);
      expect(admissionMap.admissions.filter((entry) => entry.key === partialKey)).toHaveLength(1);
      expect(admissionMap.reuseCounts.get(partialKey)).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
