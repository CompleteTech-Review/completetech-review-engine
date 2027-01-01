import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
  type EvaluationConfiguration,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { receiptRegressionCaseContributions } from '../src/regression-case-contributions.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const configuration: RecordedConfiguration = {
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

function result(
  id: string,
  tp: number,
  fp: number,
  fn: number,
  head = 'head',
): EvaluationCaseResult {
  return {
    caseId: id,
    caseDigest: hash(id),
    headDigest: hash(head),
    resultDigest: hash(`${id}-${tp}-${fp}-${fn}`),
    status: 'completed',
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    blockingTruePositives: tp,
    blockingFalsePositives: fp,
    expectedFindings: tp + fn,
    actualFindings: tp + fp,
    clean: tp + fn === 0,
    falseBlock: tp + fn === 0 && fp > 0,
    inlineComments: tp + fp,
    elapsedMs: 10,
    inputTokens: 2,
    outputTokens: 1,
  };
}

function receipt(id: string, rows: EvaluationCaseResult[], complete = true): EvaluationReceipt {
  const ordered = [...rows].sort((a, b) =>
    a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
  );
  const outcome = {
    status: complete ? ('completed' as const) : ('failed' as const),
    metrics: complete ? aggregateEvaluationScores(ordered) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${id.padStart(12, '0')}`,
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
    results: ordered,
    evidenceDigest: evaluationDocumentDigest({ outcome, results: ordered }),
    replayed: false,
  };
}

const side = (r: EvaluationReceipt) => ({ receipt: r, configuration });
const policy = { version: 1 as const, maxPrecisionDecline: 0.1 };
const pair = (identity: string, baseline: EvaluationReceipt, candidate: EvaluationReceipt) => ({
  identity,
  baseline: side(baseline),
  candidate: side(candidate),
});

describe('receipt regression case contributions', () => {
  it('shows offsetting per-case changes even when aggregate precision is unchanged', () => {
    const baseline = receipt('1', [result('a', 9, 1, 1), result('b', 1, 0, 1)]);
    const candidate = receipt('2', [result('b', 0, 1, 2), result('a', 10, 0, 0)]);
    const report = receiptRegressionCaseContributions(
      [pair('offset', baseline, candidate)],
      policy,
    );
    expect(report.report.comparisons[0]?.status).toBe('passed');
    expect(report.comparisons[0]?.caseContributions).toEqual({
      totals: {
        baseline: { truePositives: 10, falsePositives: 1, falseNegatives: 2 },
        candidate: { truePositives: 10, falsePositives: 1, falseNegatives: 2 },
        change: { truePositives: 0, falsePositives: 0, falseNegatives: 0 },
      },
      cases: [
        {
          caseId: 'a',
          baseline: { truePositives: 9, falsePositives: 1, falseNegatives: 1 },
          candidate: { truePositives: 10, falsePositives: 0, falseNegatives: 0 },
          change: { truePositives: 1, falsePositives: -1, falseNegatives: -1 },
        },
        {
          caseId: 'b',
          baseline: { truePositives: 1, falsePositives: 0, falseNegatives: 1 },
          candidate: { truePositives: 0, falsePositives: 1, falseNegatives: 2 },
          change: { truePositives: -1, falsePositives: 1, falseNegatives: 1 },
        },
      ],
    });
  });

  it('retains a genuine regression and returns an empty case list for an unchanged pair', () => {
    const baseline = receipt('1', [result('a', 9, 1, 0)]);
    const declined = receipt('2', [result('a', 5, 5, 4)]);
    const unchanged = receipt('3', [result('a', 9, 1, 0)]);
    const report = receiptRegressionCaseContributions(
      [pair('same', baseline, unchanged), pair('worse', baseline, declined)],
      policy,
    );
    expect(report.report.comparisons.map((entry) => entry.status)).toEqual(['passed', 'regressed']);
    expect(report.comparisons[0]?.caseContributions?.cases).toEqual([]);
    expect(report.comparisons[1]?.caseContributions?.cases[0]?.change).toEqual({
      truePositives: -4,
      falsePositives: 4,
      falseNegatives: 4,
    });
  });

  it('is stable under row reordering and withholds contributions for changed heads or incomplete evidence', () => {
    const baseline = receipt('1', [result('a', 8, 2, 1), result('b', 1, 0, 0)]);
    const reordered = receipt('2', [result('b', 1, 0, 0), result('a', 8, 2, 1)]);
    const headChanged = receipt('3', [result('a', 8, 2, 1, 'other'), result('b', 1, 0, 0)]);
    const incomplete = receipt('4', [result('a', 8, 2, 1), result('b', 1, 0, 0)], false);
    const pairs = [
      pair('ordered', baseline, reordered),
      pair('head', baseline, headChanged),
      pair('partial', baseline, incomplete),
    ];
    const forward = receiptRegressionCaseContributions(pairs, policy);
    const reverse = receiptRegressionCaseContributions([...pairs].reverse(), policy);
    expect(forward).toEqual(reverse);
    expect(
      forward.comparisons.map((entry) => [entry.identity, entry.caseContributions !== null]),
    ).toEqual([
      ['head', false],
      ['ordered', true],
      ['partial', false],
    ]);
  });
});
