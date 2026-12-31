import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { inlineVolumeDistributionReport } from '../src/inline-volume-distribution.js';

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
const caseResult = (caseId: string, inlineComments: number): EvaluationCaseResult => ({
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
  config = configuration,
  status: 'completed' | 'cancelled' = 'completed',
): EvaluationReceipt {
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(results) : null,
  } as const;
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
    configurationDigest: evaluationDocumentDigest(config),
    configuration: config,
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
const evaluation = (r: EvaluationReceipt, c = configuration) => ({ receipt: r, configuration: c });
const mapping = (
  runId: string,
  caseId: string,
  repository: string,
  pullRequestNumber: number,
  preset = configuration.preset,
) => ({ evaluationRunId: runId, caseId, repository, pullRequestNumber, preset });

describe('inline volume distribution', () => {
  it('reports per-PR frequencies, extremes and zero-comment PRs across exact groups', () => {
    const deep = { ...configuration, preset: 'deep', presetVersion: '2' };
    const first = receipt(1, [caseResult('a', 0), caseResult('b', 4)]);
    const second = receipt(2, [caseResult('c', 2), caseResult('d', 2)]);
    const third = receipt(3, [caseResult('e', 0)], deep);
    const fourth = receipt(4, [caseResult('f', 8)], deep);
    const cancelled = receipt(5, [caseResult('g', 99)], configuration, 'cancelled');
    const report = inlineVolumeDistributionReport({
      evaluations: [
        evaluation(first),
        evaluation(first, configuration),
        evaluation(second),
        evaluation(third, deep),
        evaluation(fourth, deep),
        evaluation(cancelled),
      ],
      mappings: [
        mapping(first.runId, 'a', 'Example/Repo', 10),
        mapping(first.runId, 'b', 'example/repo', 10),
        mapping(second.runId, 'c', 'example/repo', 11),
        mapping(second.runId, 'd', 'example/repo', 11),
        mapping(third.runId, 'e', 'example/repo', 12, deep.preset),
        mapping(fourth.runId, 'f', 'example/repo', 13, deep.preset),
      ],
    });

    expect(report.groups).toHaveLength(2);
    expect(report.groups.find((group) => group.configuration.preset === 'standard')).toMatchObject({
      completedCases: 4,
      completedRuns: 2,
      totalInlineComments: 8,
      inlineCommentCoverage: {
        completedCases: 4,
        mappedCases: 4,
        distinctPullRequests: 2,
        complete: true,
      },
      inlineVolumeDistribution: {
        reviews: 2,
        frequencies: [{ inlineComments: 4, reviews: 2 }],
        maximum: {
          inlineComments: 4,
          pullRequests: [
            { evaluationRunId: first.runId, repository: 'example/repo', pullRequestNumber: 10 },
            { evaluationRunId: second.runId, repository: 'example/repo', pullRequestNumber: 11 },
          ],
        },
      },
    });
    expect(report.groups.find((group) => group.configuration.preset === 'deep')).toMatchObject({
      completedCases: 2,
      completedRuns: 2,
      totalInlineComments: 8,
      inlineVolumeDistribution: {
        reviews: 2,
        frequencies: [
          { inlineComments: 0, reviews: 1 },
          { inlineComments: 8, reviews: 1 },
        ],
        maximum: {
          inlineComments: 8,
          pullRequests: [
            { evaluationRunId: fourth.runId, repository: 'example/repo', pullRequestNumber: 13 },
          ],
        },
      },
    });
  });

  it('withholds distribution statistics when any completed case is unmapped', () => {
    const r = receipt(1, [caseResult('a', 3), caseResult('b', 0)]);
    const report = inlineVolumeDistributionReport({
      evaluations: [evaluation(r)],
      mappings: [mapping(r.runId, 'a', 'example/repo', 10)],
    });
    expect(report.groups[0]).toMatchObject({
      inlineCommentCoverage: {
        completedCases: 2,
        mappedCases: 1,
        unmappedCases: 1,
        complete: false,
      },
      inlineVolumeDistribution: null,
      inlineVolumeDistributionStatus: 'not_measured',
    });
  });
});
