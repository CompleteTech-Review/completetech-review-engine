import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import {
  presetPairedQualityShift,
  type PresetPairedQualityShiftReport,
} from '../src/preset-paired-quality-shift.js';
import { presetJointQualityMovementReport } from '../src/preset-joint-quality-movement.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const configuration: Config = {
  mode: 'recorded-reference-v1' as const,
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'model-a',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

const digest = (value: string) => evaluationDocumentDigest(value);
const caseResult = (tp: number, fp: number, fn: number): EvaluationCaseResult => ({
  caseId: 'case',
  caseDigest: digest('case'),
  headDigest: digest('head'),
  resultDigest: digest(`${tp}-${fp}-${fn}`),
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
  elapsedMs: 1,
  inputTokens: 0,
  outputTokens: 0,
});
const receipt = (id: number, row: EvaluationCaseResult, config: Config): EvaluationReceipt => {
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores([row]) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: digest('corpus'),
    configurationDigest: evaluationDocumentDigest(config),
    configuration: config,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: digest('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results: [row],
    evidenceDigest: evaluationDocumentDigest({ outcome, results: [row] }),
    replayed: false,
  };
};
const evaluation = (value: EvaluationReceipt) => ({
  receipt: value,
  configuration: value.configuration as Config,
});

const rates = (tp: number, fp: number, fn: number) => ({
  completedCases: 1,
  truePositives: tp,
  falsePositives: fp,
  falseNegatives: fn,
  precision: tp + fp === 0 ? null : tp / (tp + fp),
  recall: tp + fn === 0 ? null : tp / (tp + fn),
});
const paired = (
  rows: { id: number; left: [number, number, number]; right: [number, number, number] }[],
): PresetPairedQualityShiftReport => ({
  version: 1,
  left: { corpusDigest: 'corpus', configuration },
  right: { corpusDigest: 'corpus', configuration: { ...configuration, model: 'model-b' } },
  pairedPullRequests: rows.map(({ id, left, right }) => ({
    repository: 'org/repo',
    pullRequestNumber: id,
    completedCases: 1,
    left: rates(...left),
    right: rates(...right),
  })),
  excludedPullRequests: { left: [], right: [] },
  unmapped: {
    left: { completedCases: 0, truePositives: 0, falsePositives: 0, falseNegatives: 0 },
    right: { completedCases: 0, truePositives: 0, falsePositives: 0, falseNegatives: 0 },
  },
});

const marginals = (
  report: ReturnType<typeof presetJointQualityMovementReport>,
  axis: 'precision' | 'recall',
) =>
  Object.fromEntries(
    report.cells.reduce((totals, row) => {
      totals.set(row[axis], (totals.get(row[axis]) ?? 0) + row.count);
      return totals;
    }, new Map<string, number>()),
  );

const cell = (
  report: ReturnType<typeof presetJointQualityMovementReport>,
  precision: string,
  recall: string,
) => report.cells.find((row) => row.precision === precision && row.recall === recall);

