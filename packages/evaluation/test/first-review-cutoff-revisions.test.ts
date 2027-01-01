import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from '../src/baseline-cost-evidence.js';
import { firstReviewPrDistribution } from '../src/first-review-pr-distribution.js';
import {
  firstReviewPresetEvidence,
  type SyntheticReviewAdmission,
  type VerifiedReviewPublication,
} from '../src/first-review-preset-evidence.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import {
  reviewLatencyByPullRequest,
  type PullRequestEarliestVerifiedReview,
} from '../src/review-latency-by-pull-request.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

const hash = (value: string) => evaluationDocumentDigest(value);
const makeConfig = (agentVersion: string) => ({
  mode: 'recorded-reference-v1' as const,
  agent: 'reviewer',
  agentVersion,
  preset: 'default',
  presetVersion: '1',
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
});

const makeResult = (caseId: string, head: string): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(`case:${caseId}`),
  headDigest: hash(head),
  resultDigest: hash(`result:${caseId}`),
  status: 'completed',
  truePositives: 0,
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: 0,
  blockingFalsePositives: 0,
  expectedFindings: 0,
  actualFindings: 0,
  clean: true,
  falseBlock: false,
  inlineComments: 0,
  elapsedMs: 99999,
  inputTokens: 0,
  outputTokens: 0,
});

function makeReceipt(
  id: number,
  agentVersion: string,
  rows: EvaluationCaseResult[],
): EvaluationReceipt {
  const configuration = makeConfig(agentVersion);
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(rows) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
    configurationDigest: evaluationDocumentDigest(configuration),
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results: rows,
    evidenceDigest: evaluationDocumentDigest({
      outcome,
      results: [...rows].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
    replayed: false,
  };
}

const toEntry = (receipt: EvaluationReceipt): GroupedReceiptInput => ({
  receipt,
  configuration: receipt.configuration as ReturnType<typeof makeConfig>,
});

const makeAdmission = (
  receipt: EvaluationReceipt,
  row: EvaluationCaseResult,
  admittedAtMs: number,
  failedAtMs: number | null = null,
): SyntheticReviewAdmission => ({
  runId: receipt.runId,
  caseId: row.caseId,
  corpusDigest: receipt.corpusDigest,
  configurationDigest: receipt.configurationDigest,
  headDigest: row.headDigest,
  admittedAtMs,
  failedAtMs,
});

const makePublication = (
  admission: SyntheticReviewAdmission,
  receiptId: string,
  publishedAtMs: number,
): VerifiedReviewPublication => ({
  runId: admission.runId,
  caseId: admission.caseId,
  corpusDigest: admission.corpusDigest,
  configurationDigest: admission.configurationDigest,
  headDigest: admission.headDigest,
  receiptId,
  publishedAtMs,
  verified: true,
});

const makeMapping = (
  receipt: EvaluationReceipt,
  row: EvaluationCaseResult,
  pullRequestNumber: number,
): EvaluationCasePullRequestMapping => ({
  evaluationRunId: receipt.runId,
  caseId: row.caseId,
  repository: 'org/repo',
  pullRequestNumber,
  preset: receipt.configuration.preset,
});

const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const compareCandidate = (
  a: PullRequestEarliestVerifiedReview,
  b: PullRequestEarliestVerifiedReview,
) =>
  a.publishedAtMs - b.publishedAtMs ||
  a.admittedAtMs - b.admittedAtMs ||
  compareStrings(a.runId, b.runId) ||
  compareStrings(a.caseId, b.caseId) ||
  compareStrings(a.headDigest, b.headDigest) ||
  compareStrings(a.receiptId, b.receiptId);

const independentNearestRank = (sorted: readonly number[], percentile: number): number => {
  const rank = Math.ceil((percentile / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))]!;
};

