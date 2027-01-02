import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { matchedReviewCostsReport } from '../src/matched-review-costs.js';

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
const result = (caseId: string, head = 'same'): EvaluationCaseResult => ({
  caseId,
  caseDigest: digest(caseId),
  headDigest: digest(head),
  resultDigest: digest(`${caseId}-${head}`),
  status: 'completed',
  truePositives: 1,
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: 1,
  blockingFalsePositives: 0,
  expectedFindings: 1,
  actualFindings: 1,
  clean: false,
  falseBlock: false,
  inlineComments: 1,
  elapsedMs: 1,
  inputTokens: 0,
  outputTokens: 0,
});
function receipt(
  id: number,
  rows: EvaluationCaseResult[],
  configuration = leftConfig,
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
const mapping = (r: EvaluationReceipt, caseId: string, repository = 'org/repo', number = 7) => ({
  evaluationRunId: r.runId,
  caseId,
  repository,
  pullRequestNumber: number,
  preset: (r.configuration as Config).preset,
});
const observation = (r: EvaluationReceipt, caseId: string, actualMicros: number) => ({
  evaluationRunId: r.runId,
  caseId,
  reviewRunId: `review-${r.runId}-${caseId}`,
  completedAt: '2026-01-01T00:00:00.000Z',
  actualMicros,
});
const selector = (configuration: Config) => ({ corpusDigest: digest('corpus'), configuration });
const rightConfig = { ...leftConfig, model: 'model-b' };

describe('matched review costs', () => {
  it('uses actual cost, counts duplicate receipt replay once, and reports paired means and signed differences', () => {
    const left = receipt(1, [result('a'), result('b')]);
    const right = receipt(2, [result('a'), result('b')], rightConfig);
    const report = matchedReviewCostsReport({
      evaluations: [entry(left), entry(left), entry(right)],
      mappings: [mapping(left, 'a'), mapping(left, 'b'), mapping(right, 'a'), mapping(right, 'b')],
      observations: [
        observation(left, 'a', 0),
        observation(left, 'b', 20),
        observation(right, 'a', 10),
        observation(right, 'b', 30),
      ],
      left: selector(leftConfig),
      right: selector(rightConfig),
    });
    expect(report.pairedPullRequests[0]).toMatchObject({
      leftActualMicros: 20,
      rightActualMicros: 40,
      differenceActualMicros: 20,
      costCoverage: { leftObservedCases: 2, rightObservedCases: 2, complete: true },
    });
    expect(report.costMean).toEqual({
      denominator: 1,
      leftActualMicros: 20,
      rightActualMicros: 40,
      differenceActualMicros: 20,
    });
  });

  it('keeps missing cost explicit and excludes that pair from both means', () => {
    const left = receipt(3, [result('a')]);
    const right = receipt(4, [result('a')], rightConfig);
    const secondLeft = receipt(5, [result('b')]);
    const secondRight = receipt(6, [result('b')], rightConfig);
    const report = matchedReviewCostsReport({
      evaluations: [left, right, secondLeft, secondRight].map(entry),
      mappings: [
        mapping(left, 'a'),
        mapping(right, 'a'),
        mapping(secondLeft, 'b', 'org/repo', 8),
        mapping(secondRight, 'b', 'org/repo', 8),
      ],
      observations: [
        observation(left, 'a', 4),
        observation(right, 'a', 9),
        observation(secondLeft, 'b', 100),
      ],
      left: selector(leftConfig),
      right: selector(rightConfig),
    });
    expect(report.pairedPullRequests[1]).toMatchObject({
      leftActualMicros: null,
      rightActualMicros: null,
      costCoverage: { complete: false },
    });
    expect(report.costMean).toEqual({
      denominator: 1,
      leftActualMicros: 4,
      rightActualMicros: 9,
      differenceActualMicros: 5,
    });
  });

  it('separates repositories sharing a PR number and rejects swapped case ownership', () => {
    const l = receipt(7, [result('a'), result('b')]);
    const r = receipt(8, [result('a'), result('b')], rightConfig);
    const evaluations = [entry(l), entry(r)];
    const mappings = [
      mapping(l, 'a', 'org/one', 7),
      mapping(l, 'b', 'org/two', 7),
      mapping(r, 'a', 'ORG/ONE', 7),
      mapping(r, 'b', 'org/two', 7),
    ];
    const observations = [
      observation(l, 'a', 1),
      observation(l, 'b', 2),
      observation(r, 'a', 3),
      observation(r, 'b', 4),
    ];
    const report = matchedReviewCostsReport({
      evaluations,
      mappings,
      observations,
      left: selector(leftConfig),
      right: selector(rightConfig),
    });
    expect(
      report.pairedPullRequests.map((pr) => [pr.repository.toLowerCase(), pr.pullRequestNumber]),
    ).toEqual([
      ['org/one', 7],
      ['org/two', 7],
    ]);
    expect(report.costMean.denominator).toBe(2);
    const swapped = matchedReviewCostsReport({
      evaluations,
      mappings: [
        mappings[0]!,
        mappings[1]!,
        { ...mappings[2]!, repository: 'org/two' },
        { ...mappings[3]!, repository: 'org/one' },
      ],
      observations,
      left: selector(leftConfig),
      right: selector(rightConfig),
    });
    expect(swapped.pairedPullRequests).toHaveLength(0);
  });

  it('rejects duplicate observations and unsafe cost sums', () => {
    const l = receipt(9, [result('a'), result('b')]);
    const r = receipt(10, [result('a'), result('b')], rightConfig);
    const base = {
      evaluations: [entry(l), entry(r)],
      mappings: [mapping(l, 'a'), mapping(l, 'b'), mapping(r, 'a'), mapping(r, 'b')],
      observations: [
        observation(l, 'a', Number.MAX_SAFE_INTEGER),
        observation(l, 'b', 1),
        observation(r, 'a', 0),
        observation(r, 'b', 0),
      ],
      left: selector(leftConfig),
      right: selector(rightConfig),
    };
    expect(() =>
      matchedReviewCostsReport({
        ...base,
        observations: [...base.observations, base.observations[0]!],
      }),
    ).toThrow();
    expect(() => matchedReviewCostsReport(base)).toThrow();
  });
});
