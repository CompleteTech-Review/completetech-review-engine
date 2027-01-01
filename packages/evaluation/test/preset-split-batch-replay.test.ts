import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import {
  combinedPresetMetricsReport,
  type CombinedPresetMetricsInput,
} from '../src/combined-preset-metrics.js';
import type {
  EvaluationCaseCostObservation,
  EvaluationCasePullRequestMapping,
} from '../src/baseline-cost-evidence.js';
import type {
  SyntheticReviewAdmission,
  VerifiedReviewPublication,
} from '../src/first-review-preset-evidence.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

interface RecordingBatch {
  readonly evaluations: readonly GroupedReceiptInput[];
  readonly mappings: readonly EvaluationCasePullRequestMapping[];
  readonly observations: readonly EvaluationCaseCostObservation[];
  readonly admissions: readonly SyntheticReviewAdmission[];
  readonly publications: readonly VerifiedReviewPublication[];
}

const hash = (value: string) => evaluationDocumentDigest(value);
const corpusDigest = hash('split-batch-corpus-v1');

const configV1A: Config = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'model-a',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

const configV1B: Config = {
  ...configV1A,
  perCaseTimeoutMs: 2000,
  totalTimeoutMs: 8000,
};

const configV2: Config = {
  ...configV1A,
  modelVersion: '2',
};

function makeResult(
  caseId: string,
  counts: {
    tp: number;
    fp: number;
    fn: number;
    btp: number;
    bfp: number;
    inlineComments: number;
    elapsedMs: number;
    falseBlock?: boolean;
  },
): EvaluationCaseResult {
  const expectedFindings = counts.tp + counts.fn;
  const actualFindings = counts.tp + counts.fp;
  const clean = expectedFindings === 0;
  return {
    caseId,
    caseDigest: hash(`case:${caseId}`),
    headDigest: hash(`head:${caseId}`),
    resultDigest: hash(`result:${caseId}`),
    status: 'completed',
    truePositives: counts.tp,
    falsePositives: counts.fp,
    falseNegatives: counts.fn,
    blockingTruePositives: counts.btp,
    blockingFalsePositives: counts.bfp,
    expectedFindings,
    actualFindings,
    clean,
    falseBlock: counts.falseBlock ?? false,
    inlineComments: counts.inlineComments,
    elapsedMs: counts.elapsedMs,
    inputTokens: 10,
    outputTokens: 5,
  };
}