function computeExpectedGroup(
  cases: readonly {
    receipt: EvaluationReceipt;
    row: EvaluationCaseResult;
    admission: SyntheticReviewAdmission;
    pullRequestNumber: number;
  }[],
  publications: readonly VerifiedReviewPublication[],
  asOfMs: number,
  deadlineMs: number,
) {
  const eligible = publications.filter((p) => p.publishedAtMs <= asOfMs);
  const byCase = new Map<string, VerifiedReviewPublication[]>();
  const seenReceipts = new Set<string>();
  for (const pub of eligible) {
    const receiptKey = JSON.stringify([
      pub.runId,
      pub.caseId,
      pub.headDigest,
      pub.receiptId,
      pub.publishedAtMs,
    ]);
    if (seenReceipts.has(receiptKey)) continue;
    seenReceipts.add(receiptKey);
    const caseKey = JSON.stringify([pub.runId, pub.caseId]);
    const list = byCase.get(caseKey) ?? [];
    list.push(pub);
    byCase.set(caseKey, list);
  }

  let pending = 0;
  let failed = 0;
  let late = 0;
  const caseDurationsMs: number[] = [];
  const prMap = new Map<
    number,
    {
      caseCount: number;
      observedCases: number;
      pending: number;
      failed: number;
      late: number;
      earliest: PullRequestEarliestVerifiedReview | null;
    }
  >();

  for (const item of cases) {
    const pr = prMap.get(item.pullRequestNumber) ?? {
      caseCount: 0,
      observedCases: 0,
      pending: 0,
      failed: 0,
      late: 0,
      earliest: null,
    };
    pr.caseCount++;
    const caseKey = JSON.stringify([item.receipt.runId, item.row.caseId]);
    const matching = (byCase.get(caseKey) ?? []).filter(
      (p) =>
        p.corpusDigest === item.admission.corpusDigest &&
        p.configurationDigest === item.admission.configurationDigest &&
        p.headDigest === item.admission.headDigest,
    );
    if (matching.length > 0) {
      matching.sort(
        (a, b) => a.publishedAtMs - b.publishedAtMs || compareStrings(a.receiptId, b.receiptId),
      );
      const first = matching[0]!;
      const durationMs = first.publishedAtMs - item.admission.admittedAtMs;
      const isLate = durationMs > deadlineMs;
      caseDurationsMs.push(durationMs);
      if (isLate) late++;
      pr.observedCases++;
      if (isLate) pr.late++;
      const candidate: PullRequestEarliestVerifiedReview = {
        runId: item.admission.runId,
        caseId: item.admission.caseId,
        headDigest: item.admission.headDigest,
        receiptId: first.receiptId,
        admittedAtMs: item.admission.admittedAtMs,
        publishedAtMs: first.publishedAtMs,
        durationMs,
        late: isLate,
      };
      if (!pr.earliest || compareCandidate(candidate, pr.earliest) < 0) {
        pr.earliest = candidate;
      }
    } else {
      const isFailed = item.admission.failedAtMs !== null && item.admission.failedAtMs <= asOfMs;
      const isLate = asOfMs - item.admission.admittedAtMs > deadlineMs;
      if (isFailed) {
        failed++;
        pr.failed++;
      } else {
        pending++;
        pr.pending++;
      }
      if (isLate) {
        late++;
        pr.late++;
      }
    }
    prMap.set(item.pullRequestNumber, pr);
  }

  caseDurationsMs.sort((a, b) => a - b);
  const prEntries = [...prMap.entries()].sort(([a], [b]) => a - b);
  const prDurationsMs = prEntries
    .map(([, summary]) => summary.earliest?.durationMs)
    .filter((value): value is number => value !== undefined)
    .sort((a, b) => a - b);

  return {
    firstReview: {
      sampleCount: cases.length,
      pending,
      failed,
      late,
      durationsMs: caseDurationsMs,
    },
    pullRequests: prEntries.map(([pullRequestNumber, summary]) => ({
      pullRequestNumber,
      ...summary,
    })),
    distribution: {
      totalPullRequests: prEntries.length,
      measuredPullRequests: prDurationsMs.length,
      unobservedPullRequests: prEntries.length - prDurationsMs.length,
      pendingPullRequests: prEntries.filter(([, s]) => s.pending > 0).length,
      failedPullRequests: prEntries.filter(([, s]) => s.failed > 0).length,
      latePullRequests: prEntries.filter(([, s]) => s.late > 0).length,
      durationsMs: prDurationsMs,
      percentilesMs:
        prDurationsMs.length === 0
          ? null
          : {
              p50Ms: independentNearestRank(prDurationsMs, 50),
              p95Ms: independentNearestRank(prDurationsMs, 95),
              p99Ms: independentNearestRank(prDurationsMs, 99),
              minMs: prDurationsMs[0]!,
              maxMs: prDurationsMs[prDurationsMs.length - 1]!,
            },
    },
  };
}

