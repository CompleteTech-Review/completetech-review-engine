import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { presetPairedQualityShift } from '../src/preset-paired-quality-shift.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const baseConfig: Config = {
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
const result = (
  caseId: string,
  head: string,
  tp: number,
  fp: number,
  fn: number,
): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(caseId),
  headDigest: hash(head),
  resultDigest: hash(`${caseId}-${head}-${tp}-${fp}-${fn}`),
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
  configuration: Config = baseConfig,
): EvaluationReceipt {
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
const entry = (r: EvaluationReceipt) => ({ receipt: r, configuration: r.configuration as Config });
const mapping = (
  r: EvaluationReceipt,
  caseId: string,
  repository = 'org/repo',
  pullRequestNumber = 7,
) => ({
  evaluationRunId: r.runId,
  caseId,
  repository,
  pullRequestNumber,
  preset: (r.configuration as Config).preset,
});
const selector = (configuration: Config) => ({ corpusDigest: hash('corpus'), configuration });
describe('preset paired quality shift', () => {
  it('recomputes rates over common cases, not unequal full PR rosters or case sizes', () => {
    const left = receipt(1, [
      result('a', 'ha', 1, 0, 0),
      result('b', 'hb', 0, 9, 0),
      result('left-only', 'hx', 0, 4, 0),
    ]);
    const right = receipt(
      2,
      [result('a', 'ha', 0, 1, 2), result('b', 'hb', 2, 0, 1), result('right-only', 'hy', 9, 0, 0)],
      { ...baseConfig, model: 'model-b' },
    );
    const report = presetPairedQualityShift({
      evaluations: [entry(left), entry(right)],
      mappings: [
        mapping(left, 'a'),
        mapping(left, 'b'),
        mapping(left, 'left-only', 'org/repo', 8),
        mapping(right, 'a'),
        mapping(right, 'b'),
        mapping(right, 'right-only', 'org/repo', 9),
      ],
      left: selector(baseConfig),
      right: selector({ ...baseConfig, model: 'model-b' }),
    });
    expect(report.pairedPullRequests[0]).toMatchObject({
      completedCases: 2,
      left: { truePositives: 1, falsePositives: 9, falseNegatives: 0, precision: 0.1, recall: 1 },
      right: {
        truePositives: 2,
        falsePositives: 1,
        falseNegatives: 3,
        precision: 2 / 3,
        recall: 0.4,
      },
    });
    expect(report.excludedPullRequests.left).toEqual([
      { repository: 'org/repo', pullRequestNumber: 8, reason: 'no_matching_pull_request' },
    ]);
    expect(report.excludedPullRequests.right).toEqual([
      { repository: 'org/repo', pullRequestNumber: 9, reason: 'no_matching_pull_request' },
    ]);
    expect(report.unmapped.left.completedCases).toBe(0);
  });

  it('excludes changed heads, disjoint PR rosters, and ambiguous duplicate run membership', () => {
    const l1 = receipt(3, [result('a', 'old', 1, 0, 0)]);
    const r1 = receipt(4, [result('a', 'new', 0, 1, 0)], { ...baseConfig, model: 'model-b' });
    const l2 = receipt(5, [result('b', 'hb', 1, 0, 0)]);
    const l3 = receipt(6, [result('c', 'hc', 1, 0, 0)]);
    const r2 = receipt(7, [result('d', 'hd', 1, 0, 0)], { ...baseConfig, model: 'model-b' });
    const report = presetPairedQualityShift({
      evaluations: [l1, l2, l3, r1, r2].map(entry),
      mappings: [
        mapping(l1, 'a'),
        mapping(r1, 'a'),
        mapping(l2, 'b', 'org/repo', 8),
        mapping(l3, 'c', 'ORG/REPO', 8),
        mapping(r2, 'd', 'org/repo', 9),
      ],
      left: selector(baseConfig),
      right: selector({ ...baseConfig, model: 'model-b' }),
    });
    expect(report.pairedPullRequests).toEqual([]);
    expect(report.excludedPullRequests.left.map((row) => row.reason).sort()).toEqual([
      'ambiguous_run_membership',
      'case_coverage_mismatch',
    ]);
    expect(report.excludedPullRequests.right.map((row) => row.reason).sort()).toEqual([
      'case_coverage_mismatch',
      'no_matching_pull_request',
    ]);
  });

  it('is order invariant, distinguishes repositories, and preserves null denominators', () => {
    const left = receipt(8, [result('a', 'ha', 0, 0, 0), result('b', 'hb', 0, 0, 0)]);
    const right = receipt(9, [result('a', 'ha', 0, 0, 0), result('b', 'hb', 0, 0, 0)], {
      ...baseConfig,
      model: 'model-b',
    });
    const leftMaps = [mapping(left, 'a', 'org/one', 3), mapping(left, 'b', 'org/two', 3)];
    const rightMaps = [mapping(right, 'a', 'ORG/ONE', 3), mapping(right, 'b', 'org/two', 3)];
    const first = presetPairedQualityShift({
      evaluations: [entry(left), entry(right)],
      mappings: [...leftMaps, ...rightMaps],
      left: selector(baseConfig),
      right: selector({ ...baseConfig, model: 'model-b' }),
    });
    const shuffled = presetPairedQualityShift({
      evaluations: [entry(right), entry(left)],
      mappings: [...rightMaps].reverse().concat([...leftMaps].reverse()),
      left: selector(baseConfig),
      right: selector({ ...baseConfig, model: 'model-b' }),
    });
    expect(shuffled).toEqual(first);
    expect(first.pairedPullRequests).toHaveLength(2);
    expect(first.pairedPullRequests.map((row) => row.left.precision)).toEqual([null, null]);
    expect(first.pairedPullRequests.map((row) => row.left.recall)).toEqual([null, null]);
  });

  it('reports unmapped counts independently and rejects groups without shared pins', () => {
    const left = receipt(10, [result('a', 'ha', 1, 0, 0), result('lost', 'hl', 0, 2, 0)]);
    const rightConfig = { ...baseConfig, model: 'model-b' };
    const right = receipt(11, [result('a', 'ha', 0, 1, 1)], rightConfig);
    const report = presetPairedQualityShift({
      evaluations: [entry(left), entry(right)],
      mappings: [mapping(left, 'a'), mapping(right, 'a')],
      left: selector(baseConfig),
      right: selector(rightConfig),
    });
    expect(report.unmapped.left).toMatchObject({ completedCases: 1, falsePositives: 2 });
    expect(report.unmapped.right.completedCases).toBe(0);
    expect(() =>
      presetPairedQualityShift({
        evaluations: [entry(left), entry(right)],
        mappings: [],
        left: selector(baseConfig),
        right: selector({ ...rightConfig, presetVersion: '2' }),
      }),
    ).toThrow('Paired groups must share corpus, agent and preset pins');
  });
});
