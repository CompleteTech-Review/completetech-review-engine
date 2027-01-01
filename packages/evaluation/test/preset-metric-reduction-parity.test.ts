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

const corpusAlpha = hash('corpus-alpha');
const corpusBeta = hash('corpus-beta');
const corpusGamma = hash('corpus-gamma');

const baseConfig: Config = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer-alpha',
  agentVersion: '1.0.0',
  preset: 'standard',
  presetVersion: '1.0.0',
  model: 'model-x',
  modelVersion: '1.0.0',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

const modelV2Config: Config = { ...baseConfig, modelVersion: '2.0.0' };
const modelV3Config: Config = { ...baseConfig, modelVersion: '3.0.0' };

function caseResult(
  caseId: string,
  counts: {
    truePositives: number;
    falsePositives: number;
    falseNegatives: number;
    blockingTruePositives: number;
    blockingFalsePositives: number;
    falseBlock: boolean;
    inlineComments: number;
  },
): EvaluationCaseResult {
  const expectedFindings = counts.truePositives + counts.falseNegatives;
  const actualFindings = counts.truePositives + counts.falsePositives;
  return {
    caseId,
    caseDigest: hash(`case:${caseId}`),
    headDigest: hash(`head:${caseId}`),
    resultDigest: hash(`result:${caseId}`),
    status: 'completed',
    truePositives: counts.truePositives,
    falsePositives: counts.falsePositives,
    falseNegatives: counts.falseNegatives,
    blockingTruePositives: counts.blockingTruePositives,
    blockingFalsePositives: counts.blockingFalsePositives,
    expectedFindings,
    actualFindings,
    clean: expectedFindings === 0,
    falseBlock: counts.falseBlock,
    inlineComments: counts.inlineComments,
    elapsedMs: 10,
    inputTokens: 1,
    outputTokens: 1,
  };
}

function makeReceipt(
  id: number,
  corpusDigest: string,
  configuration: Config,
  results: EvaluationCaseResult[],
  status: 'completed' | 'failed' | 'timed_out' | 'cancelled' = 'completed',
): EvaluationReceipt {
  const ordered = [...results].sort((a, b) =>
    a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
  );
  const outcome =
    status === 'completed'
      ? { status: 'completed' as const, metrics: aggregateEvaluationScores(ordered) }
      : { status, metrics: null };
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
    results: ordered,
    evidenceDigest: evaluationDocumentDigest({ outcome, results: ordered }),
    replayed: false,
  };
}

const entry = (receipt: EvaluationReceipt): GroupedReceiptInput => ({
  receipt,
  configuration: receipt.configuration as Config,
});

const runReport = (evaluations: readonly GroupedReceiptInput[]) =>
  combinedPresetMetricsReport({
    evaluations,
    mappings: [],
    observations: [],
    admissions: [],
    publications: [],
    asOfMs: 0,
    deadlineMs: 0,
  });

const mean = (values: readonly number[]) =>
  values.reduce((total, value) => total + value, 0) / values.length;

function rotate<T>(items: readonly T[], offset: number): T[] {
  return items.map((_, index) => items[(index + offset) % items.length]!);
}

