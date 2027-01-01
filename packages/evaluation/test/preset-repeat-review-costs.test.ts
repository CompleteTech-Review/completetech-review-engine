import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
  type EvaluationConfiguration,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { presetRepeatReviewCosts } from '../src/preset-repeat-review-costs.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const configuration: Config = {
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
const caseResult = (caseId: string): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(caseId),
  headDigest: hash('head'),
  resultDigest: hash('result'),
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
  elapsedMs: 10,
  inputTokens: 2,
  outputTokens: 1,
});
function receipt(id: number, results: EvaluationCaseResult[]): EvaluationReceipt {
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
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
    results,
    evidenceDigest: evaluationDocumentDigest({
      outcome,
      results: [...results].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
    replayed: false,
  };
}
const evaluation = (r: EvaluationReceipt) => ({ receipt: r, configuration });
const mapping = (runId: string, caseId: string, repository: string, pullRequestNumber: number) => ({
  evaluationRunId: runId,
  caseId,
  repository,
  pullRequestNumber,
  preset: configuration.preset,
});
const observation = (
  runId: string,
  caseId: string,
  reviewRunId: string,
  completedAt: string,
  actualMicros: number,
) => ({
  evaluationRunId: runId,
  caseId,
  reviewRunId,
  completedAt,
  actualMicros,
});

describe('preset repeat review costs', () => {
  it('separates earliest completed observations from repeats by repository and PR, independent of input order', () => {
    const a = receipt(1, [caseResult('a')]);
    const b = receipt(2, [caseResult('b')]);
    const c = receipt(3, [caseResult('c')]);
    const d = receipt(4, [caseResult('d')]);
    const input = {
      evaluations: [evaluation(a), evaluation(b), evaluation(c), evaluation(d)],
      mappings: [
        mapping(a.runId, 'a', 'Org/one', 7),
        mapping(b.runId, 'b', 'org/one', 7),
        mapping(c.runId, 'c', 'org/two', 7),
        mapping(d.runId, 'd', 'org/one', 8),
      ],
      observations: [
        observation(a.runId, 'a', 'run-a', '2026-01-01T00:00:00Z', 10),
        observation(b.runId, 'b', 'run-b', '2026-01-02T00:00:00Z', 20),
        observation(c.runId, 'c', 'run-c', '2026-01-03T00:00:00Z', 30),
        observation(d.runId, 'd', 'run-d', '2026-01-04T00:00:00Z', 40),
      ],
    };
    const report = presetRepeatReviewCosts(input);
    expect(report.groups[0]).toMatchObject({
      complete: true,
      first: { runs: 3, actualMicros: 80 },
      subsequent: { runs: 1, actualMicros: 20 },
      ties: [],
      reconciledActualMicros: 100,
    });
    expect(
      presetRepeatReviewCosts({ ...input, observations: [...input.observations].reverse() }),
    ).toEqual(report);
  });

  it('keeps equal earliest timestamps together and exposes their identities as a tie', () => {
    const a = receipt(1, [caseResult('a')]);
    const b = receipt(2, [caseResult('b')]);
    const c = receipt(3, [caseResult('c')]);
    const base = {
      evaluations: [evaluation(a), evaluation(b), evaluation(c)],
      mappings: [
        mapping(a.runId, 'a', 'org/repo', 7),
        mapping(b.runId, 'b', 'org/repo', 7),
        mapping(c.runId, 'c', 'org/repo', 7),
      ],
      observations: [
        observation(a.runId, 'a', 'review-z', '2026-01-01T00:00:00Z', 10),
        observation(b.runId, 'b', 'review-a', '2026-01-01T01:00:00+01:00', 20),
        observation(c.runId, 'c', 'review-later', '2026-01-02T00:00:00Z', 30),
      ],
    };
    const report = presetRepeatReviewCosts(base);
    expect(report.groups[0]).toMatchObject({
      first: { runs: 2, actualMicros: 30 },
      subsequent: { runs: 1, actualMicros: 30 },
      ties: [
        { repository: 'org/repo', pullRequestNumber: 7, reviewRunIds: ['review-a', 'review-z'] },
      ],
      reconciledActualMicros: 60,
    });
  });

  it('marks missing observations unmeasured and rejects duplicate review IDs', () => {
    const a = receipt(1, [caseResult('a'), caseResult('b')]);
    const common = {
      evaluations: [evaluation(a)],
      mappings: [mapping(a.runId, 'a', 'org/repo', 7), mapping(a.runId, 'b', 'org/repo', 7)],
    };
    expect(
      presetRepeatReviewCosts({
        ...common,
        observations: [observation(a.runId, 'a', 'review-a', '2026-01-01T00:00:00Z', 10)],
      }).groups[0],
    ).toMatchObject({ complete: false, first: null, subsequent: null });
    expect(() =>
      presetRepeatReviewCosts({
        ...common,
        observations: [
          observation(a.runId, 'a', 'same', '2026-01-01T00:00:00Z', 10),
          observation(a.runId, 'b', 'same', '2026-01-02T00:00:00Z', 20),
        ],
      }),
    ).toThrow();
  });

  it('rejects totals that exceed safe integer arithmetic', () => {
    const a = receipt(1, [caseResult('a'), caseResult('b')]);
    expect(() =>
      presetRepeatReviewCosts({
        evaluations: [evaluation(a)],
        mappings: [mapping(a.runId, 'a', 'org/repo', 7), mapping(a.runId, 'b', 'org/repo', 7)],
        observations: [
          observation(a.runId, 'a', 'large-a', '2026-01-01T00:00:00Z', Number.MAX_SAFE_INTEGER),
          observation(a.runId, 'b', 'large-b', '2026-01-02T00:00:00Z', 1),
        ],
      }),
    ).toThrow();
  });
});
