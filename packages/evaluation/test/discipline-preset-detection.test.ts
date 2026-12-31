import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import type { DisciplineReceiptsInput } from '../src/discipline-receipts.js';
import { disciplinePresetDetection } from '../src/discipline-preset-detection.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const digest = (value: unknown) => evaluationDocumentDigest(value);
const corpusA = { id: 'review-corpus', revision: 'v1', digest: digest('corpus-a') };
const corpusB = { id: 'review-corpus', revision: 'v2', digest: digest('corpus-b') };

const baseConfig: RecordedConfiguration = {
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

function caseResult(
  caseId: string,
  counts: {
    truePositives?: number;
    falsePositives?: number;
    falseNegatives?: number;
    blockingTruePositives?: number;
    blockingFalsePositives?: number;
    falseBlock?: boolean;
  } = {},
): EvaluationCaseResult {
  const truePositives = counts.truePositives ?? 0;
  const falsePositives = counts.falsePositives ?? 0;
  const falseNegatives = counts.falseNegatives ?? 0;
  const expectedFindings = truePositives + falseNegatives;
  const actualFindings = truePositives + falsePositives;
  const clean = expectedFindings === 0;
  const falseBlock = counts.falseBlock ?? false;
  return {
    caseId,
    caseDigest: digest(caseId),
    headDigest: digest('head'),
    resultDigest: digest(
      `${caseId}-${truePositives}-${falsePositives}-${falseNegatives}-${falseBlock}`,
    ),
    status: 'completed',
    truePositives,
    falsePositives,
    falseNegatives,
    blockingTruePositives: counts.blockingTruePositives ?? 0,
    blockingFalsePositives: counts.blockingFalsePositives ?? 0,
    expectedFindings,
    actualFindings,
    clean,
    falseBlock,
    inlineComments: actualFindings,
    elapsedMs: 1,
    inputTokens: 0,
    outputTokens: 0,
  };
}

function makeReceipt(
  id: string,
  results: EvaluationCaseResult[],
  options: {
    complete?: boolean;
    config?: RecordedConfiguration;
    corpusDigest?: string;
    replayed?: boolean;
  } = {},
): EvaluationReceipt {
  const config = options.config ?? baseConfig;
  const ordered = [...results].sort((a, b) => a.caseId.localeCompare(b.caseId));
  const complete = options.complete ?? true;
  const outcome = {
    status: complete ? ('completed' as const) : ('failed' as const),
    metrics: complete ? aggregateEvaluationScores(ordered) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${id.padStart(12, '0')}`,
    corpusDigest: options.corpusDigest ?? corpusA.digest,
    configurationDigest: digest(config),
    configuration: config,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: digest('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results: ordered,
    evidenceDigest: digest({ outcome, results: ordered }),
    replayed: options.replayed ?? false,
  };
}

function batch(
  corpus: DisciplineReceiptsInput['corpus'],
  assignments: DisciplineReceiptsInput['assignments'],
  ...runs: EvaluationReceipt[]
): DisciplineReceiptsInput {
  return {
    corpus,
    assignments,
    runs: runs.map((receipt) => ({
      receipt,
      configuration: receipt.configuration as RecordedConfiguration,
    })),
  };
}

describe('discipline preset detection', () => {
  it('pools true positives, false positives and misses across unequal groups instead of averaging run rates', () => {
    const assignments = [
      { caseId: 'api-1', discipline: 'api' },
      { caseId: 'web-1', discipline: 'web' },
    ];
    // Run 1: api has 1 TP, 0 FP, 0 FN (precision 1.0, recall 1.0).
    //        web has 2 TP, 2 FP, 6 FN (precision 0.5, recall 0.25).
    const run1 = makeReceipt('1', [
      caseResult('api-1', { truePositives: 1, falsePositives: 0, falseNegatives: 0 }),
      caseResult('web-1', { truePositives: 2, falsePositives: 2, falseNegatives: 6 }),
    ]);
    // Run 2: api has 1 TP, 8 FP, 4 FN (precision 1/9, recall 0.2).
    //        web has 0 TP, 0 FP, 0 FN (empty denominators).
    const run2 = makeReceipt('2', [
      caseResult('api-1', { truePositives: 1, falsePositives: 8, falseNegatives: 4 }),
      caseResult('web-1', { truePositives: 0, falsePositives: 0, falseNegatives: 0 }),
    ]);

    const report = disciplinePresetDetection([batch(corpusA, assignments, run1, run2)]);
    expect(report.groups).toHaveLength(1);
    const [group] = report.groups;
    expect(group?.completedRuns).toBe(2);
    expect(group?.completedRunIds).toEqual([run1.runId, run2.runId]);
    // api pooled: TP=2, FP=8, FN=4 -> precision=2/10=0.2 (NOT (1 + 1/9)/2), recall=2/6=1/3 (NOT (1 + 0.2)/2=0.6)
    // web pooled: TP=2, FP=2, FN=6 -> precision=2/4=0.5, recall=2/8=0.25
    expect(group?.disciplines).toEqual([
      {
        discipline: 'api',
        truePositives: 2,
        falsePositives: 8,
        falseNegatives: 4,
        precisionDenominator: 10,
        recallDenominator: 6,
        precision: 0.2,
        recall: 2 / 6,
      },
      {
        discipline: 'web',
        truePositives: 2,
        falsePositives: 2,
        falseNegatives: 6,
        precisionDenominator: 4,
        recallDenominator: 8,
        precision: 0.5,
        recall: 0.25,
      },
    ]);
    expect(group?.incompleteRuns).toEqual([]);
  });

  it('counts advisory noise on a clean case in the precision denominator without affecting recall', () => {
    const assignments = [{ caseId: 'api-clean', discipline: 'api' }];
    const run = makeReceipt('3', [
      caseResult('api-clean', {
        truePositives: 0,
        falsePositives: 2,
        falseNegatives: 0,
        blockingFalsePositives: 0,
        falseBlock: false,
      }),
    ]);

    const report = disciplinePresetDetection([batch(corpusA, assignments, run)]);
    expect(report.groups[0]?.disciplines).toEqual([
      {
        discipline: 'api',
        truePositives: 0,
        falsePositives: 2,
        falseNegatives: 0,
        precisionDenominator: 2,
        recallDenominator: 0,
        precision: 0,
        recall: null,
      },
    ]);
  });

  it('returns null for empty precision and recall denominators while preserving both denominators', () => {
    const assignments = [
      { caseId: 'silent-clean', discipline: 'clean' },
      { caseId: 'missed-only', discipline: 'missed' },
    ];
    const run = makeReceipt('4', [
      caseResult('silent-clean', { truePositives: 0, falsePositives: 0, falseNegatives: 0 }),
      caseResult('missed-only', { truePositives: 0, falsePositives: 0, falseNegatives: 3 }),
    ]);

    const report = disciplinePresetDetection([batch(corpusA, assignments, run)]);
    expect(report.groups[0]?.disciplines).toEqual([
      {
        discipline: 'clean',
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: 0,
        recallDenominator: 0,
        precision: null,
        recall: null,
      },
      {
        discipline: 'missed',
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 3,
        precisionDenominator: 0,
        recallDenominator: 3,
        precision: null,
        recall: 0,
      },
    ]);
  });

  it('deduplicates identical replays within a batch and across batches', () => {
    const assignments = [{ caseId: 'api-1', discipline: 'api' }];
    const run = makeReceipt('5', [
      caseResult('api-1', { truePositives: 3, falsePositives: 1, falseNegatives: 1 }),
    ]);
    const replay = { ...run, replayed: true };

    const within = disciplinePresetDetection([batch(corpusA, assignments, run, replay)]);
    const across = disciplinePresetDetection([
      batch(corpusA, assignments, run),
      batch(corpusA, [...assignments], replay),
    ]);

    expect(within).toEqual(across);
    expect(within.groups[0]?.completedRuns).toBe(1);
    expect(within.groups[0]?.disciplines).toEqual([
      {
        discipline: 'api',
        truePositives: 3,
        falsePositives: 1,
        falseNegatives: 1,
        precisionDenominator: 4,
        recallDenominator: 4,
        precision: 0.75,
        recall: 0.75,
      },
    ]);
  });

  it('rejects conflicting run IDs within a batch and across batches', () => {
    const assignments = [{ caseId: 'api-1', discipline: 'api' }];
    const original = makeReceipt('6', [
      caseResult('api-1', { truePositives: 1, falsePositives: 0, falseNegatives: 0 }),
    ]);
    const conflicting = makeReceipt('6', [
      caseResult('api-1', { truePositives: 0, falsePositives: 1, falseNegatives: 0 }),
    ]);

    expect(() =>
      disciplinePresetDetection([batch(corpusA, assignments, original, conflicting)]),
    ).toThrow();
    expect(() =>
      disciplinePresetDetection([
        batch(corpusA, assignments, original),
        batch(corpusA, assignments, conflicting),
      ]),
    ).toThrow();
  });

  it('rejects conflicting discipline assignments for the same corpus identity across batches', () => {
    const assignmentsApi = [{ caseId: 'case-1', discipline: 'api' }];
    const assignmentsWeb = [{ caseId: 'case-1', discipline: 'web' }];
    const run1 = makeReceipt('7', [
      caseResult('case-1', { truePositives: 1, falsePositives: 0, falseNegatives: 0 }),
    ]);
    const run2 = makeReceipt('8', [
      caseResult('case-1', { truePositives: 1, falsePositives: 0, falseNegatives: 0 }),
    ]);

    expect(() =>
      disciplinePresetDetection([
        batch(corpusA, assignmentsApi, run1),
        batch(corpusA, assignmentsWeb, run2),
      ]),
    ).toThrow();
  });

  it('produces identical output under input permutations', () => {
    const assignmentsForward = [
      { caseId: 'api-1', discipline: 'api' },
      { caseId: 'web-1', discipline: 'web' },
    ];
    const assignmentsReversed = [...assignmentsForward].reverse();
    const runA = makeReceipt('9', [
      caseResult('api-1', { truePositives: 1, falsePositives: 1, falseNegatives: 0 }),
      caseResult('web-1', { truePositives: 2, falsePositives: 0, falseNegatives: 1 }),
    ]);
    const runB = makeReceipt('10', [
      caseResult('api-1', { truePositives: 2, falsePositives: 0, falseNegatives: 2 }),
      caseResult('web-1', { truePositives: 0, falsePositives: 1, falseNegatives: 0 }),
    ]);
    const runC = makeReceipt(
      '11',
      [
        caseResult('api-1', { truePositives: 0, falsePositives: 0, falseNegatives: 1 }),
        caseResult('web-1', { truePositives: 1, falsePositives: 0, falseNegatives: 0 }),
      ],
      { corpusDigest: corpusB.digest },
    );

    const forward = disciplinePresetDetection([
      batch(corpusA, assignmentsForward, runA, runB),
      batch(corpusB, assignmentsForward, runC),
    ]);
    const permuted = disciplinePresetDetection([
      batch(corpusB, assignmentsReversed, runC),
      batch(corpusA, assignmentsReversed, runB, runA),
    ]);

    expect(forward).toEqual(permuted);
  });

  it('keeps changed model revisions in separate groups', () => {
    const assignments = [{ caseId: 'api-1', discipline: 'api' }];
    const modelV1: RecordedConfiguration = {
      ...baseConfig,
      model: 'model',
      modelVersion: '1',
    };
    const modelV2: RecordedConfiguration = {
      ...baseConfig,
      model: 'model',
      modelVersion: '2',
    };
    const runV1 = makeReceipt(
      '12',
      [caseResult('api-1', { truePositives: 1, falsePositives: 1, falseNegatives: 0 })],
      { config: modelV1 },
    );
    const runV2 = makeReceipt(
      '13',
      [caseResult('api-1', { truePositives: 2, falsePositives: 0, falseNegatives: 0 })],
      { config: modelV2 },
    );

    const report = disciplinePresetDetection([batch(corpusA, assignments, runV1, runV2)]);
    expect(report.groups).toHaveLength(2);
    expect(
      report.groups.map((entry) => ({
        model: entry.group.model,
        modelVersion: entry.group.modelVersion,
        disciplines: entry.disciplines,
      })),
    ).toEqual([
      {
        model: 'model',
        modelVersion: '1',
        disciplines: [
          {
            discipline: 'api',
            truePositives: 1,
            falsePositives: 1,
            falseNegatives: 0,
            precisionDenominator: 2,
            recallDenominator: 1,
            precision: 0.5,
            recall: 1,
          },
        ],
      },
      {
        model: 'model',
        modelVersion: '2',
        disciplines: [
          {
            discipline: 'api',
            truePositives: 2,
            falsePositives: 0,
            falseNegatives: 0,
            precisionDenominator: 2,
            recallDenominator: 2,
            precision: 1,
            recall: 1,
          },
        ],
      },
    ]);
  });

  it('keeps distinct corpus identities separate and preserves incomplete runs outside totals', () => {
    const assignments = [{ caseId: 'api-1', discipline: 'api' }];
    const completedA = makeReceipt(
      '14',
      [caseResult('api-1', { truePositives: 1, falsePositives: 0, falseNegatives: 1 })],
      { corpusDigest: corpusA.digest },
    );
    const incompleteA = makeReceipt(
      '15',
      [caseResult('api-1', { truePositives: 0, falsePositives: 5, falseNegatives: 5 })],
      { complete: false, corpusDigest: corpusA.digest },
    );
    const incompleteB = makeReceipt(
      '16',
      [caseResult('api-1', { truePositives: 0, falsePositives: 1, falseNegatives: 1 })],
      { complete: false, corpusDigest: corpusB.digest },
    );

    const report = disciplinePresetDetection([
      batch(corpusA, assignments, completedA, incompleteA),
      batch(corpusB, assignments, incompleteB),
    ]);

    expect(report.groups).toHaveLength(2);
    expect(report.groups[0]).toEqual(
      expect.objectContaining({
        corpus: corpusA,
        completedRuns: 1,
        completedRunIds: [completedA.runId],
        disciplines: [
          {
            discipline: 'api',
            truePositives: 1,
            falsePositives: 0,
            falseNegatives: 1,
            precisionDenominator: 1,
            recallDenominator: 2,
            precision: 1,
            recall: 0.5,
          },
        ],
        incompleteRuns: [{ runId: incompleteA.runId, status: 'failed', configuration: baseConfig }],
      }),
    );
    expect(report.groups[1]).toEqual(
      expect.objectContaining({
        corpus: corpusB,
        completedRuns: 0,
        completedRunIds: [],
        disciplines: [],
        incompleteRuns: [{ runId: incompleteB.runId, status: 'failed', configuration: baseConfig }],
      }),
    );
  });

  it('rejects non-array input without returning partial output', () => {
    expect(() =>
      disciplinePresetDetection(null as unknown as readonly DisciplineReceiptsInput[]),
    ).toThrow();
    expect(disciplinePresetDetection([])).toEqual({ version: 1, groups: [] });
  });
});