describe('first-review cutoff revisions', () => {
  it('revises measured case, PR, and distribution metrics as late evidence arrives while keeping prior reports unchanged', () => {
    const deadlineMs = 100;

    // Group v1: two cases share PR #10, one case maps to PR #11.
    const v1Pr10aRow = makeResult('v1-pr10-a', 'head-v1-10a');
    const v1Pr10bRow = makeResult('v1-pr10-b', 'head-v1-10b');
    const v1Pr11aRow = makeResult('v1-pr11-a', 'head-v1-11a');
    const v1Pr10aReceipt = makeReceipt(1, '1', [v1Pr10aRow]);
    const v1Pr10bReceipt = makeReceipt(2, '1', [v1Pr10bRow]);
    const v1Pr11aReceipt = makeReceipt(3, '1', [v1Pr11aRow]);

    // Group v2: separate agentVersion sharing org/repo#10 with v1, plus PR #20; never receives a verified publication.
    const v2Pr10aRow = makeResult('v2-pr10-a', 'head-v2-10a');
    const v2Pr20aRow = makeResult('v2-pr20-a', 'head-v2-20a');
    const v2Pr10aReceipt = makeReceipt(4, '2', [v2Pr10aRow]);
    const v2Pr20aReceipt = makeReceipt(5, '2', [v2Pr20aRow]);

    const v1Cases = [
      {
        receipt: v1Pr10aReceipt,
        row: v1Pr10aRow,
        admission: makeAdmission(v1Pr10aReceipt, v1Pr10aRow, 100, null),
        pullRequestNumber: 10,
      },
      {
        receipt: v1Pr10bReceipt,
        row: v1Pr10bRow,
        admission: makeAdmission(v1Pr10bReceipt, v1Pr10bRow, 110, 160),
        pullRequestNumber: 10,
      },
      {
        receipt: v1Pr11aReceipt,
        row: v1Pr11aRow,
        admission: makeAdmission(v1Pr11aReceipt, v1Pr11aRow, 120, null),
        pullRequestNumber: 11,
      },
    ];
    const v2Cases = [
      {
        receipt: v2Pr10aReceipt,
        row: v2Pr10aRow,
        admission: makeAdmission(v2Pr10aReceipt, v2Pr10aRow, 100, 140),
        pullRequestNumber: 10,
      },
      {
        receipt: v2Pr20aReceipt,
        row: v2Pr20aRow,
        admission: makeAdmission(v2Pr20aReceipt, v2Pr20aRow, 130, null),
        pullRequestNumber: 20,
      },
    ];

    const allCases = [...v1Cases, ...v2Cases];
    const receipts = allCases.map((item) => toEntry(item.receipt));
    const admissions = allCases.map((item) => item.admission);
    const mappings = allCases.map((item) =>
      makeMapping(item.receipt, item.row, item.pullRequestNumber),
    );

    const pubV1Pr10aLater = makePublication(v1Cases[0]!.admission, 'v1-pr10-a-later', 230);
    const pubV1Pr10aEarlier = makePublication(v1Cases[0]!.admission, 'v1-pr10-a-earlier', 190);
    const pubV1Pr10bDeadline = makePublication(v1Cases[1]!.admission, 'v1-pr10-b-deadline', 210);
    const pubV1Pr11aOnRecord = makePublication(v1Cases[2]!.admission, 'v1-pr11-a-pub', 270);
    const pubV1Pr11aFuture = makePublication(v1Cases[2]!.admission, 'v1-pr11-a-future', 300);

    // Arrival order deliberately differs from publishedAtMs order:
    // pubV1Pr10aEarlier (publishedAtMs: 190) arrives after pubV1Pr10aLater (230) and pubV1Pr10bDeadline (210).
    const snapshots: Array<{
      name: string;
      asOfMs: number;
      publications: VerifiedReviewPublication[];
    }> = [
      {
        name: 'initial pending and failed gaps',
        asOfMs: 180,
        publications: [],
      },
      {
        name: 'late receipt, idempotent retry, and exact-deadline publication superseding failure',
        asOfMs: 250,
        publications: [pubV1Pr10aLater, { ...pubV1Pr10aLater }, pubV1Pr10bDeadline],
      },
      {
        name: 'delayed observation of an earlier publication and a beyond-cutoff receipt',
        asOfMs: 280,
        publications: [
          pubV1Pr10aLater,
          { ...pubV1Pr10aLater },
          pubV1Pr10bDeadline,
          pubV1Pr10aEarlier,
          pubV1Pr11aOnRecord,
          pubV1Pr11aFuture,
        ],
      },
      {
        name: 'cutoff advanced past the future-dated duplicate receipt',
        asOfMs: 320,
        publications: [
          pubV1Pr10aLater,
          { ...pubV1Pr10aLater },
          pubV1Pr10bDeadline,
          pubV1Pr10aEarlier,
          pubV1Pr11aOnRecord,
          pubV1Pr11aFuture,
        ],
      },
    ];

    const capturedBase: Array<{
      report: ReturnType<typeof firstReviewPresetEvidence>;
      clone: ReturnType<typeof firstReviewPresetEvidence>;
    }> = [];
    const capturedLatency: Array<{
      report: ReturnType<typeof reviewLatencyByPullRequest>;
      clone: ReturnType<typeof reviewLatencyByPullRequest>;
    }> = [];
    const capturedDist: Array<{
      report: ReturnType<typeof firstReviewPrDistribution>;
      clone: ReturnType<typeof firstReviewPrDistribution>;
    }> = [];

    for (const snapshot of snapshots) {
      const baseInput = {
        receipts,
        admissions,
        publications: snapshot.publications,
        asOfMs: snapshot.asOfMs,
        deadlineMs,
      };
      const prInput = { ...baseInput, mappings };

      const baseReport = firstReviewPresetEvidence(baseInput);
      const latencyReport = reviewLatencyByPullRequest(prInput);
      const distReport = firstReviewPrDistribution(prInput);

      capturedBase.push({ report: baseReport, clone: structuredClone(baseReport) });
      capturedLatency.push({ report: latencyReport, clone: structuredClone(latencyReport) });
      capturedDist.push({ report: distReport, clone: structuredClone(distReport) });

      expect(baseReport.groups, snapshot.name).toHaveLength(2);
      expect(latencyReport.groups, snapshot.name).toHaveLength(2);
      expect(distReport.groups, snapshot.name).toHaveLength(2);

      for (const [agentVersion, groupCases] of [
        ['1', v1Cases],
        ['2', v2Cases],
      ] as const) {
        const expected = computeExpectedGroup(
          groupCases,
          snapshot.publications,
          snapshot.asOfMs,
          deadlineMs,
        );
        const baseGroup = baseReport.groups.find(
          (g) => g.configuration.agentVersion === agentVersion,
        )!;
        const latencyGroup = latencyReport.groups.find(
          (g) => g.configuration.agentVersion === agentVersion,
        )!;
        const distGroup = distReport.groups.find(
          (g) => g.configuration.agentVersion === agentVersion,
        )!;

        expect(baseGroup.firstReview, `${snapshot.name} v${agentVersion} base`).toEqual(
          expected.firstReview,
        );
        expect(latencyGroup.firstReview, `${snapshot.name} v${agentVersion} latency`).toEqual(
          expected.firstReview,
        );
        expect(distGroup.pullRequestDistribution, `${snapshot.name} v${agentVersion} dist`).toEqual(
          {
            rankConvention: 'nearest-rank',
            ...expected.distribution,
            missingAdmissionPullRequests: 0,
            unresolvedMappingCount: 0,
          },
        );

        expect(latencyGroup.pullRequestLatency).toHaveLength(expected.pullRequests.length);
        for (const expectedPr of expected.pullRequests) {
          const actualPr = latencyGroup.pullRequestLatency.find(
            (pr) => pr.pullRequestNumber === expectedPr.pullRequestNumber,
          )!;
          expect(
            actualPr,
            `${snapshot.name} v${agentVersion} PR#${expectedPr.pullRequestNumber}`,
          ).toEqual({
            repository: 'org/repo',
            pullRequestNumber: expectedPr.pullRequestNumber,
            caseCount: expectedPr.caseCount,
            observedCases: expectedPr.observedCases,
            pending: expectedPr.pending,
            failed: expectedPr.failed,
            late: expectedPr.late,
            missingAdmissionCount: 0,
            earliestVerifiedReview: expectedPr.earliest,
          });
        }
      }
    }

    // Spot-check key revisions across snapshots for shared PR #10 and version isolation.
    const v1Pr10At = (index: number) =>
      capturedLatency[index]!.report.groups.find(
        (g) => g.configuration.agentVersion === '1',
      )!.pullRequestLatency.find((pr) => pr.pullRequestNumber === 10)!;
    const v1DistAt = (index: number) =>
      capturedDist[index]!.report.groups.find((g) => g.configuration.agentVersion === '1')!
        .pullRequestDistribution;
    const v2DistAt = (index: number) =>
      capturedDist[index]!.report.groups.find((g) => g.configuration.agentVersion === '2')!
        .pullRequestDistribution;

    // Snapshot 1: no measured PRs in either version group.
    expect(v1Pr10At(0).earliestVerifiedReview).toBeNull();
    expect(v1Pr10At(0).pending).toBe(1);
    expect(v1Pr10At(0).failed).toBe(1);
    expect(v1DistAt(0).percentilesMs).toBeNull();
    expect(v2DistAt(0).percentilesMs).toBeNull();

    // Snapshot 2: exact-deadline v1-pr10-b (210 - 110 = 100) beats late v1-pr10-a (230 - 100 = 130).
    expect(v1Pr10At(1).earliestVerifiedReview).toMatchObject({
      caseId: 'v1-pr10-b',
      receiptId: 'v1-pr10-b-deadline',
      publishedAtMs: 210,
      durationMs: 100,
      late: false,
    });
    expect(v1DistAt(1).percentilesMs).toEqual({
      p50Ms: 100,
      p95Ms: 100,
      p99Ms: 100,
      minMs: 100,
      maxMs: 100,
    });

    // Snapshot 3: delayed observation of earlier publication (190) revises PR #10 downward to 90ms.
    expect(v1Pr10At(2).earliestVerifiedReview).toMatchObject({
      caseId: 'v1-pr10-a',
      receiptId: 'v1-pr10-a-earlier',
      publishedAtMs: 190,
      durationMs: 90,
      late: false,
    });
    expect(v1Pr10At(2).late).toBe(0);
    expect(v1DistAt(2).durationsMs).toEqual([90, 150]);
    expect(v1DistAt(2).percentilesMs).toEqual({
      p50Ms: 90,
      p95Ms: 150,
      p99Ms: 150,
      minMs: 90,
      maxMs: 150,
    });

    // Snapshot 4: future-dated receipt (300) does not supersede earlier publication (270).
    expect(v1DistAt(3)).toEqual(v1DistAt(2));

    // Group v2 remains isolated with zero measured PRs across every snapshot.
    for (let i = 0; i < snapshots.length; i++) {
      expect(v2DistAt(i).measuredPullRequests).toBe(0);
      expect(v2DistAt(i).durationsMs).toEqual([]);
      expect(v2DistAt(i).percentilesMs).toBeNull();
    }

    // Earlier reports remain unchanged after later snapshot evaluations.
    for (let i = 0; i < snapshots.length - 1; i++) {
      expect(capturedBase[i]!.report).toEqual(capturedBase[i]!.clone);
      expect(capturedLatency[i]!.report).toEqual(capturedLatency[i]!.clone);
      expect(capturedDist[i]!.report).toEqual(capturedDist[i]!.clone);
    }
  });

  it('produces identical results regardless of receipt arrival order and treats unobserved deadline equality as not late', () => {
    const row = makeResult('deadline-case', 'head-deadline');
    const receipt = makeReceipt(10, '1', [row]);
    const admission = makeAdmission(receipt, row, 100, null);
    const mappings = [makeMapping(receipt, row, 99)];

    // At asOfMs 200: 200 - 100 === 100 (deadline equality -> not late).
    const atDeadline = firstReviewPrDistribution({
      receipts: [toEntry(receipt)],
      admissions: [admission],
      publications: [],
      mappings,
      asOfMs: 200,
      deadlineMs: 100,
    });
    expect(atDeadline.groups[0]!.firstReview.late).toBe(0);
    expect(atDeadline.groups[0]!.pullRequestDistribution.latePullRequests).toBe(0);
    expect(atDeadline.groups[0]!.pullRequestDistribution.percentilesMs).toBeNull();

    // At asOfMs 201: 201 - 100 === 101 (> deadline -> late).
    const pastDeadline = firstReviewPrDistribution({
      receipts: [toEntry(receipt)],
      admissions: [admission],
      publications: [],
      mappings,
      asOfMs: 201,
      deadlineMs: 100,
    });
    expect(pastDeadline.groups[0]!.firstReview.late).toBe(1);
    expect(pastDeadline.groups[0]!.pullRequestDistribution.latePullRequests).toBe(1);

    // Arrival order permutations yield the exact same selected receipt and distribution.
    const pubLate = makePublication(admission, 'arrived-first', 230);
    const pubEarly = makePublication(admission, 'arrived-second', 190);
    const pubRetry = { ...pubLate };

    const forward = firstReviewPrDistribution({
      receipts: [toEntry(receipt)],
      admissions: [admission],
      publications: [pubLate, pubRetry, pubEarly],
      mappings,
      asOfMs: 300,
      deadlineMs: 100,
    });
    const reversed = firstReviewPrDistribution({
      receipts: [toEntry(receipt)],
      admissions: [admission],
      publications: [pubEarly, pubRetry, pubLate],
      mappings,
      asOfMs: 300,
      deadlineMs: 100,
    });
    expect(forward).toEqual(reversed);
    expect(forward.groups[0]!.pullRequestLatency[0]!.earliestVerifiedReview).toMatchObject({
      receiptId: 'arrived-second',
      publishedAtMs: 190,
      durationMs: 90,
      late: false,
    });
  });
});
