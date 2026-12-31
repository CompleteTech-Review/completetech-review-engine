import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import {
  baselineCostEvidenceReport,
  type EvaluationCaseCostObservation,
  type EvaluationCasePullRequestMapping,
} from '../src/baseline-cost-evidence.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { reviewLatencyByPullRequest } from '../src/review-latency-by-pull-request.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

type RecordedConfig = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const hash = (value: string) => evaluationDocumentDigest(value);

const standardV1: RecordedConfig = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'recorded-model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

const standardV2: RecordedConfig = {
  ...standardV1,
  presetVersion: '2',
};

const makeCase = (
  caseId: string,
  headLabel: string,
  counts: {
    tp: number;
    fp: number;
    fn: number;
    btp: number;
    bfp: number;
    clean: boolean;
    falseBlock: boolean;
    inlineComments: number;
  },
): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(`case:${caseId}`),
  headDigest: hash(headLabel),
  resultDigest: hash(`result:${caseId}:${headLabel}`),
  status: 'completed',
  truePositives: counts.tp,
  falsePositives: counts.fp,
  falseNegatives: counts.fn,
  blockingTruePositives: counts.btp,
  blockingFalsePositives: counts.bfp,
  expectedFindings: counts.tp + counts.fn,
  actualFindings: counts.tp + counts.fp,
  clean: counts.clean,
  falseBlock: counts.falseBlock,
  inlineComments: counts.inlineComments,
  elapsedMs: 99999,
  inputTokens: 10,
  outputTokens: 5,
});

function makeReceipt(
  id: number,
  results: EvaluationCaseResult[],
  configuration: RecordedConfig,
  status: 'completed' | 'failed' = 'completed',
): EvaluationReceipt {
  const outcome =
    status === 'completed'
      ? { status: 'completed' as const, metrics: aggregateEvaluationScores(results) }
      : { status: 'failed' as const, metrics: null };
  const ordered = [...results].sort((a, b) =>
    a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
  );
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('regrouping-corpus-v1'),
    configurationDigest: evaluationDocumentDigest(configuration),
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('runner-v1'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results,
    evidenceDigest: evaluationDocumentDigest({ outcome, results: ordered }),
    replayed: false,
  };
}

const entry = (receipt: EvaluationReceipt, configuration: RecordedConfig): GroupedReceiptInput => ({
  receipt,
  configuration,
});

const mapCase = (
  receipt: EvaluationReceipt,
  caseId: string,
  repository: string,
  pullRequestNumber: number,
  preset: string,
): EvaluationCasePullRequestMapping => ({
  evaluationRunId: receipt.runId,
  caseId,
  repository,
  pullRequestNumber,
  preset,
});

const observeCost = (
  receipt: EvaluationReceipt,
  caseId: string,
  reviewRunId: string,
  actualMicros: number,
): EvaluationCaseCostObservation => ({
  evaluationRunId: receipt.runId,
  caseId,
  reviewRunId,
  completedAt: '2026-01-02T03:04:05Z',
  actualMicros,
});

const admit = (
  receipt: EvaluationReceipt,
  item: EvaluationCaseResult,
  admittedAtMs: number,
  failedAtMs: number | null = null,
) => ({
  runId: receipt.runId,
  caseId: item.caseId,
  corpusDigest: receipt.corpusDigest,
  configurationDigest: receipt.configurationDigest,
  headDigest: item.headDigest,
  admittedAtMs,
  failedAtMs,
});

const publish = (adm: ReturnType<typeof admit>, receiptId: string, publishedAtMs: number) => ({
  runId: adm.runId,
  caseId: adm.caseId,
  corpusDigest: adm.corpusDigest,
  configurationDigest: adm.configurationDigest,
  headDigest: adm.headDigest,
  receiptId,
  publishedAtMs,
  verified: true as const,
});