function makeCompletedReceipt(
  id: number,
  results: EvaluationCaseResult[],
  configuration: Config,
  replayed = false,
): EvaluationReceipt {
  const ordered = [...results].sort((a, b) => a.caseId.localeCompare(b.caseId));
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(ordered) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest,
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
  const ordered = [...results].sort((a, b) => a.caseId.localeCompare(b.caseId));
  const outcome = { status: 'failed' as const, metrics: null };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest,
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

const entry = (receipt: EvaluationReceipt): GroupedReceiptInput => ({
  receipt,
  configuration: receipt.configuration as Config,
});

const mapping = (
  receipt: EvaluationReceipt,
  caseId: string,
  pullRequestNumber: number,
): EvaluationCasePullRequestMapping => ({
  evaluationRunId: receipt.runId,
  caseId,
  repository: 'example/repo',
  pullRequestNumber,
  preset: (receipt.configuration as Config).preset,
});

const observation = (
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

const admission = (
  receipt: EvaluationReceipt,
  result: EvaluationCaseResult,
  admittedAtMs: number,
): SyntheticReviewAdmission => ({
  runId: receipt.runId,
  caseId: result.caseId,
  corpusDigest: receipt.corpusDigest,
  configurationDigest: receipt.configurationDigest,
  headDigest: result.headDigest,
  admittedAtMs,
  failedAtMs: null,
});

const publication = (
  item: SyntheticReviewAdmission,
  receiptId: string,
  publishedAtMs: number,
): VerifiedReviewPublication => ({
  runId: item.runId,
  caseId: item.caseId,
  corpusDigest: item.corpusDigest,
  configurationDigest: item.configurationDigest,
  headDigest: item.headDigest,
  receiptId,
  publishedAtMs,
  verified: true,
});

function mergeUnique<T>(rows: readonly T[], keyOf: (row: T) => string, label: string): T[] {
  const seen = new Map<string, string>();
  const merged: T[] = [];
  for (const row of rows) {
    const key = keyOf(row);
    const digest = evaluationDocumentDigest(row);
    const prior = seen.get(key);
    if (prior !== undefined) {
      if (prior !== digest) throw new Error(`Conflicting ${label}`);
      continue;
    }
    seen.set(key, digest);
    merged.push(row);
  }
  return merged;
}

/**
 * Reconstructs one combined-metrics input from overlapping batches.
 * Receipts are passed through verbatim so combinedPresetMetricsReport performs
 * its own exact-replay deduplication and conflict rejection. Auxiliary rows are
 * deduplicated by their established identities, rejecting conflicting copies.
 */
function reconstructFromBatches(
  batches: readonly RecordingBatch[],
  asOfMs: number,
  deadlineMs: number,
): CombinedPresetMetricsInput {
  const evaluations = batches.flatMap((batch) => batch.evaluations);
  const mappings = mergeUnique(
    batches.flatMap((batch) => batch.mappings),
    (row) => JSON.stringify([row.evaluationRunId, row.caseId]),
    'pull-request mapping',
  );
  const observations = mergeUnique(
    batches.flatMap((batch) => batch.observations),
    (row) => JSON.stringify([row.evaluationRunId, row.caseId]),
    'cost observation',
  );
  const seenReviewRuns = new Map<string, string>();
  for (const row of observations) {
    const digest = evaluationDocumentDigest(row);
    const prior = seenReviewRuns.get(row.reviewRunId);
    if (prior !== undefined && prior !== digest) {
      throw new Error('Conflicting reviewRunId in cost observation');
    }
    seenReviewRuns.set(row.reviewRunId, digest);
  }
  const admissions = mergeUnique(
    batches.flatMap((batch) => batch.admissions),
    (row) =>
      JSON.stringify([
        row.runId,
        row.caseId,
        row.corpusDigest,
        row.configurationDigest,
        row.headDigest,
      ]),
    'admission',
  );
  // Publications are passed through so firstReviewPresetEvidence deduplicates
  // exact receipt replays and rejects conflicting publication timestamps.
  const publications = batches.flatMap((batch) => batch.publications);
  return { evaluations, mappings, observations, admissions, publications, asOfMs, deadlineMs };
}

function buildScenario() {
  const run1 = makeCompletedReceipt(
    1,
    [
      makeResult('case-a', {
        tp: 1,
        fp: 0,
        fn: 0,
        btp: 1,
        bfp: 0,
        inlineComments: 1,
        elapsedMs: 40,
      }),
    ],
    configV1A,
  );
  const run1ExactReplay = makeCompletedReceipt(1, [...run1.results], configV1A, true);

  const run2Results = [
    makeResult('case-b', { tp: 1, fp: 2, fn: 1, btp: 0, bfp: 2, inlineComments: 3, elapsedMs: 60 }),
    makeResult('case-c', { tp: 0, fp: 0, fn: 0, btp: 0, bfp: 0, inlineComments: 0, elapsedMs: 20 }),
    makeResult('case-d', {
      tp: 0,
      fp: 1,
      fn: 0,
      btp: 0,
      bfp: 1,
      inlineComments: 1,
      elapsedMs: 30,
      falseBlock: true,
    }),
  ];
  const run2 = makeCompletedReceipt(2, run2Results, configV1B);

  const run3Incomplete = makeFailedReceipt(
    3,
    [
      makeResult('case-e', {
        tp: 0,
        fp: 0,
        fn: 1,
        btp: 0,
        bfp: 0,
        inlineComments: 0,
        elapsedMs: 10,
      }),
    ],
    configV1A,
  );

  const run4SecondModel = makeCompletedReceipt(
    4,
    [
      makeResult('case-z', {
        tp: 0,
        fp: 0,
        fn: 0,
        btp: 0,
        bfp: 0,
        inlineComments: 0,
        elapsedMs: 15,
      }),
    ],
    configV2,
  );

  const adm1a = admission(run1, run1.results[0]!, 100);
  const adm2b = admission(run2, run2.results[0]!, 200);
  const adm2c = admission(run2, run2.results[1]!, 210);
  const adm2d = admission(run2, run2.results[2]!, 220);
  const adm4z = admission(run4SecondModel, run4SecondModel.results[0]!, 300);

  const pub1a = publication(adm1a, 'pub-1-a', 150);
  const pub2b = publication(adm2b, 'pub-2-b', 290);
  const pub2c = publication(adm2c, 'pub-2-c', 240);
  const pub2d = publication(adm2d, 'pub-2-d', 360);
  const pub4z = publication(adm4z, 'pub-4-z', 325);

  const map1a = mapping(run1, 'case-a', 101);
  const map2b = mapping(run2, 'case-b', 102);
  const map2c = mapping(run2, 'case-c', 103);
  const map2d = mapping(run2, 'case-d', 104);
  const map4z = mapping(run4SecondModel, 'case-z', 201);

  const obs1a = observation(run1, 'case-a', 'rev-1-a', 100);
  const obs2b = observation(run2, 'case-b', 'rev-2-b', 250);
  const obs2c = observation(run2, 'case-c', 'rev-2-c', 0);
  const obs2d = observation(run2, 'case-d', 'rev-2-d', 150);
  const obs4z = observation(run4SecondModel, 'case-z', 'rev-4-z', 0);

  const wholeInput: CombinedPresetMetricsInput = {
    evaluations: [entry(run1), entry(run2), entry(run3Incomplete), entry(run4SecondModel)],
    mappings: [map1a, map2b, map2c, map2d, map4z],
    observations: [obs1a, obs2b, obs2c, obs2d, obs4z],
    admissions: [adm1a, adm2b, adm2c, adm2d, adm4z],
    publications: [pub1a, pub2b, pub2c, pub2d, pub4z],
    asOfMs: 500,
    deadlineMs: 100,
  };

  // Unequal batches: batch1 has 2 receipts; batch2 has 3 receipts including exact replay of run1.
  const batch1: RecordingBatch = {
    evaluations: [entry(run1), entry(run4SecondModel)],
    mappings: [map1a, map4z],
    observations: [obs1a, obs4z],
    admissions: [adm1a, adm4z],
    publications: [pub1a, pub4z],
  };

  const batch2: RecordingBatch = {
    evaluations: [entry(run1ExactReplay), entry(run2), entry(run3Incomplete)],
    mappings: [map1a, map2b, map2c, map2d],
    observations: [obs1a, obs2b, obs2c, obs2d],
    admissions: [adm1a, adm2b, adm2c, adm2d],
    publications: [pub1a, pub2b, pub2c, pub2d],
  };

  return {
    wholeInput,
    batch1,
    batch2,
    run1,
    run2,
    run3Incomplete,
    run4SecondModel,
    map1a,
    obs1a,
    adm1a,
    pub1a,
  };
}

describe('combined preset metrics split-batch replay', () => {
  it('reconstructs the same report from unequal overlapping batches as from the whole set', () => {
    const s = buildScenario();
    const whole = combinedPresetMetricsReport(s.wholeInput);
    const rebuilt = combinedPresetMetricsReport(
      reconstructFromBatches([s.batch1, s.batch2], 500, 100),
    );
    const reversed = combinedPresetMetricsReport(
      reconstructFromBatches([s.batch2, s.batch1], 500, 100),
    );

    expect(s.batch1.evaluations).toHaveLength(2);
    expect(s.batch2.evaluations).toHaveLength(3);
    expect(rebuilt).toEqual(whole);
    expect(reversed).toEqual(whole);
    expect(whole.groups).toHaveLength(2);

    // Group 1 (modelVersion '1'): two configuration digests, one incomplete run, hand-counted totals.
    const expectedDigests = [
      evaluationDocumentDigest(configV1A),
      evaluationDocumentDigest(configV1B),
    ].sort();
    const group1 = whole.groups[0]!;
    expect(group1.configuration.modelVersion).toBe('1');
    expect(group1.configurationDigests).toEqual(expectedDigests);
    expect(group1.completedRuns).toBe(2);
    expect(group1.completedCases).toBe(4);
    expect(group1.incompleteRuns).toEqual([{ runId: s.run3Incomplete.runId, status: 'failed' }]);
    expect(group1.missingAdmissionCount).toBe(0);

    // All seven measures computed from combined counts rather than means of batch rates.
    expect(group1.metrics).toEqual({
      truePositives: 2,
      falsePositives: 3,
      falseNegatives: 1,
      precision: 2 / 5,
      recall: 2 / 3,
      blockingTruePositives: 1,
      blockingFalsePositives: 3,
      blockingPrecision: 1 / 4,
      cleanCases: 2,
      falseBlocks: 1,
      falseBlockRate: 1 / 2,
      inlineCommentsPerPr: 5 / 4,
    });
    expect(group1.costCoverage).toEqual({
      completedCases: 4,
      mappedCases: 4,
      observedCases: 4,
      complete: true,
    });
    expect(group1.costPerPr).toEqual({
      preset: 'standard',
      pullRequests: 4,
      runs: 4,
      totalCommittedMicros: 0,
      totalReservedMicros: 0,
      totalActualMicros: 500,
      averageActualMicros: 125,
      medianActualMicros: 125,
      p95ActualMicros: 250,
    });
    expect(group1.costPerPrStatus).toBe('measured');
    expect(group1.firstReview).toEqual({
      sampleCount: 4,
      pending: 0,
      failed: 0,
      late: 1,
      durationsMs: [30, 50, 90, 140],
    });

    // Confirm combined rates differ from unweighted means of the two batches' Group 1 rates.
    const batch1Group1 = combinedPresetMetricsReport(reconstructFromBatches([s.batch1], 500, 100))
      .groups[0]!;
    const batch2Group1 = combinedPresetMetricsReport(reconstructFromBatches([s.batch2], 500, 100))
      .groups[0]!;
    expect(batch1Group1.metrics!.falseBlockRate).toBeNull();
    expect(group1.metrics!.precision).not.toBe(
      (batch1Group1.metrics!.precision! + batch2Group1.metrics!.precision!) / 2,
    );
    expect(group1.metrics!.recall).not.toBe(
      (batch1Group1.metrics!.recall! + batch2Group1.metrics!.recall!) / 2,
    );
    expect(group1.metrics!.blockingPrecision).not.toBe(
      (batch1Group1.metrics!.blockingPrecision! + batch2Group1.metrics!.blockingPrecision!) / 2,
    );
    expect(group1.metrics!.inlineCommentsPerPr).not.toBe(
      (batch1Group1.metrics!.inlineCommentsPerPr + batch2Group1.metrics!.inlineCommentsPerPr) / 2,
    );

    // Group 2 (modelVersion '2'): zero denominators for precision, recall, and blockingPrecision.
    const group2 = whole.groups[1]!;
    expect(group2.configuration.modelVersion).toBe('2');
    expect(group2.configurationDigests).toEqual([evaluationDocumentDigest(configV2)]);
    expect(group2.completedRuns).toBe(1);
    expect(group2.completedCases).toBe(1);
    expect(group2.incompleteRuns).toEqual([]);
    expect(group2.missingAdmissionCount).toBe(0);
    expect(group2.metrics).toEqual({
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      precision: null,
      recall: null,
      blockingTruePositives: 0,
      blockingFalsePositives: 0,
      blockingPrecision: null,
      cleanCases: 1,
      falseBlocks: 0,
      falseBlockRate: 0,
      inlineCommentsPerPr: 0,
    });
    expect(group2.costCoverage).toEqual({
      completedCases: 1,
      mappedCases: 1,
      observedCases: 1,
      complete: true,
    });
    expect(group2.costPerPr).toEqual({
      preset: 'standard',
      pullRequests: 1,
      runs: 1,
      totalCommittedMicros: 0,
      totalReservedMicros: 0,
      totalActualMicros: 0,
      averageActualMicros: 0,
      medianActualMicros: 0,
      p95ActualMicros: 0,
    });
    expect(group2.costPerPrStatus).toBe('measured');
    expect(group2.firstReview).toEqual({
      sampleCount: 1,
      pending: 0,
      failed: 0,
      late: 0,
      durationsMs: [25],
    });
  });

  it('rejects a conflicting receipt replay while accepting exact receipt replays', () => {
    const s = buildScenario();
    const conflictingRun1 = makeCompletedReceipt(
      1,
      [
        makeResult('case-a', {
          tp: 0,
          fp: 1,
          fn: 0,
          btp: 0,
          bfp: 1,
          inlineComments: 1,
          elapsedMs: 40,
        }),
      ],
      configV1A,
      true,
    );
    const badBatch2: RecordingBatch = {
      ...s.batch2,
      evaluations: [entry(conflictingRun1), entry(s.run2), entry(s.run3Incomplete)],
    };

    expect(() =>
      combinedPresetMetricsReport(reconstructFromBatches([s.batch1, badBatch2], 500, 100)),
    ).toThrow('Conflicting receipts');
  });

  it('rejects conflicting pull-request mappings, spend observations, admissions, and publications across batches', () => {
    const s = buildScenario();

    const conflictingMappingBatch: RecordingBatch = {
      ...s.batch2,
      mappings: [{ ...s.map1a, pullRequestNumber: 999 }, ...s.batch2.mappings.slice(1)],
    };
    expect(() => reconstructFromBatches([s.batch1, conflictingMappingBatch], 500, 100)).toThrow(
      'Conflicting pull-request mapping',
    );

    const conflictingObservationBatch: RecordingBatch = {
      ...s.batch2,
      observations: [{ ...s.obs1a, actualMicros: 999 }, ...s.batch2.observations.slice(1)],
    };
    expect(() => reconstructFromBatches([s.batch1, conflictingObservationBatch], 500, 100)).toThrow(
      'Conflicting cost observation',
    );

    const conflictingAdmissionBatch: RecordingBatch = {
      ...s.batch2,
      admissions: [{ ...s.adm1a, admittedAtMs: 101 }, ...s.batch2.admissions.slice(1)],
    };
    expect(() => reconstructFromBatches([s.batch1, conflictingAdmissionBatch], 500, 100)).toThrow(
      'Conflicting admission',
    );

    const conflictingPublicationBatch: RecordingBatch = {
      ...s.batch2,
      publications: [{ ...s.pub1a, publishedAtMs: 151 }, ...s.batch2.publications.slice(1)],
    };
    expect(() =>
      combinedPresetMetricsReport(
        reconstructFromBatches([s.batch1, conflictingPublicationBatch], 500, 100),
      ),
    ).toThrow('Conflicting publication receipt');
  });

  it('deduplicates reordered case results inside a replayed receipt without doubling measurements', () => {
    const s = buildScenario();
    const reversedRun2 = makeCompletedReceipt(2, [...s.run2.results].reverse(), configV1B, true);
    const whole = combinedPresetMetricsReport(s.wholeInput);
    const withReorderedReplay = combinedPresetMetricsReport(
      reconstructFromBatches(
        [
          s.batch1,
          {
            ...s.batch2,
            evaluations: [...s.batch2.evaluations, entry(reversedRun2)],
          },
        ],
        500,
        100,
      ),
    );

    expect(withReorderedReplay).toEqual(whole);
  });
});
