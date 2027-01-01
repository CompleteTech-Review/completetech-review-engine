import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { combinedPresetMetricsReport } from '../src/combined-preset-metrics.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const hash = (value: string) => evaluationDocumentDigest(value);
const DEADLINE_MS = 100;

const baseConfig: Config = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};
const v2Config: Config = { ...baseConfig, presetVersion: '2' };

function makeResult(
  caseId: string,
  overrides: Partial<EvaluationCaseResult> = {},
): EvaluationCaseResult {
  return {
    caseId,
    caseDigest: hash(`case:${caseId}`),
    headDigest: hash(`head:${caseId}`),
    resultDigest: hash(`result:${caseId}`),
    status: 'completed',
    truePositives: 1,
    falsePositives: 0,
    falseNegatives: 0,
    blockingTruePositives: 0,
    blockingFalsePositives: 0,
    expectedFindings: 1,
    actualFindings: 1,
    clean: false,
    falseBlock: false,
    inlineComments: 1,
    elapsedMs: 99_999,
    inputTokens: 4,
    outputTokens: 2,
    ...overrides,
  };
}

function makeReceipt(
  id: number,
  results: EvaluationCaseResult[],
  configuration: Config,
  replayed = false,
): EvaluationReceipt {
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  const ordered = [...results].sort((a, b) =>
    a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
  );
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('cutoff-series-corpus'),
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
    results,
    evidenceDigest: evaluationDocumentDigest({ outcome, results: ordered }),
    replayed,
  };
}

function makeFailedReceipt(
  id: number,
  results: EvaluationCaseResult[],
  configuration: Config,
): EvaluationReceipt {
  const outcome = { status: 'failed' as const, metrics: null };
  const ordered = [...results].sort((a, b) =>
    a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
  );
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('cutoff-series-corpus'),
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
    results,
    evidenceDigest: evaluationDocumentDigest({ outcome, results: ordered }),
    replayed: false,
  };
}

const entry = (receipt: EvaluationReceipt, configuration: Config): GroupedReceiptInput => ({
  receipt,
  configuration,
});

const mapping = (receipt: EvaluationReceipt, caseId: string, pullRequestNumber: number) => ({
  evaluationRunId: receipt.runId,
  caseId,
  repository: 'example/repo',
  pullRequestNumber,
  preset: receipt.configuration.preset,
});

const costObservation = (receipt: EvaluationReceipt, caseId: string, actualMicros: number) => ({
  evaluationRunId: receipt.runId,
  caseId,
  reviewRunId: `review-${receipt.runId}-${caseId}`,
  completedAt: '2026-01-02T03:04:05Z',
  actualMicros,
});

