import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { matchedPresetRateTotals } from '../src/matched-preset-rate-totals.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const digest = (value: unknown) => evaluationDocumentDigest(value);
const leftConfig: Config = {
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
const rightConfig: Config = { ...leftConfig, model: 'model-b' };
const result = (
  caseId: string,
  head: string,
  tp: number,
  fp: number,
  fn: number,
): EvaluationCaseResult => ({
  caseId,
  caseDigest: digest(caseId),
  headDigest: digest(head),
  resultDigest: digest(`${caseId}-${head}-${tp}-${fp}-${fn}`),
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
function receipt(
  id: number,
  rows: EvaluationCaseResult[],
  configuration: Config,
): EvaluationReceipt {
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(rows) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: digest('corpus'),
    configurationDigest: digest(configuration),
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: digest('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results: rows,
    evidenceDigest: digest({
      outcome,
      results: [...rows].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
    replayed: false,
  };
}
const entry = (r: EvaluationReceipt) => ({ receipt: r, configuration: r.configuration as Config });
const mapping = (r: EvaluationReceipt, caseId: string, pr: number) => ({
  evaluationRunId: r.runId,
  caseId,
  repository: 'org/repo',
  pullRequestNumber: pr,
  preset: (r.configuration as Config).preset,
});
const selector = (configuration: Config) => ({ corpusDigest: digest('corpus'), configuration });
const input = (evaluations: EvaluationReceipt[], maps: ReturnType<typeof mapping>[]) => ({
  evaluations: evaluations.map(entry),
  mappings: maps,
  left: selector(leftConfig),
  right: selector(rightConfig),
});

describe('matched preset rate totals', () => {
  it('pools counts across matched PRs before calculating rates', () => {
    const left = receipt(
      1,
      [result('a', 'ha', 1, 0, 0), result('b', 'hb', 0, 9, 0), result('c', 'hc', 0, 0, 9)],
      leftConfig,
    );
    const right = receipt(
      2,
      [result('a', 'ha', 0, 1, 2), result('b', 'hb', 2, 0, 1), result('c', 'hc', 0, 0, 0)],
      rightConfig,
    );
    const report = matchedPresetRateTotals(
      input(
        [left, right],
        [
          mapping(left, 'a', 1),
          mapping(left, 'b', 1),
          mapping(left, 'c', 2),
          mapping(right, 'a', 1),
          mapping(right, 'b', 1),
          mapping(right, 'c', 2),
        ],
      ),
    );
    expect(report).toMatchObject({ pairedPullRequestCount: 2, pairedCaseCount: 3 });
    expect(report.leftTotals).toEqual({
      completedCases: 3,
      truePositives: 1,
      falsePositives: 9,
      falseNegatives: 9,
      precision: 0.1,
      recall: 0.1,
    });
    expect(report.rightTotals).toEqual({
      completedCases: 3,
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 3,
      precision: 2 / 3,
      recall: 0.4,
    });
    expect(report.leftTotals.precision).not.toBe((1 + 0) / 2);
    expect(report.left).toEqual(selector(leftConfig));
    expect(report.right).toEqual(selector(rightConfig));
  });

  it('inherits changed-head, ambiguous and missing-overlap exclusions and is order invariant', () => {
    const l1 = receipt(3, [result('a', 'old', 1, 0, 0)], leftConfig);
    const r1 = receipt(4, [result('a', 'new', 0, 1, 0)], rightConfig);
    const l2 = receipt(5, [result('b', 'hb', 1, 0, 0)], leftConfig);
    const l3 = receipt(6, [result('c', 'hc', 1, 0, 0)], leftConfig);
    const r2 = receipt(7, [result('d', 'hd', 1, 0, 0)], rightConfig);
    const maps = [
      mapping(l1, 'a', 1),
      mapping(r1, 'a', 1),
      mapping(l2, 'b', 2),
      mapping(l3, 'c', 2),
      mapping(r2, 'd', 3),
    ];
    const report = matchedPresetRateTotals(input([l1, l2, l3, r1, r2], maps));
    const reordered = matchedPresetRateTotals(input([r2, r1, l3, l2, l1], [...maps].reverse()));
    expect(reordered).toEqual(report);
    expect(report.pairedPullRequestCount).toBe(0);
    expect(report.pairedCaseCount).toBe(0);
    expect(report.leftTotals.precision).toBeNull();
    expect(report.rightTotals.recall).toBeNull();
    expect(report.excludedPullRequests.left.map((row) => row.reason).sort()).toEqual([
      'ambiguous_run_membership',
      'case_coverage_mismatch',
    ]);
    expect(report.excludedPullRequests.right.map((row) => row.reason).sort()).toEqual([
      'case_coverage_mismatch',
      'no_matching_pull_request',
    ]);
  });

  it('returns null precision for a side with no predictions and keeps unmapped observations separate', () => {
    const left = receipt(
      8,
      [result('a', 'ha', 0, 0, 1), result('unmapped', 'hu', 0, 2, 0)],
      leftConfig,
    );
    const right = receipt(9, [result('a', 'ha', 0, 0, 0)], rightConfig);
    const report = matchedPresetRateTotals(
      input([left, right], [mapping(left, 'a', 7), mapping(right, 'a', 7)]),
    );
    expect(report.pairedPullRequestCount).toBe(1);
    expect(report.leftTotals).toEqual({
      completedCases: 1,
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 1,
      precision: null,
      recall: 0,
    });
    expect(report.rightTotals.precision).toBeNull();
    expect(report.unmapped.left).toMatchObject({ completedCases: 1, falsePositives: 2 });
    expect(report.unmapped.right.completedCases).toBe(0);
  });
});