describe('preset PR regrouping denominators', () => {
  it('keeps totals and quality counts fixed while recomputing per-PR cost and earliest review across regrouped mappings', () => {
    // Preset standard@1: 4 completed cases across 2 runs, with head-a1 repeated in run 2.
    const caseA1 = makeCase('case-a1', 'head-a1', {
      tp: 2,
      fp: 1,
      fn: 0,
      btp: 1,
      bfp: 0,
      clean: false,
      falseBlock: false,
      inlineComments: 3,
    });
    const caseA2 = makeCase('case-a2', 'head-a2', {
      tp: 1,
      fp: 0,
      fn: 1,
      btp: 0,
      bfp: 0,
      clean: false,
      falseBlock: false,
      inlineComments: 1,
    });
    const caseA3 = makeCase('case-a3', 'head-a1', {
      tp: 0,
      fp: 2,
      fn: 0,
      btp: 0,
      bfp: 1,
      clean: true,
      falseBlock: true,
      inlineComments: 2,
    });
    const caseA4 = makeCase('case-a4', 'head-a4', {
      tp: 0,
      fp: 0,
      fn: 0,
      btp: 0,
      bfp: 0,
      clean: true,
      falseBlock: false,
      inlineComments: 0,
    });

    const runStd1 = makeReceipt(1, [caseA1, caseA2], standardV1);
    const runStd2 = makeReceipt(2, [caseA3, caseA4], standardV1);
    const runStdIncomplete = makeReceipt(3, [], standardV1, 'failed');

    // Preset standard@2: second versioned preset sharing the same corpus digest.
    const caseB1 = makeCase('case-b1', 'head-b1', {
      tp: 1,
      fp: 0,
      fn: 0,
      btp: 1,
      bfp: 0,
      clean: false,
      falseBlock: false,
      inlineComments: 1,
    });
    const caseB2 = makeCase('case-b2', 'head-b2', {
      tp: 0,
      fp: 1,
      fn: 1,
      btp: 0,
      bfp: 1,
      clean: false,
      falseBlock: false,
      inlineComments: 1,
    });
    const runV2 = makeReceipt(4, [caseB1, caseB2], standardV2);

    const evaluations: GroupedReceiptInput[] = [
      entry(runStd1, standardV1),
      entry(runStd2, standardV1),
      entry(runStdIncomplete, standardV1),
      entry(runV2, standardV2),
    ];

    // Independently chosen cost observations:
    // standard@1 total = 120 + 300 + 180 + 60 = 660
    // standard@2 total = 90 + 150 = 240
    const observations: EvaluationCaseCostObservation[] = [
      observeCost(runStd1, 'case-a1', 'review-std-a1', 120),
      observeCost(runStd1, 'case-a2', 'review-std-a2', 300),
      observeCost(runStd2, 'case-a3', 'review-std-a3', 180),
      observeCost(runStd2, 'case-a4', 'review-std-a4', 60),
      observeCost(runV2, 'case-b1', 'review-v2-b1', 90),
      observeCost(runV2, 'case-b2', 'review-v2-b2', 150),
    ];

    // Admissions and verified publications (deadlineMs = 100, asOfMs = 500):
    // case-a1: admitted 100, published 260 => duration 160 (late)
    // case-a2: admitted 140, published 210 => duration 70  (on time)
    // case-a3 (repeated head-a1): admitted 180, published 240 (earliest, retry at 350) => duration 60 (on time)
    // case-a4: admitted 200, no publication => pending, elapsed 300 (late)
    // case-b1: admitted 100, published 150 => duration 50  (on time)
    // case-b2: admitted 110, published 190 => duration 80  (on time)
    const admA1 = admit(runStd1, caseA1, 100);
    const admA2 = admit(runStd1, caseA2, 140);
    const admA3 = admit(runStd2, caseA3, 180);
    const admA4 = admit(runStd2, caseA4, 200);
    const admB1 = admit(runV2, caseB1, 100);
    const admB2 = admit(runV2, caseB2, 110);

    const admissions = [admA1, admA2, admA3, admA4, admB1, admB2];
    const publications = [
      publish(admA1, 'pub-a1', 260),
      publish(admA2, 'pub-a2', 210),
      publish(admA3, 'pub-a3-retry', 350),
      publish(admA3, 'pub-a3-early', 240),
      publish(admB1, 'pub-b1', 150),
      publish(admB2, 'pub-b2', 190),
    ];

    // Grouping 1: merge all cases in each preset onto org/alpha#42.
    const mergedMappings: EvaluationCasePullRequestMapping[] = [
      mapCase(runStd1, 'case-a1', 'org/alpha', 42, 'standard'),
      mapCase(runStd1, 'case-a2', 'org/alpha', 42, 'standard'),
      mapCase(runStd2, 'case-a3', 'org/alpha', 42, 'standard'),
      mapCase(runStd2, 'case-a4', 'org/alpha', 42, 'standard'),
      mapCase(runV2, 'case-b1', 'org/alpha', 42, 'standard'),
      mapCase(runV2, 'case-b2', 'org/alpha', 42, 'standard'),
    ];

    // Grouping 2: split cases across org/alpha#42 and org/beta#42 (same PR number).
    const splitMappings: EvaluationCasePullRequestMapping[] = [
      mapCase(runStd1, 'case-a1', 'org/alpha', 42, 'standard'),
      mapCase(runStd1, 'case-a2', 'org/beta', 42, 'standard'),
      mapCase(runStd2, 'case-a3', 'org/beta', 42, 'standard'),
      mapCase(runStd2, 'case-a4', 'org/alpha', 42, 'standard'),
      mapCase(runV2, 'case-b1', 'org/alpha', 42, 'standard'),
      mapCase(runV2, 'case-b2', 'org/beta', 42, 'standard'),
    ];

    const mergedCost = baselineCostEvidenceReport({
      evaluations,
      mappings: mergedMappings,
      observations,
    });
    const splitCost = baselineCostEvidenceReport({
      evaluations,
      mappings: splitMappings,
      observations,
    });

    const mergedLatency = reviewLatencyByPullRequest({
      receipts: evaluations,
      admissions,
      publications,
      mappings: mergedMappings,
      asOfMs: 500,
      deadlineMs: 100,
    });
    const splitLatency = reviewLatencyByPullRequest({
      receipts: evaluations,
      admissions,
      publications,
      mappings: splitMappings,
      asOfMs: 500,
      deadlineMs: 100,
    });

    const findPreset = <T extends { configuration: RecordedConfig }>(
      groups: T[],
      presetVersion: string,
    ) => groups.find((g) => g.configuration.presetVersion === presetVersion)!;

    const expectedStdV1Metrics = {
      truePositives: 3,
      falsePositives: 3,
      falseNegatives: 1,
      precision: 3 / 6,
      recall: 3 / 4,
      blockingTruePositives: 1,
      blockingFalsePositives: 1,
      blockingPrecision: 1 / 2,
      cleanCases: 2,
      falseBlocks: 1,
      falseBlockRate: 1 / 2,
      inlineCommentsPerPr: 6 / 4,
    };

    const expectedStdV2Metrics = {
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 1 / 2,
      recall: 1 / 2,
      blockingTruePositives: 1,
      blockingFalsePositives: 1,
      blockingPrecision: 1 / 2,
      cleanCases: 0,
      falseBlocks: 0,
      falseBlockRate: null,
      inlineCommentsPerPr: 1,
    };

    // Merged cost report: 1 PR per preset version.
    const mergedCostV1 = findPreset(mergedCost.groups, '1');
    const mergedCostV2 = findPreset(mergedCost.groups, '2');
    expect(mergedCostV1.completedRuns).toBe(2);
    expect(mergedCostV1.completedCases).toBe(4);
    expect(mergedCostV1.incompleteRuns).toEqual([
      { runId: runStdIncomplete.runId, status: 'failed' },
    ]);
    expect(mergedCostV1.metrics).toEqual(expectedStdV1Metrics);
    expect(mergedCostV1.costCoverage).toEqual({
      completedCases: 4,
      mappedCases: 4,
      observedCases: 4,
      complete: true,
    });
    expect(mergedCostV1.costPerPrStatus).toBe('measured');
    expect(mergedCostV1.costPerPr).toMatchObject({
      preset: 'standard',
      pullRequests: 1,
      runs: 4,
      totalActualMicros: 660,
      averageActualMicros: 660,
    });
    expect(mergedCostV2.metrics).toEqual(expectedStdV2Metrics);
    expect(mergedCostV2.costPerPr).toMatchObject({
      preset: 'standard',
      pullRequests: 1,
      runs: 2,
      totalActualMicros: 240,
      averageActualMicros: 240,
    });

    // Split cost report: totals and quality counts stay fixed; averages halve across 2 PRs.
    const splitCostV1 = findPreset(splitCost.groups, '1');
    const splitCostV2 = findPreset(splitCost.groups, '2');
    expect(splitCostV1.metrics).toEqual(expectedStdV1Metrics);
    expect(splitCostV1.incompleteRuns).toEqual([
      { runId: runStdIncomplete.runId, status: 'failed' },
    ]);
    expect(splitCostV1.costPerPr).toMatchObject({
      preset: 'standard',
      pullRequests: 2,
      runs: 4,
      totalActualMicros: 660,
      averageActualMicros: 330,
    });
    expect(splitCostV2.metrics).toEqual(expectedStdV2Metrics);
    expect(splitCostV2.costPerPr).toMatchObject({
      preset: 'standard',
      pullRequests: 2,
      runs: 2,
      totalActualMicros: 240,
      averageActualMicros: 120,
    });

    // Merged latency report: earliest verified publication in org/alpha#42.
    const mergedLatV1 = findPreset(mergedLatency.groups, '1');
    const mergedLatV2 = findPreset(mergedLatency.groups, '2');
    expect(mergedLatV1.timeToFirstReview).toBeNull();
    expect(mergedLatV1.timeToFirstReviewStatus).toBe('not_measured');
    expect(mergedLatV1.unresolvedMappingCount).toBe(0);
    expect(mergedLatV1.metrics).toEqual(expectedStdV1Metrics);
    expect(mergedLatV1.incompleteRuns).toEqual([
      { runId: runStdIncomplete.runId, status: 'failed' },
    ]);
    expect(mergedLatV1.pullRequestLatency).toEqual([
      {
        repository: 'org/alpha',
        pullRequestNumber: 42,
        caseCount: 4,
        observedCases: 3,
        pending: 1,
        failed: 0,
        late: 2,
        missingAdmissionCount: 0,
        earliestVerifiedReview: {
          runId: runStd1.runId,
          caseId: 'case-a2',
          headDigest: caseA2.headDigest,
          receiptId: 'pub-a2',
          admittedAtMs: 140,
          publishedAtMs: 210,
          durationMs: 70,
          late: false,
        },
      },
    ]);
    expect(mergedLatV2.pullRequestLatency).toEqual([
      {
        repository: 'org/alpha',
        pullRequestNumber: 42,
        caseCount: 2,
        observedCases: 2,
        pending: 0,
        failed: 0,
        late: 0,
        missingAdmissionCount: 0,
        earliestVerifiedReview: {
          runId: runV2.runId,
          caseId: 'case-b1',
          headDigest: caseB1.headDigest,
          receiptId: 'pub-b1',
          admittedAtMs: 100,
          publishedAtMs: 150,
          durationMs: 50,
          late: false,
        },
      },
    ]);

    // Split latency report: earliest verified publication recomputed per repository+PR.
    const splitLatV1 = findPreset(splitLatency.groups, '1');
    const splitLatV2 = findPreset(splitLatency.groups, '2');
    expect(splitLatV1.timeToFirstReview).toBeNull();
    expect(splitLatV1.timeToFirstReviewStatus).toBe('not_measured');
    expect(splitLatV1.metrics).toEqual(expectedStdV1Metrics);
    expect(splitLatV1.incompleteRuns).toEqual([
      { runId: runStdIncomplete.runId, status: 'failed' },
    ]);
    expect(splitLatV1.pullRequestLatency).toEqual([
      {
        repository: 'org/alpha',
        pullRequestNumber: 42,
        caseCount: 2,
        observedCases: 1,
        pending: 1,
        failed: 0,
        late: 2,
        missingAdmissionCount: 0,
        earliestVerifiedReview: {
          runId: runStd1.runId,
          caseId: 'case-a1',
          headDigest: caseA1.headDigest,
          receiptId: 'pub-a1',
          admittedAtMs: 100,
          publishedAtMs: 260,
          durationMs: 160,
          late: true,
        },
      },
      {
        repository: 'org/beta',
        pullRequestNumber: 42,
        caseCount: 2,
        observedCases: 2,
        pending: 0,
        failed: 0,
        late: 0,
        missingAdmissionCount: 0,
        earliestVerifiedReview: {
          runId: runStd1.runId,
          caseId: 'case-a2',
          headDigest: caseA2.headDigest,
          receiptId: 'pub-a2',
          admittedAtMs: 140,
          publishedAtMs: 210,
          durationMs: 70,
          late: false,
        },
      },
    ]);
    expect(splitLatV2.pullRequestLatency).toEqual([
      {
        repository: 'org/alpha',
        pullRequestNumber: 42,
        caseCount: 1,
        observedCases: 1,
        pending: 0,
        failed: 0,
        late: 0,
        missingAdmissionCount: 0,
        earliestVerifiedReview: {
          runId: runV2.runId,
          caseId: 'case-b1',
          headDigest: caseB1.headDigest,
          receiptId: 'pub-b1',
          admittedAtMs: 100,
          publishedAtMs: 150,
          durationMs: 50,
          late: false,
        },
      },
      {
        repository: 'org/beta',
        pullRequestNumber: 42,
        caseCount: 1,
        observedCases: 1,
        pending: 0,
        failed: 0,
        late: 0,
        missingAdmissionCount: 0,
        earliestVerifiedReview: {
          runId: runV2.runId,
          caseId: 'case-b2',
          headDigest: caseB2.headDigest,
          receiptId: 'pub-b2',
          admittedAtMs: 110,
          publishedAtMs: 190,
          durationMs: 80,
          late: false,
        },
      },
    ]);
  });

  it('keeps missing mappings, missing admissions, and incomplete receipts explicit', () => {
    const mapped = makeCase('mapped-case', 'head-m1', {
      tp: 1,
      fp: 0,
      fn: 0,
      btp: 1,
      bfp: 0,
      clean: false,
      falseBlock: false,
      inlineComments: 1,
    });
    const unmapped = makeCase('unmapped-case', 'head-m2', {
      tp: 0,
      fp: 1,
      fn: 0,
      btp: 0,
      bfp: 0,
      clean: true,
      falseBlock: true,
      inlineComments: 1,
    });
    const noAdmission = makeCase('no-admission-case', 'head-m3', {
      tp: 0,
      fp: 0,
      fn: 1,
      btp: 0,
      bfp: 0,
      clean: false,
      falseBlock: false,
      inlineComments: 0,
    });

    const completed = makeReceipt(10, [mapped, unmapped, noAdmission], standardV1);
    const incomplete = makeReceipt(11, [], standardV1, 'failed');
    const evaluations = [entry(completed, standardV1), entry(incomplete, standardV1)];

    const mappings: EvaluationCasePullRequestMapping[] = [
      mapCase(completed, 'mapped-case', 'org/alpha', 7, 'standard'),
      mapCase(completed, 'no-admission-case', 'org/beta', 7, 'standard'),
    ];
    const observations: EvaluationCaseCostObservation[] = [
      observeCost(completed, 'mapped-case', 'review-m1', 100),
      observeCost(completed, 'no-admission-case', 'review-m3', 50),
    ];

    const admMapped = admit(completed, mapped, 100);
    const admUnmapped = admit(completed, unmapped, 120);
    const publications = [publish(admMapped, 'pub-m1', 160), publish(admUnmapped, 'pub-m2', 150)];

    const cost = baselineCostEvidenceReport({ evaluations, mappings, observations });
    const latency = reviewLatencyByPullRequest({
      receipts: evaluations,
      admissions: [admMapped, admUnmapped],
      publications,
      mappings,
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(cost.groups[0]).toMatchObject({
      completedRuns: 1,
      completedCases: 3,
      incompleteRuns: [{ runId: incomplete.runId, status: 'failed' }],
      costCoverage: {
        completedCases: 3,
        mappedCases: 2,
        observedCases: 2,
        complete: false,
      },
      costPerPr: null,
      costPerPrStatus: 'not_measured',
    });

    expect(latency.groups[0]).toMatchObject({
      completedRuns: 1,
      completedCases: 3,
      incompleteRuns: [{ runId: incomplete.runId, status: 'failed' }],
      missingAdmissionCount: 1,
      unresolvedMappingCount: 1,
      unresolvedMappings: [
        {
          runId: completed.runId,
          caseId: 'unmapped-case',
          headDigest: unmapped.headDigest,
        },
      ],
      timeToFirstReview: null,
      timeToFirstReviewStatus: 'not_measured',
      pullRequestLatency: [
        {
          repository: 'org/alpha',
          pullRequestNumber: 7,
          caseCount: 1,
          observedCases: 1,
          pending: 0,
          failed: 0,
          late: 0,
          missingAdmissionCount: 0,
          earliestVerifiedReview: {
            runId: completed.runId,
            caseId: 'mapped-case',
            headDigest: mapped.headDigest,
            receiptId: 'pub-m1',
            admittedAtMs: 100,
            publishedAtMs: 160,
            durationMs: 60,
            late: false,
          },
        },
        {
          repository: 'org/beta',
          pullRequestNumber: 7,
          caseCount: 0,
          observedCases: 0,
          pending: 0,
          failed: 0,
          late: 0,
          missingAdmissionCount: 1,
          earliestVerifiedReview: null,
        },
      ],
    });
  });
});