describe('preset metric reduction parity', () => {
  // Group A (corpusAlpha, modelVersion 1.0.0): three completed runs with unequal
  // prediction counts, clean-case counts, and labelled-positive counts.
  const runA1 = makeReceipt(1, corpusAlpha, baseConfig, [
    caseResult('a1-pos', {
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      blockingTruePositives: 1,
      blockingFalsePositives: 0,
      falseBlock: false,
      inlineComments: 1,
    }),
  ]);
  // Run A1: tp=1 fp=0 fn=0 | btp=1 bfp=0 | clean=0 fb=0 | inline=1
  // Per-run: precision=1, recall=1, blockingPrecision=1, falseBlockRate=null, inline/pr=1

  const runA2 = makeReceipt(2, corpusAlpha, baseConfig, [
    caseResult('a2-pos', {
      truePositives: 1,
      falsePositives: 2,
      falseNegatives: 3,
      blockingTruePositives: 0,
      blockingFalsePositives: 2,
      falseBlock: false,
      inlineComments: 3,
    }),
    caseResult('a2-clean-fb', {
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 0,
      blockingTruePositives: 0,
      blockingFalsePositives: 1,
      falseBlock: true,
      inlineComments: 1,
    }),
    caseResult('a2-clean-ok-1', {
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      blockingTruePositives: 0,
      blockingFalsePositives: 0,
      falseBlock: false,
      inlineComments: 0,
    }),
    caseResult('a2-clean-ok-2', {
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      blockingTruePositives: 0,
      blockingFalsePositives: 0,
      falseBlock: false,
      inlineComments: 0,
    }),
  ]);
  // Run A2: tp=1 fp=3 fn=3 | btp=0 bfp=3 | clean=3 fb=1 | inline=4
  // Per-run: precision=1/4, recall=1/4, blockingPrecision=0, falseBlockRate=1/3, inline/pr=1

  const runA3 = makeReceipt(3, corpusAlpha, baseConfig, [
    caseResult('a3-pos', {
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 1,
      blockingTruePositives: 1,
      blockingFalsePositives: 0,
      falseBlock: false,
      inlineComments: 2,
    }),
    caseResult('a3-clean-fb', {
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 0,
      blockingTruePositives: 0,
      blockingFalsePositives: 1,
      falseBlock: true,
      inlineComments: 1,
    }),
  ]);
  // Run A3: tp=2 fp=1 fn=1 | btp=1 bfp=1 | clean=1 fb=1 | inline=3
  // Per-run: precision=2/3, recall=2/3, blockingPrecision=1/2, falseBlockRate=1, inline/pr=3/2

  // Incomplete runs sharing Group A's exact corpus and pinned configuration.
  // Their large counts must never enter pooled numerators or denominators.
  const runAFailed = makeReceipt(
    4,
    corpusAlpha,
    baseConfig,
    [
      caseResult('a-failed-pos', {
        truePositives: 5,
        falsePositives: 5,
        falseNegatives: 5,
        blockingTruePositives: 5,
        blockingFalsePositives: 5,
        falseBlock: false,
        inlineComments: 10,
      }),
    ],
    'failed',
  );
  const runATimedOut = makeReceipt(
    5,
    corpusAlpha,
    baseConfig,
    [
      caseResult('a-timeout-clean', {
        truePositives: 0,
        falsePositives: 2,
        falseNegatives: 0,
        blockingTruePositives: 0,
        blockingFalsePositives: 2,
        falseBlock: true,
        inlineComments: 2,
      }),
    ],
    'timed_out',
  );

  // Group B: same corpus and matching labels (caseId 'a1-pos'), second model version.
  const runB1 = makeReceipt(6, corpusAlpha, modelV2Config, [
    caseResult('a1-pos', {
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      blockingTruePositives: 1,
      blockingFalsePositives: 0,
      falseBlock: false,
      inlineComments: 1,
    }),
  ]);

  // Group C: different corpus, same configuration as Group A, matching label 'a1-pos'.
  // Empty prediction, blocking, and clean denominators; non-empty labelled positives.
  const runC1 = makeReceipt(7, corpusBeta, baseConfig, [
    caseResult('a1-pos', {
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 2,
      blockingTruePositives: 0,
      blockingFalsePositives: 0,
      falseBlock: false,
      inlineComments: 0,
    }),
  ]);

  // Group D: different corpus, same configuration as Group A, matching label 'a2-clean-ok-1'.
  // Empty prediction, blocking, and labelled-positive denominators; non-empty clean denominator.
  const runD1 = makeReceipt(8, corpusGamma, baseConfig, [
    caseResult('a2-clean-ok-1', {
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      blockingTruePositives: 0,
      blockingFalsePositives: 0,
      falseBlock: false,
      inlineComments: 0,
    }),
  ]);

  // Group E: incomplete-only group under a third model version.
  const runECancelled = makeReceipt(
    9,
    corpusAlpha,
    modelV3Config,
    [
      caseResult('a1-pos', {
        truePositives: 3,
        falsePositives: 1,
        falseNegatives: 0,
        blockingTruePositives: 2,
        blockingFalsePositives: 1,
        falseBlock: false,
        inlineComments: 4,
      }),
    ],
    'cancelled',
  );

  const allEvaluations = [
    entry(runA1),
    entry(runA2),
    entry(runA3),
    entry(runAFailed),
    entry(runATimedOut),
    entry(runB1),
    entry(runC1),
    entry(runD1),
    entry(runECancelled),
  ];

  const findGroup = (
    report: ReturnType<typeof runReport>,
    corpusDigest: string,
    modelVersion: string,
  ) =>
    report.groups.find(
      (group) =>
        group.corpusDigest === corpusDigest && group.configuration.modelVersion === modelVersion,
    );

  it('matches hand-counted pooled metrics and diverges from unweighted run averages', () => {
    const report = runReport(allEvaluations);
    const groupA = findGroup(report, corpusAlpha, '1.0.0');

    expect(report.groups).toHaveLength(5);
    expect(groupA).toBeDefined();
    expect(groupA).toMatchObject({
      corpusDigest: corpusAlpha,
      configuration: baseConfig,
      configurationDigests: [evaluationDocumentDigest(baseConfig)],
      completedRuns: 3,
      completedCases: 7,
      incompleteRuns: [
        { runId: runAFailed.runId, status: 'failed' },
        { runId: runATimedOut.runId, status: 'timed_out' },
      ],
      metrics: {
        truePositives: 4,
        falsePositives: 4,
        falseNegatives: 4,
        precision: 0.5,
        recall: 0.5,
        blockingTruePositives: 2,
        blockingFalsePositives: 4,
        blockingPrecision: 2 / 6,
        cleanCases: 4,
        falseBlocks: 2,
        falseBlockRate: 0.5,
        inlineCommentsPerPr: 8 / 7,
      },
    });

    // Confirm this fixture distinguishes pooled ratios from averaging per-run percentages.
    const runMetrics = [runA1, runA2, runA3].map((r) => {
      if (r.outcome.status !== 'completed' || !r.outcome.metrics)
        throw new Error('expected completed run');
      return r.outcome.metrics;
    });
    expect(groupA!.metrics!.precision).not.toBeCloseTo(
      mean(runMetrics.map((m) => m.precision!)),
      6,
    );
    expect(groupA!.metrics!.recall).not.toBeCloseTo(mean(runMetrics.map((m) => m.recall!)), 6);
    expect(groupA!.metrics!.blockingPrecision).not.toBeCloseTo(
      mean(runMetrics.map((m) => m.blockingPrecision!)),
      6,
    );
    expect(groupA!.metrics!.falseBlockRate).not.toBeCloseTo(
      mean(runMetrics.flatMap((m) => (m.falseBlockRate === null ? [] : [m.falseBlockRate]))),
      6,
    );
    expect(groupA!.metrics!.inlineCommentsPerPr).not.toBeCloseTo(
      mean(runMetrics.map((m) => m.inlineCommentsPerPr)),
      6,
    );
  });

  it('isolates model versions and corpora with matching labels and handles empty denominators and incomplete-only groups', () => {
    const report = runReport(allEvaluations);

    const groupB = findGroup(report, corpusAlpha, '2.0.0');
    expect(groupB).toMatchObject({
      corpusDigest: corpusAlpha,
      configuration: modelV2Config,
      configurationDigests: [evaluationDocumentDigest(modelV2Config)],
      completedRuns: 1,
      completedCases: 1,
      incompleteRuns: [],
      metrics: {
        truePositives: 1,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
        blockingTruePositives: 1,
        blockingFalsePositives: 0,
        blockingPrecision: 1,
        cleanCases: 0,
        falseBlocks: 0,
        falseBlockRate: null,
        inlineCommentsPerPr: 1,
      },
    });

    const groupC = findGroup(report, corpusBeta, '1.0.0');
    expect(groupC).toMatchObject({
      corpusDigest: corpusBeta,
      configuration: baseConfig,
      configurationDigests: [evaluationDocumentDigest(baseConfig)],
      completedRuns: 1,
      completedCases: 1,
      incompleteRuns: [],
      metrics: {
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 2,
        precision: null,
        recall: 0,
        blockingTruePositives: 0,
        blockingFalsePositives: 0,
        blockingPrecision: null,
        cleanCases: 0,
        falseBlocks: 0,
        falseBlockRate: null,
        inlineCommentsPerPr: 0,
      },
    });

    const groupD = findGroup(report, corpusGamma, '1.0.0');
    expect(groupD).toMatchObject({
      corpusDigest: corpusGamma,
      configuration: baseConfig,
      configurationDigests: [evaluationDocumentDigest(baseConfig)],
      completedRuns: 1,
      completedCases: 1,
      incompleteRuns: [],
      metrics: {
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
      },
    });

    const groupE = findGroup(report, corpusAlpha, '3.0.0');
    expect(groupE).toMatchObject({
      corpusDigest: corpusAlpha,
      configuration: modelV3Config,
      configurationDigests: [evaluationDocumentDigest(modelV3Config)],
      completedRuns: 0,
      completedCases: 0,
      incompleteRuns: [{ runId: runECancelled.runId, status: 'cancelled' }],
      metrics: null,
    });
  });

  it('assigns every observation to the same exact group across input permutations', () => {
    const baseline = runReport(allEvaluations);
    const permutations = [
      [...allEvaluations].reverse(),
      rotate(allEvaluations, 3),
      rotate(allEvaluations, 5).reverse(),
      [
        entry(runATimedOut),
        entry(runD1),
        entry(runA3),
        entry(runECancelled),
        entry(runB1),
        entry(runA1),
        entry(runC1),
        entry(runAFailed),
        entry(runA2),
      ],
    ];

    for (const permutation of permutations) {
      const result = runReport(permutation);
      expect(result).toEqual(baseline);
      expect(
        result.groups.map((group) => [group.corpusDigest, group.configuration.modelVersion]),
      ).toEqual(
        baseline.groups.map((group) => [group.corpusDigest, group.configuration.modelVersion]),
      );
    }
  });
});