describe('preset joint quality movement', () => {
  it('preserves joint outcomes when marginal movement totals are identical', () => {
    const first = presetJointQualityMovementReport(
      paired([
        { id: 1, left: [1, 1, 1], right: [2, 0, 0] },
        { id: 2, left: [1, 1, 1], right: [0, 2, 2] },
      ]),
    );
    const second = presetJointQualityMovementReport(
      paired([
        { id: 1, left: [1, 1, 1], right: [1, 0, 2] },
        { id: 2, left: [1, 1, 1], right: [1, 2, 0] },
      ]),
    );
    expect(first.pairedPullRequestCount).toBe(second.pairedPullRequestCount);
    expect(marginals(first, 'precision')).toEqual(marginals(second, 'precision'));
    expect(marginals(first, 'recall')).toEqual(marginals(second, 'recall'));
    expect(
      first.cells.map(({ precision, recall, count }) => [precision, recall, count]),
    ).not.toEqual(second.cells.map(({ precision, recall, count }) => [precision, recall, count]));
  });

  it('compares tied fractions exactly despite unequal denominators', () => {
    const report = presetJointQualityMovementReport(
      paired([{ id: 3, left: [1, 1, 1], right: [2, 2, 2] }]),
    );
    expect(report.cells).toHaveLength(1);
    expect(report.cells[0]).toMatchObject({
      precision: 'unchanged',
      recall: 'unchanged',
      count: 1,
    });
  });

  it('keeps precision and recall unavailable independently for empty predictions and clean cases', () => {
    const report = presetJointQualityMovementReport(
      paired([
        { id: 4, left: [0, 0, 1], right: [1, 1, 0] },
        { id: 5, left: [0, 0, 0], right: [0, 0, 0] },
      ]),
    );
    expect(
      cell(report, 'unavailable', 'unavailable')?.pullRequests.map((row) => row.pullRequestNumber),
    ).toEqual([5]);
    expect(
      cell(report, 'unavailable', 'improved')?.pullRequests.map((row) => row.pullRequestNumber),
    ).toEqual([4]);
    expect(report.reconciliation).toEqual({
      pairedPullRequests: 2,
      classifiedPullRequests: 2,
      cellPullRequests: 2,
    });
  });

  it('retains PR identities and both sides counts for each occupied cell', () => {
    const report = presetJointQualityMovementReport(
      paired([{ id: 8, left: [1, 0, 1], right: [2, 0, 0] }]),
    );
    expect(report.cells[0]).toMatchObject({
      precision: 'unchanged',
      recall: 'improved',
      count: 1,
      pullRequests: [
        {
          repository: 'org/repo',
          pullRequestNumber: 8,
          left: { truePositives: 1, falsePositives: 0, falseNegatives: 1 },
          right: { truePositives: 2, falsePositives: 0, falseNegatives: 0 },
        },
      ],
    });
    expect(report.excludedPullRequests).toEqual({ left: [], right: [] });
    expect(report.unmapped.left.completedCases).toBe(0);
  });

  it('deduplicates repeated receipts before classifying and supports reversed sides', () => {
    const rightConfig = { ...configuration, model: 'model-b' };
    const leftReceipt = receipt(21, caseResult(1, 1, 1), configuration);
    const rightReceipt = receipt(22, caseResult(2, 0, 0), rightConfig);
    const mappings = [
      {
        evaluationRunId: leftReceipt.runId,
        caseId: 'case',
        repository: 'org/repo',
        pullRequestNumber: 19,
        preset: 'standard',
      },
      {
        evaluationRunId: rightReceipt.runId,
        caseId: 'case',
        repository: 'org/repo',
        pullRequestNumber: 19,
        preset: 'standard',
      },
    ];
    const report = presetPairedQualityShift({
      evaluations: [evaluation(leftReceipt), evaluation(leftReceipt), evaluation(rightReceipt)],
      mappings,
      left: { corpusDigest: digest('corpus'), configuration },
      right: { corpusDigest: digest('corpus'), configuration: rightConfig },
    });
    const movement = presetJointQualityMovementReport(report);
    expect(movement.pairedPullRequestCount).toBe(1);
    expect(movement.cells[0]?.count).toBe(1);
    const reversed: PresetPairedQualityShiftReport = {
      ...report,
      left: report.right,
      right: report.left,
      pairedPullRequests: report.pairedPullRequests.map((row) => ({
        ...row,
        left: row.right,
        right: row.left,
      })),
    };
    const reversedMovement = presetJointQualityMovementReport(reversed);
    expect(reversedMovement.cells[0]?.precision).toBe('declined');
    expect(reversedMovement.cells[0]?.recall).toBe('declined');
  });

  it('is stable for repeated canonical receipts and reversed report sides', () => {
    const source = paired([
      { id: 11, left: [1, 2, 0], right: [2, 1, 0] },
      { id: 12, left: [0, 0, 0], right: [0, 0, 0] },
    ]);
    const reversed: PresetPairedQualityShiftReport = {
      ...source,
      left: source.right,
      right: source.left,
      pairedPullRequests: source.pairedPullRequests.map((row) => ({
        ...row,
        left: row.right,
        right: row.left,
      })),
    };
    const direct = presetJointQualityMovementReport(source);
    const reverse = presetJointQualityMovementReport(reversed);
    expect(reverse.cells).toEqual(
      direct.cells
        .map((row) => ({
          ...row,
          precision: flip(row.precision),
          recall: flip(row.recall),
          pullRequests: row.pullRequests.map((pr) => ({ ...pr, left: pr.right, right: pr.left })),
        }))
        .sort((a, b) => `${a.precision}:${a.recall}`.localeCompare(`${b.precision}:${b.recall}`)),
    );
    expect(direct.reconciliation.cellPullRequests).toBe(direct.pairedPullRequestCount);
  });
});

function flip(direction: string): string {
  return direction === 'improved' ? 'declined' : direction === 'declined' ? 'improved' : direction;
}
