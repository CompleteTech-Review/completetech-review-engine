import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { baselinePrCostConcentration } from '../src/baseline-pr-cost-concentration.js';
import type { BaselineCostEvidenceInput } from '../src/baseline-cost-evidence.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const digest = (value: string) => evaluationDocumentDigest(value);
const config = (preset = 'standard'): Config => ({
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset,
  presetVersion: '1',
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
});
const result = (caseId: string): EvaluationCaseResult => ({
  caseId,
  caseDigest: digest(caseId),
  headDigest: digest('head'),
  resultDigest: digest('result'),
  status: 'completed',
  truePositives: 0,
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: 0,
  blockingFalsePositives: 0,
  expectedFindings: 0,
  actualFindings: 0,
  clean: true,
  falseBlock: false,
  inlineComments: 0,
  elapsedMs: 1,
  inputTokens: 1,
  outputTokens: 1,
});
function evaluation(id: number, caseId: string, preset = 'standard') {
  const configuration = config(preset);
  const results = [result(caseId)];
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  const receipt: EvaluationReceipt = {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: digest('corpus'),
    configurationDigest: evaluationDocumentDigest(configuration),
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: digest('runner'),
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
const row = (
  evaluationRunId: string,
  caseId: string,
  reviewRunId: string,
  actualMicros: number,
) => ({
  evaluationRunId,
  caseId,
  reviewRunId,
  completedAt: '2026-01-02T03:04:05Z',
  actualMicros,
});
function fixture(): BaselineCostEvidenceInput {
  const a = evaluation(1, 'a');
  const b = evaluation(2, 'b');
  const c = evaluation(3, 'c');
  const d = evaluation(4, 'd', 'deep');
  return {
    evaluations: [a, b, c, d, { ...a, receipt: { ...a.receipt, replayed: true } }],
    mappings: [
      {
        evaluationRunId: a.receipt.runId,
        caseId: 'a',
        repository: 'org/one',
        pullRequestNumber: 7,
        preset: 'standard',
      },
      {
        evaluationRunId: b.receipt.runId,
        caseId: 'b',
        repository: 'org/one',
        pullRequestNumber: 7,
        preset: 'standard',
      },
      {
        evaluationRunId: c.receipt.runId,
        caseId: 'c',
        repository: 'org/two',
        pullRequestNumber: 7,
        preset: 'standard',
      },
      {
        evaluationRunId: d.receipt.runId,
        caseId: 'd',
        repository: 'org/one',
        pullRequestNumber: 7,
        preset: 'deep',
      },
    ],
    observations: [
      row(a.receipt.runId, 'a', 'review-a', 0),
      row(b.receipt.runId, 'b', 'review-b', 40),
      row(c.receipt.runId, 'c', 'review-c', 10),
      row(d.receipt.runId, 'd', 'review-d', 5),
    ],
  };
}

describe('baseline PR cost concentration', () => {
  it('splits single and repeated PR review costs, grouping PR identity by repository and preset', () => {
    const report = baselinePrCostConcentration(fixture());
    const standard = report.groups.find((group) => group.configuration.preset === 'standard');
    expect(standard?.costConcentration).toEqual({
      singleReviewPrs: { pullRequests: 1, reviews: 1, actualMicros: 10 },
      repeatReviewPrs: { pullRequests: 1, reviews: 2, actualMicros: 40 },
      totalActualMicros: 50,
    });
    expect(
      report.groups.find((group) => group.configuration.preset === 'deep')?.costConcentration,
    ).toEqual({
      singleReviewPrs: { pullRequests: 1, reviews: 1, actualMicros: 5 },
      repeatReviewPrs: { pullRequests: 0, reviews: 0, actualMicros: 0 },
      totalActualMicros: 5,
    });
  });

  it('is stable under shuffled inputs and replayed receipts', () => {
    const input = fixture();
    const reversed = {
      evaluations: [...input.evaluations].reverse(),
      mappings: [...input.mappings].reverse(),
      observations: [...input.observations].reverse(),
    };
    expect(baselinePrCostConcentration(reversed)).toEqual(baselinePrCostConcentration(input));
  });

  it('withholds breakdowns for incomplete groups', () => {
    const input = fixture();
    const report = baselinePrCostConcentration({
      ...input,
      observations: input.observations.slice(1),
    });
    expect(
      report.groups.find((group) => group.configuration.preset === 'standard')?.costConcentration,
    ).toBeNull();
  });

  it('rejects invalid mappings and unsafe accumulated cost totals', () => {
    const input = fixture();
    expect(() =>
      baselinePrCostConcentration({
        ...input,
        mappings: input.mappings.map((mapping, index) =>
          index ? mapping : { ...mapping, preset: 'deep' },
        ),
      }),
    ).toThrow();
    const a = evaluation(10, 'overflow-a');
    const b = evaluation(11, 'overflow-b');
    expect(() =>
      baselinePrCostConcentration({
        evaluations: [a, b],
        mappings: [
          {
            evaluationRunId: a.receipt.runId,
            caseId: 'overflow-a',
            repository: 'org/repo',
            pullRequestNumber: 1,
            preset: 'standard',
          },
          {
            evaluationRunId: b.receipt.runId,
            caseId: 'overflow-b',
            repository: 'org/repo',
            pullRequestNumber: 1,
            preset: 'standard',
          },
        ],
        observations: [
          row(a.receipt.runId, 'overflow-a', 'overflow-run-a', Number.MAX_SAFE_INTEGER),
          row(b.receipt.runId, 'overflow-b', 'overflow-run-b', 1),
        ],
      }),
    ).toThrow();
  });
});
