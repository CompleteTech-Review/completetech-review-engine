import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { presetInlineVolumeQuantilesReport } from '../src/preset-inline-volume-quantiles.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const config = (modelVersion = '1'): Config => ({
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'model',
  modelVersion,
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
});
const result = (caseId: string, inlineComments: number): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(caseId),
  headDigest: hash('head'),
  resultDigest: hash('result'),
  status: 'completed',
  truePositives: Math.max(1, inlineComments),
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: Math.max(1, inlineComments),
  blockingFalsePositives: 0,
  expectedFindings: Math.max(1, inlineComments),
  actualFindings: Math.max(1, inlineComments),
  clean: false,
  falseBlock: false,
  inlineComments,
  elapsedMs: 10,
  inputTokens: 2,
  outputTokens: 1,
});
function receipt(
  id: number,
  results: EvaluationCaseResult[],
  configuration: Config,
): EvaluationReceipt {
  const outcome = { status: 'completed', metrics: aggregateEvaluationScores(results) } as const;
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
    evidenceDigest: evaluationDocumentDigest({ outcome, results }),
    replayed: false,
  };
}
const evaluation = (r: EvaluationReceipt, configuration: Config) => ({ receipt: r, configuration });
const mapping = (
  runId: string,
  caseId: string,
  pullRequestNumber: number,
  preset = 'standard',
) => ({
  evaluationRunId: runId,
  caseId,
  repository: 'example/repo',
  pullRequestNumber,
  preset,
});

describe('preset inline volume quantiles', () => {
  it('matches nearest-rank positions in an expanded sample with uneven frequencies and exact boundaries', () => {
    const configuration = config();
    const counts = [0, 1, 1, 1, 2, 2, 2, 2, 2, 3, 3, 4, 4, 4, 4, 4, 4, 4, 4, 9];
    const evaluations = counts.map((count, index) => {
      const r = receipt(index + 1, [result(`case-${index}`, count)], configuration);
      return evaluation(r, configuration);
    });
    const mappings = evaluations.map(({ receipt: r }, index) =>
      mapping(r.runId, `case-${index}`, index + 1),
    );
    const expanded = [...counts].sort((a, b) => a - b);
    const group = presetInlineVolumeQuantilesReport({ evaluations, mappings }).groups[0]!;
    const expected = (p: number) => {
      const rank = Math.ceil((p / 100) * expanded.length);
      const inlineComments = expanded[rank - 1]!;
      return {
        rank,
        inlineComments,
        frequency: counts.filter((count) => count === inlineComments).length,
      };
    };
    expect(group.inlineVolumeQuantilesStatus).toBe('measured');
    expect(group.inlineVolumeQuantiles).toEqual({
      p50: expected(50),
      p90: expected(90),
      p95: expected(95),
    });
    expect(group.inlineVolumeQuantiles?.p50.inlineComments).toBe(3);
    expect(group.inlineVolumeQuantiles?.p90.rank).toBe(18);
    expect(group.inlineVolumeQuantiles?.p95.rank).toBe(19);
  });

  it('counts multiple cases once per PR, retains zero, and ignores repeated receipts', () => {
    const configuration = config();
    const first = receipt(1, [result('a', 0), result('b', 4)], configuration);
    const second = receipt(2, [result('c', 2), result('d', 2)], configuration);
    const group = presetInlineVolumeQuantilesReport({
      evaluations: [
        evaluation(first, configuration),
        evaluation(first, configuration),
        evaluation(second, configuration),
      ],
      mappings: [
        mapping(first.runId, 'a', 10),
        mapping(first.runId, 'b', 10),
        mapping(second.runId, 'c', 11),
        mapping(second.runId, 'd', 11),
      ],
    }).groups[0]!;
    expect(group.inlineVolumeQuantiles).toEqual({
      p50: { rank: 1, inlineComments: 4, frequency: 2 },
      p90: { rank: 2, inlineComments: 4, frequency: 2 },
      p95: { rank: 2, inlineComments: 4, frequency: 2 },
    });
  });

  it('uses the only observation at every percentile and preserves distinct model versions', () => {
    const firstConfig = config('1');
    const secondConfig = config('2');
    const first = receipt(1, [result('a', 7)], firstConfig);
    const second = receipt(2, [result('b', 11)], secondConfig);
    const groups = presetInlineVolumeQuantilesReport({
      evaluations: [evaluation(first, firstConfig), evaluation(second, secondConfig)],
      mappings: [mapping(first.runId, 'a', 1), mapping(second.runId, 'b', 2)],
    }).groups;
    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.inlineVolumeQuantiles)).toEqual([
      {
        p50: { rank: 1, inlineComments: 7, frequency: 1 },
        p90: { rank: 1, inlineComments: 7, frequency: 1 },
        p95: { rank: 1, inlineComments: 7, frequency: 1 },
      },
      {
        p50: { rank: 1, inlineComments: 11, frequency: 1 },
        p90: { rank: 1, inlineComments: 11, frequency: 1 },
        p95: { rank: 1, inlineComments: 11, frequency: 1 },
      },
    ]);
  });

  it('withholds quantiles for partial mappings and empty measured distributions', () => {
    const configuration = config();
    const partial = receipt(1, [result('a', 1), result('b', 0)], configuration);
    const groups = presetInlineVolumeQuantilesReport({
      evaluations: [evaluation(partial, configuration)],
      mappings: [mapping(partial.runId, 'a', 1)],
    }).groups;
    expect(groups[0]).toMatchObject({
      inlineVolumeQuantiles: null,
      inlineVolumeQuantilesStatus: 'not_measured',
      inlineCommentCoverage: { complete: false },
    });
  });
});