const admission = (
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

const publication = (
  admitted: ReturnType<typeof admission>,
  receiptId: string,
  publishedAtMs: number,
) => ({
  runId: admitted.runId,
  caseId: admitted.caseId,
  corpusDigest: admitted.corpusDigest,
  configurationDigest: admitted.configurationDigest,
  headDigest: admitted.headDigest,
  receiptId,
  publishedAtMs,
  verified: true as const,
});

function buildFrozenBatch() {
  // Group 1 (presetVersion '1'): on-time retry (0 cost), future failure,
  // late publication after failure, missing admission, duplicate replay, and
  // an incomplete failed run.
  const v1OnTimeRetry = makeResult('case-on-time-retry', {
    truePositives: 1,
    falsePositives: 0,
    falseNegatives: 0,
    blockingTruePositives: 1,
    blockingFalsePositives: 0,
    clean: false,
    falseBlock: false,
    inlineComments: 1,
  });
  const v1FutureFailure = makeResult('case-future-failure', {
    truePositives: 0,
    falsePositives: 1,
    falseNegatives: 0,
    blockingTruePositives: 0,
    blockingFalsePositives: 1,
    expectedFindings: 0,
    actualFindings: 1,
    clean: true,
    falseBlock: true,
    inlineComments: 1,
  });
  const v1LateAfterFailure = makeResult('case-late-after-failure', {
    truePositives: 1,
    falsePositives: 0,
    falseNegatives: 1,
    blockingTruePositives: 0,
    blockingFalsePositives: 0,
    expectedFindings: 2,
    actualFindings: 1,
    clean: false,
    falseBlock: false,
    inlineComments: 1,
  });
  const v1MissingAdmission = makeResult('case-missing-admission', {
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
  });

  const runV1Main = makeReceipt(
    1,
    [v1OnTimeRetry, v1FutureFailure, v1LateAfterFailure, v1MissingAdmission],
    baseConfig,
  );
  const runV1Replay = { ...runV1Main, replayed: true };
  const runV1Incomplete = makeFailedReceipt(2, [makeResult('case-incomplete')], baseConfig);

  // Group 2 (presetVersion '2'): replayed run with zero recorded cost on both
  // cases, one on-time publication with a retry and one 1ms-late publication.
  const v2ZeroCostFast = makeResult('case-zero-cost-fast', {
    truePositives: 1,
    falsePositives: 0,
    falseNegatives: 0,
    blockingTruePositives: 0,
    blockingFalsePositives: 0,
    expectedFindings: 1,
    actualFindings: 1,
    clean: false,
    falseBlock: false,
    inlineComments: 1,
  });
  const v2LateBoundary = makeResult('case-v2-late-boundary', {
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
  });

  const runV2Main = makeReceipt(3, [v2ZeroCostFast, v2LateBoundary], v2Config, true);

  const admitV1OnTime = admission(runV1Main, v1OnTimeRetry, 100, null);
  const admitV1FutureFail = admission(runV1Main, v1FutureFailure, 100, 250);
  const admitV1LateAfterFail = admission(runV1Main, v1LateAfterFailure, 120, 260);
  const admitV2Fast = admission(runV2Main, v2ZeroCostFast, 120, null);
  const admitV2Late = admission(runV2Main, v2LateBoundary, 120, null);

  return {
    runV1Incomplete,
    base: {
      evaluations: [
        entry(runV1Main, baseConfig),
        entry(runV1Replay, baseConfig),
        entry(runV1Incomplete, baseConfig),
        entry(runV2Main, v2Config),
      ],
      mappings: [
        mapping(runV1Main, 'case-on-time-retry', 101),
        mapping(runV1Main, 'case-future-failure', 101),
        mapping(runV1Main, 'case-late-after-failure', 101),
        mapping(runV1Main, 'case-missing-admission', 101),
        mapping(runV2Main, 'case-zero-cost-fast', 202),
        mapping(runV2Main, 'case-v2-late-boundary', 202),
      ],
      observations: [
        costObservation(runV1Main, 'case-on-time-retry', 0),
        costObservation(runV1Main, 'case-future-failure', 150),
        costObservation(runV1Main, 'case-late-after-failure', 50),
        costObservation(runV1Main, 'case-missing-admission', 25),
        costObservation(runV2Main, 'case-zero-cost-fast', 0),
        costObservation(runV2Main, 'case-v2-late-boundary', 0),
      ],
      admissions: [
        admitV1OnTime,
        admitV1FutureFail,
        admitV1LateAfterFail,
        admitV2Fast,
        admitV2Late,
      ],
      publications: [
        publication(admitV1OnTime, 'pub-v1-retry-1', 200),
        publication(admitV1OnTime, 'pub-v1-retry-2', 240),
        publication(admitV1LateAfterFail, 'pub-v1-late-1', 300),
        publication(admitV1LateAfterFail, 'pub-v1-late-2', 320),
        publication(admitV2Fast, 'pub-v2-fast-1', 180),
        publication(admitV2Fast, 'pub-v2-fast-2', 230),
        publication(admitV2Late, 'pub-v2-late', 221),
      ],
      deadlineMs: DEADLINE_MS,
    },
  };
}

const CUTOFF_EXPECTATIONS = [
  {
    asOfMs: 120,
    v1: { sampleCount: 3, pending: 3, failed: 0, late: 0, durationsMs: [] },
    v2: { sampleCount: 2, pending: 2, failed: 0, late: 0, durationsMs: [] },
  },
  {
    asOfMs: 179,
    v1: { sampleCount: 3, pending: 3, failed: 0, late: 0, durationsMs: [] },
    v2: { sampleCount: 2, pending: 2, failed: 0, late: 0, durationsMs: [] },
  },
  {
    asOfMs: 180,
    v1: { sampleCount: 3, pending: 3, failed: 0, late: 0, durationsMs: [] },
    v2: { sampleCount: 2, pending: 1, failed: 0, late: 0, durationsMs: [60] },
  },
  {
    asOfMs: 200,
    v1: { sampleCount: 3, pending: 2, failed: 0, late: 0, durationsMs: [100] },
    v2: { sampleCount: 2, pending: 1, failed: 0, late: 0, durationsMs: [60] },
  },
  {
    asOfMs: 201,
    v1: { sampleCount: 3, pending: 2, failed: 0, late: 1, durationsMs: [100] },
    v2: { sampleCount: 2, pending: 1, failed: 0, late: 0, durationsMs: [60] },
  },
  {
    asOfMs: 220,
    v1: { sampleCount: 3, pending: 2, failed: 0, late: 1, durationsMs: [100] },
    v2: { sampleCount: 2, pending: 1, failed: 0, late: 0, durationsMs: [60] },
  },
  {
    asOfMs: 221,
    v1: { sampleCount: 3, pending: 2, failed: 0, late: 2, durationsMs: [100] },
    v2: { sampleCount: 2, pending: 0, failed: 0, late: 1, durationsMs: [60, 101] },
  },
  {
    asOfMs: 249,
    v1: { sampleCount: 3, pending: 2, failed: 0, late: 2, durationsMs: [100] },
    v2: { sampleCount: 2, pending: 0, failed: 0, late: 1, durationsMs: [60, 101] },
  },
  {
    asOfMs: 250,
    v1: { sampleCount: 3, pending: 1, failed: 1, late: 2, durationsMs: [100] },
    v2: { sampleCount: 2, pending: 0, failed: 0, late: 1, durationsMs: [60, 101] },
  },
  {
    asOfMs: 260,
    v1: { sampleCount: 3, pending: 0, failed: 2, late: 2, durationsMs: [100] },
    v2: { sampleCount: 2, pending: 0, failed: 0, late: 1, durationsMs: [60, 101] },
  },
  {
    asOfMs: 299,
    v1: { sampleCount: 3, pending: 0, failed: 2, late: 2, durationsMs: [100] },
    v2: { sampleCount: 2, pending: 0, failed: 0, late: 1, durationsMs: [60, 101] },
  },
  {
    asOfMs: 300,
    v1: { sampleCount: 3, pending: 0, failed: 1, late: 2, durationsMs: [100, 180] },
    v2: { sampleCount: 2, pending: 0, failed: 0, late: 1, durationsMs: [60, 101] },
  },
  {
    asOfMs: 320,
    v1: { sampleCount: 3, pending: 0, failed: 1, late: 2, durationsMs: [100, 180] },
    v2: { sampleCount: 2, pending: 0, failed: 0, late: 1, durationsMs: [60, 101] },
  },
] as const;

describe('combined preset evidence cutoff series', () => {
  it('tracks hand-calculated first-review inventories across deadline, failure, and confirmation boundaries', () => {
    const { base, runV1Incomplete } = buildFrozenBatch();

    const expectedV1Static = {
      configuration: { presetVersion: '1' },
      completedRuns: 1,
      completedCases: 4,
      incompleteRuns: [{ runId: runV1Incomplete.runId, status: 'failed' }],
      missingAdmissionCount: 1,
      metrics: {
        truePositives: 2,
        falsePositives: 1,
        falseNegatives: 1,
        precision: 2 / 3,
        recall: 2 / 3,
        blockingTruePositives: 1,
        blockingFalsePositives: 1,
        blockingPrecision: 0.5,
        cleanCases: 2,
        falseBlocks: 1,
        falseBlockRate: 0.5,
        inlineCommentsPerPr: 0.75,
      },
      costCoverage: { completedCases: 4, mappedCases: 4, observedCases: 4, complete: true },
      costPerPrStatus: 'measured',
      costPerPr: { totalActualMicros: 225 },
    };

    const expectedV2Static = {
      configuration: { presetVersion: '2' },
      completedRuns: 1,
      completedCases: 2,
      incompleteRuns: [],
      missingAdmissionCount: 0,
      metrics: {
        truePositives: 1,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
        blockingTruePositives: 0,
        blockingFalsePositives: 0,
        blockingPrecision: null,
        cleanCases: 1,
        falseBlocks: 0,
        falseBlockRate: 0,
        inlineCommentsPerPr: 0.5,
      },
      costCoverage: { completedCases: 2, mappedCases: 2, observedCases: 2, complete: true },
      costPerPrStatus: 'measured',
      costPerPr: { totalActualMicros: 0 },
    };

    const baselineStatic = new Map<string, unknown>();

    for (const step of CUTOFF_EXPECTATIONS) {
      const forward = combinedPresetMetricsReport({ ...base, asOfMs: step.asOfMs });
      const reversed = combinedPresetMetricsReport({
        ...base,
        evaluations: [...base.evaluations].reverse(),
        mappings: [...base.mappings].reverse(),
        observations: [...base.observations].reverse(),
        admissions: [...base.admissions].reverse(),
        publications: [...base.publications].reverse(),
        asOfMs: step.asOfMs,
      });

      expect(reversed, `reversed input order at asOfMs=${step.asOfMs}`).toEqual(forward);
      expect(forward.groups).toHaveLength(2);
      expect(forward.groups[0]).toMatchObject(expectedV1Static);
      expect(forward.groups[1]).toMatchObject(expectedV2Static);
      expect(forward.groups[0]?.firstReview, `v1 firstReview at asOfMs=${step.asOfMs}`).toEqual(
        step.v1,
      );
      expect(forward.groups[1]?.firstReview, `v2 firstReview at asOfMs=${step.asOfMs}`).toEqual(
        step.v2,
      );

      for (const group of forward.groups) {
        const snapshot = {
          completedRuns: group.completedRuns,
          completedCases: group.completedCases,
          incompleteRuns: group.incompleteRuns,
          missingAdmissionCount: group.missingAdmissionCount,
          metrics: group.metrics,
          costCoverage: group.costCoverage,
          costPerPrStatus: group.costPerPrStatus,
          costPerPr: group.costPerPr,
        };
        const version = group.configuration.presetVersion;
        if (!baselineStatic.has(version)) {
          baselineStatic.set(version, snapshot);
        } else {
          expect(
            snapshot,
            `static fields changed for v${version} at asOfMs=${step.asOfMs}`,
          ).toEqual(baselineStatic.get(version));
        }
      }
    }
  });

  it('rejects a cutoff 1ms before the latest admission timestamp', () => {
    const { base } = buildFrozenBatch();

    expect(() => combinedPresetMetricsReport({ ...base, asOfMs: 119 })).toThrow(
      'Invalid or conflicting admission binding',
    );
  });
});
