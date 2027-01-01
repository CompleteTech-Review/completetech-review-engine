import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { describe, expect, it } from 'vitest';
import {
  cleanPrBlockingRatesReport,
  type EvaluationCasePullRequestMapping,
} from '../src/clean-pr-blocking-rates.js';
import { groupedReceiptReport, type GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import {
  presetPrRateDenominatorsReport,
  type PresetPrRateDenominatorsReport,
} from '../src/preset-pr-rate-denominators.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

type RecordedConfig = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
type BucketName = 'both' | 'predictedOnly' | 'expectedOnly' | 'neither';

interface Counts {
  completedCases: number;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
}

interface ExpectedBucket extends Counts {
  pullRequests: number;
  precisionDenominator: number;
  recallDenominator: number;
  precision: number | null;
  recall: number | null;
}

interface ExpectedPartition {
  buckets: Record<BucketName, ExpectedBucket>;
  unmapped: Counts;
  cleanPullRequests: number;
  excludedPullRequests: number;
  falseBlockedPullRequests: number;
}

const BUCKETS: readonly BucketName[] = ['both', 'predictedOnly', 'expectedOnly', 'neither'];

const hash = (value: string) => evaluationDocumentDigest(value);

function makeConfig(presetVersion: string): RecordedConfig {
  return {
    mode: 'recorded-reference-v1',
    agent: 'reviewer',
    agentVersion: '1',
    preset: 'standard',
    presetVersion,
    model: 'recorded-model',
    modelVersion: '1',
    perCaseTimeoutMs: 1000,
    totalTimeoutMs: 5000,
  };
}

function makeCase(
  caseId: string,
  tp: number,
  fp: number,
  fn: number,
  options: { blockingFalsePositives?: number; blockingTruePositives?: number } = {},
): EvaluationCaseResult {
  const expectedFindings = tp + fn;
  const actualFindings = tp + fp;
  const blockingTruePositives = options.blockingTruePositives ?? 0;
  const blockingFalsePositives = options.blockingFalsePositives ?? 0;
  const clean = expectedFindings === 0;
  return {
    caseId,
    caseDigest: hash(`case:${caseId}`),
    headDigest: hash(`head:${caseId}`),
    resultDigest: hash(`result:${caseId}:${tp}:${fp}:${fn}`),
    status: 'completed',
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    expectedFindings,
    actualFindings,
    blockingTruePositives,
    blockingFalsePositives,
    clean,
    falseBlock: clean && blockingFalsePositives > 0,
    inlineComments: actualFindings,
    elapsedMs: 10,
    inputTokens: 4,
    outputTokens: 2,
  };
}

function makeRun(
  id: number,
  cases: EvaluationCaseResult[],
  options: { presetVersion?: string; status?: 'completed' | 'failed'; corpus?: string } = {},
): GroupedReceiptInput {
  const configuration = makeConfig(options.presetVersion ?? '1');
  const status = options.status ?? 'completed';
  const results = cases.toSorted((a, b) =>
    a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
  );
  const outcome =
    status === 'completed'
      ? { status: 'completed' as const, metrics: aggregateEvaluationScores(results) }
      : { status: 'failed' as const, metrics: null };
  const receipt: EvaluationReceipt = {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash(options.corpus ?? 'bucket-reconciliation-corpus-v1'),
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
    evidenceDigest: evaluationDocumentDigest({ outcome, results }),
    replayed: false,
  };
  return { receipt, configuration };
}

function mapCase(
  evaluation: GroupedReceiptInput,
  caseId: string,
  pullRequestNumber: number,
  repository = 'org/repo',
): EvaluationCasePullRequestMapping {
  return {
    evaluationRunId: evaluation.receipt.runId,
    caseId,
    preset: evaluation.configuration.preset,
    repository,
    pullRequestNumber,
  };
}

function emptyExpectedBucket(): ExpectedBucket {
  return {
    pullRequests: 0,
    completedCases: 0,
    truePositives: 0,
    falsePositives: 0,
    falseNegatives: 0,
    precisionDenominator: 0,
    recallDenominator: 0,
    precision: null,
    recall: null,
  };
}

/**
 * Derive expected bucket membership and clean/excluded PR counts directly from
 * raw completed receipt case counts and case-to-PR mappings, without invoking
 * any report helper under test.
 */
function deriveExpectedPartition(
  evaluations: readonly GroupedReceiptInput[],
  mappings: readonly EvaluationCasePullRequestMapping[],
  presetVersion: string,
): ExpectedPartition {
  const uniqueCompletedRuns = new Map<string, GroupedReceiptInput>();
  for (const entry of evaluations) {
    if (entry.configuration.presetVersion !== presetVersion) continue;
    if (entry.receipt.outcome.status !== 'completed') continue;
    if (!uniqueCompletedRuns.has(entry.receipt.runId)) {
      uniqueCompletedRuns.set(entry.receipt.runId, entry);
    }
  }

  const mappingByCase = new Map<string, EvaluationCasePullRequestMapping>();
  for (const row of mappings) {
    mappingByCase.set(`${row.evaluationRunId}:${row.caseId}`, row);
  }

  const prRows = new Map<
    string,
    {
      completedCases: number;
      truePositives: number;
      falsePositives: number;
      falseNegatives: number;
      clean: boolean;
      falseBlock: boolean;
    }
  >();
  const unmapped: Counts = {
    completedCases: 0,
    truePositives: 0,
    falsePositives: 0,
    falseNegatives: 0,
  };

  for (const [runId, entry] of uniqueCompletedRuns) {
    for (const c of entry.receipt.results) {
      const mapped = mappingByCase.get(`${runId}:${c.caseId}`);
      if (!mapped) {
        unmapped.completedCases += 1;
        unmapped.truePositives += c.truePositives;
        unmapped.falsePositives += c.falsePositives;
        unmapped.falseNegatives += c.falseNegatives;
        continue;
      }
      const prKey = `${runId}:${mapped.repository.trim().toLowerCase()}#${mapped.pullRequestNumber}`;
      const existing = prRows.get(prKey);
      if (existing) {
        existing.completedCases += 1;
        existing.truePositives += c.truePositives;
        existing.falsePositives += c.falsePositives;
        existing.falseNegatives += c.falseNegatives;
        existing.clean = existing.clean && c.clean;
        existing.falseBlock = existing.falseBlock || c.falseBlock;
      } else {
        prRows.set(prKey, {
          completedCases: 1,
          truePositives: c.truePositives,
          falsePositives: c.falsePositives,
          falseNegatives: c.falseNegatives,
          clean: c.clean,
          falseBlock: c.falseBlock,
        });
      }
    }
  }

  const buckets: Record<BucketName, ExpectedBucket> = {
    both: emptyExpectedBucket(),
    predictedOnly: emptyExpectedBucket(),
    expectedOnly: emptyExpectedBucket(),
    neither: emptyExpectedBucket(),
  };

  let cleanPullRequests = 0;
  let excludedPullRequests = 0;
  let falseBlockedPullRequests = 0;

  for (const pr of prRows.values()) {
    const hasPredicted = pr.truePositives + pr.falsePositives > 0;
    const hasExpected = pr.truePositives + pr.falseNegatives > 0;
    const name: BucketName = hasPredicted
      ? hasExpected
        ? 'both'
        : 'predictedOnly'
      : hasExpected
        ? 'expectedOnly'
        : 'neither';
    const bucket = buckets[name];
    bucket.pullRequests += 1;
    bucket.completedCases += pr.completedCases;
    bucket.truePositives += pr.truePositives;
    bucket.falsePositives += pr.falsePositives;
    bucket.falseNegatives += pr.falseNegatives;

    if (pr.clean) {
      cleanPullRequests += 1;
      if (pr.falseBlock) falseBlockedPullRequests += 1;
    } else {
      excludedPullRequests += 1;
    }
  }

  for (const bucket of Object.values(buckets)) {
    bucket.precisionDenominator = bucket.truePositives + bucket.falsePositives;
    bucket.recallDenominator = bucket.truePositives + bucket.falseNegatives;
    if (bucket.precisionDenominator > 0) {
      bucket.precision = bucket.truePositives / bucket.precisionDenominator;
    }
    if (bucket.recallDenominator > 0) {
      bucket.recall = bucket.truePositives / bucket.recallDenominator;
    }
  }

  return {
    buckets,
    unmapped,
    cleanPullRequests,
    excludedPullRequests,
    falseBlockedPullRequests,
  };
}

function rotate<T>(items: readonly T[], offset: number): T[] {
  if (items.length === 0) return [];
  const k = ((offset % items.length) + items.length) % items.length;
  return [...items.slice(k), ...items.slice(0, k)];
}

function assertGroupReconciles(
  group: PresetPrRateDenominatorsReport['groups'][number],
  grouped: ReturnType<typeof groupedReceiptReport>['groups'][number],
  cleanGroup: ReturnType<typeof cleanPrBlockingRatesReport>['groups'][number],
  expected: ExpectedPartition,
): void {
  expect(group.buckets).toEqual(expected.buckets);
  expect(group.unmapped).toEqual(expected.unmapped);

  const bucketList = BUCKETS.map((name) => group.buckets[name]);
  const totalPullRequests = bucketList.reduce((sum, b) => sum + b.pullRequests, 0);
  const completedCases =
    bucketList.reduce((sum, b) => sum + b.completedCases, 0) + group.unmapped.completedCases;
  const truePositives =
    bucketList.reduce((sum, b) => sum + b.truePositives, 0) + group.unmapped.truePositives;
  const falsePositives =
    bucketList.reduce((sum, b) => sum + b.falsePositives, 0) + group.unmapped.falsePositives;
  const falseNegatives =
    bucketList.reduce((sum, b) => sum + b.falseNegatives, 0) + group.unmapped.falseNegatives;
  const precisionDenominator =
    bucketList.reduce((sum, b) => sum + b.precisionDenominator, 0) +
    group.unmapped.truePositives +
    group.unmapped.falsePositives;
  const recallDenominator =
    bucketList.reduce((sum, b) => sum + b.recallDenominator, 0) +
    group.unmapped.truePositives +
    group.unmapped.falseNegatives;

  expect(totalPullRequests).toBe(group.pullRequests.length);
  expect(completedCases).toBe(grouped.completedCases);
  expect(group.metrics).toEqual(grouped.metrics);

  if (grouped.metrics === null) {
    expect(completedCases).toBe(0);
    expect(precisionDenominator).toBe(0);
    expect(recallDenominator).toBe(0);
  } else {
    expect(truePositives).toBe(grouped.metrics.truePositives);
    expect(falsePositives).toBe(grouped.metrics.falsePositives);
    expect(falseNegatives).toBe(grouped.metrics.falseNegatives);
    expect(precisionDenominator).toBe(
      grouped.metrics.truePositives + grouped.metrics.falsePositives,
    );
    expect(recallDenominator).toBe(grouped.metrics.truePositives + grouped.metrics.falseNegatives);
    expect(precisionDenominator > 0 ? truePositives / precisionDenominator : null).toBe(
      grouped.metrics.precision,
    );
    expect(recallDenominator > 0 ? truePositives / recallDenominator : null).toBe(
      grouped.metrics.recall,
    );
  }

  // Cross-check clean/excluded partition against cleanPrBlockingRatesReport.
  expect(cleanGroup.cleanPullRequestCoverage.distinctPullRequests).toBe(totalPullRequests);
  expect(cleanGroup.cleanPullRequestCoverage.unmappedCases).toBe(group.unmapped.completedCases);
  expect(cleanGroup.cleanPullRequests).toBe(expected.cleanPullRequests);
  expect(cleanGroup.excludedPullRequests).toBe(expected.excludedPullRequests);
  expect(cleanGroup.falseBlockedPullRequests).toBe(expected.falseBlockedPullRequests);
  expect(cleanGroup.cleanPullRequests).toBe(
    group.buckets.predictedOnly.pullRequests + group.buckets.neither.pullRequests,
  );
  expect(cleanGroup.excludedPullRequests).toBe(
    group.buckets.both.pullRequests + group.buckets.expectedOnly.pullRequests,
  );
  expect(cleanGroup.cleanPullRequests + cleanGroup.excludedPullRequests).toBe(totalPullRequests);
}

describe('preset bucket reconciliation matrix', () => {
  it('reconciles a mixed PR matrix with clean, missed, spurious, repeated, unmapped and versioned receipts', () => {
    // Run 1 (standard@1): covers all 4 buckets plus a PR with clean + missed + spurious cases.
    const run1 = makeRun(1, [
      // PR 1: mixed clean + missed + spurious => tp=0, fp=3, fn=2 => both (measured 0/0), excluded
      makeCase('r1-mix-clean', 0, 0, 0),
      makeCase('r1-mix-miss', 0, 0, 2),
      makeCase('r1-mix-spurious', 0, 3, 0, { blockingFalsePositives: 1 }),
      // PR 2: missed + false positive on one PR => tp=0, fp=2, fn=1 => both (measured 0/0), excluded
      makeCase('r1-mf-miss', 0, 0, 1),
      makeCase('r1-mf-fp', 0, 2, 0),
      // PR 3: true positive present => tp=2, fp=1, fn=1 => both, excluded
      makeCase('r1-hit', 2, 1, 1, { blockingTruePositives: 1 }),
      // PR 4: clean with spurious blocking finding => tp=0, fp=2, fn=0 => predictedOnly (0 / null), clean false-block
      makeCase('r1-clean-fp', 0, 2, 0, { blockingFalsePositives: 1 }),
      // PR 5: expected finding missed only => tp=0, fp=0, fn=3 => expectedOnly (null / 0), excluded
      makeCase('r1-miss-only', 0, 0, 3),
      // PR 6: clean with zero findings => tp=0, fp=0, fn=0 => neither (null / null), clean
      makeCase('r1-clean-quiet', 0, 0, 0),
      // Unmapped completed case (contributes to grouped metrics and unmapped only)
      makeCase('r1-unmapped', 1, 2, 4),
    ]);

    // Exact replay of run 1 must be counted once.
    const run1Replay: GroupedReceiptInput = {
      ...run1,
      receipt: { ...run1.receipt, replayed: true },
    };

    // Run 2 (standard@2): unequal preset version sharing the same corpus digest, partially mapped.
    const run2 = makeRun(
      2,
      [
        makeCase('r2-clean-quiet', 0, 0, 0),
        makeCase('r2-clean-fp', 0, 1, 0),
        makeCase('r2-unmapped-miss', 0, 0, 2),
      ],
      { presetVersion: '2' },
    );

    // Run 3 (standard@3): incomplete failed run with zero mapped PRs.
    const run3Failed = makeRun(3, [makeCase('r3-failed', 1, 1, 1)], {
      presetVersion: '3',
      status: 'failed',
    });

    const evaluations = [run1, run2, run1Replay, run3Failed];
    const mappings = [
      mapCase(run1, 'r1-mix-clean', 1, 'org/alpha'),
      mapCase(run1, 'r1-mix-miss', 1, ' ORG/Alpha '),
      mapCase(run1, 'r1-mix-spurious', 1, 'org/alpha'),
      mapCase(run1, 'r1-mf-miss', 2, 'org/alpha'),
      mapCase(run1, 'r1-mf-fp', 2, 'org/alpha'),
      mapCase(run1, 'r1-hit', 3, 'org/alpha'),
      mapCase(run1, 'r1-clean-fp', 4, 'org/alpha'),
      mapCase(run1, 'r1-miss-only', 5, 'org/alpha'),
      mapCase(run1, 'r1-clean-quiet', 6, 'org/alpha'),
      mapCase(run2, 'r2-clean-quiet', 1, 'org/alpha'),
      mapCase(run2, 'r2-clean-fp', 2, 'org/beta'),
    ];

    const report = presetPrRateDenominatorsReport({ evaluations, mappings });
    const grouped = groupedReceiptReport(evaluations);
    const cleanReport = cleanPrBlockingRatesReport({ evaluations, mappings });

    expect(report.groups).toHaveLength(3);
    expect(grouped.groups).toHaveLength(3);
    expect(cleanReport.groups).toHaveLength(3);

    for (let i = 0; i < report.groups.length; i++) {
      const group = report.groups[i]!;
      const expected = deriveExpectedPartition(
        evaluations,
        mappings,
        group.configuration.presetVersion,
      );
      assertGroupReconciles(group, grouped.groups[i]!, cleanReport.groups[i]!, expected);
    }

    // Explicit sanity checks for standard@1 bucket values.
    const v1 = report.groups.find((g) => g.configuration.presetVersion === '1')!;
    expect(v1.completedRuns).toBe(1);
    expect(v1.completedCases).toBe(10);
    expect(v1.buckets.both).toEqual({
      pullRequests: 3,
      completedCases: 6,
      truePositives: 2,
      falsePositives: 6,
      falseNegatives: 4,
      precisionDenominator: 8,
      recallDenominator: 6,
      precision: 2 / 8,
      recall: 2 / 6,
    });
    expect(v1.buckets.predictedOnly).toMatchObject({
      pullRequests: 1,
      precision: 0,
      recall: null,
    });
    expect(v1.buckets.expectedOnly).toMatchObject({
      pullRequests: 1,
      precision: null,
      recall: 0,
    });
    expect(v1.buckets.neither).toMatchObject({
      pullRequests: 1,
      precision: null,
      recall: null,
    });
    expect(v1.unmapped).toEqual({
      completedCases: 1,
      truePositives: 1,
      falsePositives: 2,
      falseNegatives: 4,
    });

    // Mixed PR with a missed expected finding and a false-blocking finding is excluded from clean PRs.
    const v1Clean = cleanReport.groups.find((g) => g.configuration.presetVersion === '1')!;
    expect(v1Clean.cleanPullRequests).toBe(2);
    expect(v1Clean.excludedPullRequests).toBe(4);
    expect(v1Clean.falseBlockedPullRequests).toBe(1);
    expect(v1Clean.cleanPullRequestFalseBlockRateStatus).toBe('not_measured');
    expect(v1Clean.cleanPullRequestFalseBlockRate).toBeNull();

    // standard@2 has two clean PRs and one unmapped miss.
    const v2 = report.groups.find((g) => g.configuration.presetVersion === '2')!;
    expect(v2.buckets.both.pullRequests).toBe(0);
    expect(v2.buckets.expectedOnly.pullRequests).toBe(0);
    expect(v2.buckets.predictedOnly).toMatchObject({
      pullRequests: 1,
      falsePositives: 1,
      precision: 0,
      recall: null,
    });
    expect(v2.buckets.neither).toMatchObject({
      pullRequests: 1,
      precision: null,
      recall: null,
    });
    expect(v2.unmapped).toEqual({
      completedCases: 1,
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 2,
    });

    // standard@3 is failed/incomplete with null metrics and empty buckets.
    const v3 = report.groups.find((g) => g.configuration.presetVersion === '3')!;
    expect(v3.metrics).toBeNull();
    expect(v3.incompleteRuns).toEqual([{ runId: run3Failed.receipt.runId, status: 'failed' }]);
    for (const name of BUCKETS) {
      expect(v3.buckets[name].pullRequests).toBe(0);
    }

    // Permutation invariance across reversed and rotated evaluation/mapping orders.
    const permutations = [
      { evaluations: evaluations.toReversed(), mappings: mappings.toReversed() },
      { evaluations: rotate(evaluations, 1), mappings: rotate(mappings, 3) },
      { evaluations: rotate(evaluations, 2).toReversed(), mappings: rotate(mappings, 5) },
    ];
    for (const perm of permutations) {
      expect(presetPrRateDenominatorsReport(perm)).toEqual(report);
      expect(groupedReceiptReport(perm.evaluations)).toEqual(grouped);
      expect(cleanPrBlockingRatesReport(perm)).toEqual(cleanReport);
    }
  });

  it('distinguishes measured zero ratios from missing ratios across single- and multi-case PRs', () => {
    const cases: Array<{
      name: string;
      rows: EvaluationCaseResult[];
      expectedBucket: BucketName;
      expectedPrecision: number | null;
      expectedRecall: number | null;
      expectedClean: boolean;
    }> = [
      {
        name: 'clean with zero findings',
        rows: [makeCase('q', 0, 0, 0)],
        expectedBucket: 'neither',
        expectedPrecision: null,
        expectedRecall: null,
        expectedClean: true,
      },
      {
        name: 'clean with spurious finding',
        rows: [makeCase('fp', 0, 1, 0)],
        expectedBucket: 'predictedOnly',
        expectedPrecision: 0,
        expectedRecall: null,
        expectedClean: true,
      },
      {
        name: 'expected finding missed only',
        rows: [makeCase('fn', 0, 0, 2)],
        expectedBucket: 'expectedOnly',
        expectedPrecision: null,
        expectedRecall: 0,
        expectedClean: false,
      },
      {
        name: 'missed case and false positive on one PR',
        rows: [makeCase('fn', 0, 0, 1), makeCase('fp', 0, 1, 0)],
        expectedBucket: 'both',
        expectedPrecision: 0,
        expectedRecall: 0,
        expectedClean: false,
      },
      {
        name: 'clean plus missed plus spurious on one PR',
        rows: [makeCase('c', 0, 0, 0), makeCase('fn', 0, 0, 1), makeCase('fp', 0, 2, 0)],
        expectedBucket: 'both',
        expectedPrecision: 0,
        expectedRecall: 0,
        expectedClean: false,
      },
      {
        name: 'true positive with missed and spurious findings',
        rows: [makeCase('tp', 1, 0, 0), makeCase('fp', 0, 1, 0), makeCase('fn', 0, 0, 3)],
        expectedBucket: 'both',
        expectedPrecision: 0.5,
        expectedRecall: 0.25,
        expectedClean: false,
      },
    ];

    for (const scenario of cases) {
      const evaluation = makeRun(1, scenario.rows);
      const evaluations = [evaluation];
      const mappings = scenario.rows.map((row) => mapCase(evaluation, row.caseId, 10));
      const report = presetPrRateDenominatorsReport({ evaluations, mappings });
      const grouped = groupedReceiptReport(evaluations);
      const cleanReport = cleanPrBlockingRatesReport({ evaluations, mappings });
      const group = report.groups[0]!;
      const expected = deriveExpectedPartition(evaluations, mappings, '1');

      assertGroupReconciles(group, grouped.groups[0]!, cleanReport.groups[0]!, expected);
      expect(group.buckets[scenario.expectedBucket].pullRequests, scenario.name).toBe(1);
      expect(group.buckets[scenario.expectedBucket].precision, scenario.name).toBe(
        scenario.expectedPrecision,
      );
      expect(group.buckets[scenario.expectedBucket].recall, scenario.name).toBe(
        scenario.expectedRecall,
      );
      expect(cleanReport.groups[0]!.cleanPullRequests, scenario.name).toBe(
        scenario.expectedClean ? 1 : 0,
      );
      expect(cleanReport.groups[0]!.excludedPullRequests, scenario.name).toBe(
        scenario.expectedClean ? 0 : 1,
      );
      expect(cleanReport.groups[0]!.cleanPullRequestCoverage.complete, scenario.name).toBe(true);
    }
  });
});
