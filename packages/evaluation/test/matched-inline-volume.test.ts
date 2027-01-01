import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { inlineVolumeDistributionReport } from '../src/inline-volume-distribution.js';
import { matchedInlineVolume } from '../src/matched-inline-volume.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const leftConfig: Config = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'left',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};
const rightConfig: Config = { ...leftConfig, model: 'right' };
const result = (caseId: string, head: string, inlineComments: number): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(caseId),
  headDigest: hash(head),
  resultDigest: hash(`${caseId}-${head}-${inlineComments}`),
  status: 'completed',
  truePositives: inlineComments,
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: inlineComments,
  blockingFalsePositives: 0,
  expectedFindings: inlineComments,
  actualFindings: inlineComments,
  clean: inlineComments === 0,
  falseBlock: false,
  inlineComments,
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
const evaluation = (r: EvaluationReceipt) => ({
  receipt: r,
  configuration: r.configuration as Config,
});
const mapping = (r: EvaluationReceipt, caseId: string, pr: number, repository = 'org/repo') => ({
  evaluationRunId: r.runId,
  caseId,
  repository,
  pullRequestNumber: pr,
  preset: 'standard',
});
const selector = (configuration: Config) => ({ corpusDigest: hash('corpus'), configuration });

describe('matched inline volume', () => {
  it('keeps offsetting PR changes visible and reconciles each complete group distribution', () => {
    const left = receipt(
      1,
      [result('a', 'ha', 1), result('b', 'hb', 2), result('c', 'hc', 1)],
      leftConfig,
    );
    const right = receipt(
      2,
      [result('a', 'ha', 1), result('b', 'hb', 0), result('c', 'hc', 3)],
      rightConfig,
    );
    const mappings = [
      mapping(left, 'a', 10),
      mapping(left, 'b', 10),
      mapping(left, 'c', 11),
      mapping(right, 'a', 10),
      mapping(right, 'b', 10),
      mapping(right, 'c', 11),
    ];
    const input = {
      evaluations: [evaluation(left), evaluation(left), evaluation(right)],
      mappings,
      left: selector(leftConfig),
      right: selector(rightConfig),
    };
    const report = matchedInlineVolume(input);
    expect(report).toMatchObject({
      cohortStatus: 'measured',
      changeCounts: { increased: 1, decreased: 1, unchanged: 0 },
      pairedPullRequests: [
        { pullRequestNumber: 10, leftInlineComments: 3, rightInlineComments: 1, change: -2 },
        { pullRequestNumber: 11, leftInlineComments: 1, rightInlineComments: 3, change: 2 },
      ],
    });
    // Matching distributions cannot hide opposite changes on individual PRs.
    expect(report.pairedPullRequests.reduce((sum, pr) => sum + pr.leftInlineComments, 0)).toBe(4);
    expect(report.pairedPullRequests.reduce((sum, pr) => sum + pr.rightInlineComments, 0)).toBe(4);
    const distribution = inlineVolumeDistributionReport(input);
    expect(distribution.groups.map((group) => group.inlineVolumeDistribution?.frequencies)).toEqual(
      [
        [
          { inlineComments: 1, reviews: 1 },
          { inlineComments: 3, reviews: 1 },
        ],
        [
          { inlineComments: 1, reviews: 1 },
          { inlineComments: 3, reviews: 1 },
        ],
      ],
    );
  });

  it('reports signed offsets, preserves pairing exclusions, and distinguishes an empty cohort', () => {
    const left = receipt(
      3,
      [result('a', 'same', 4), result('b', 'old', 2), result('c', 'hc', 1)],
      leftConfig,
    );
    const right = receipt(
      4,
      [result('a', 'same', 1), result('b', 'new', 8), result('c', 'hc', 1)],
      rightConfig,
    );
    const report = matchedInlineVolume({
      evaluations: [evaluation(left), evaluation(right)],
      mappings: [
        mapping(left, 'a', 1),
        mapping(right, 'a', 1),
        mapping(left, 'b', 2),
        mapping(right, 'b', 2),
        mapping(left, 'c', 3),
      ],
      left: selector(leftConfig),
      right: selector(rightConfig),
    });
    expect(report).toMatchObject({
      changeCounts: { increased: 0, decreased: 1, unchanged: 0 },
      pairedPullRequests: [
        { pullRequestNumber: 1, leftInlineComments: 4, rightInlineComments: 1, change: -3 },
      ],
      excludedPullRequests: {
        left: [
          { pullRequestNumber: 2, reason: 'case_coverage_mismatch' },
          { pullRequestNumber: 3, reason: 'no_matching_pull_request' },
        ],
        right: [{ pullRequestNumber: 2, reason: 'case_coverage_mismatch' }],
      },
    });

    const empty = matchedInlineVolume({
      evaluations: [evaluation(left), evaluation(right)],
      mappings: [],
      left: selector(leftConfig),
      right: selector(rightConfig),
    });
    expect(empty).toMatchObject({
      cohortStatus: 'empty',
      pairedPullRequests: [],
      changeCounts: { increased: 0, decreased: 0, unchanged: 0 },
    });
  });

  it('excludes ambiguous repeated PR membership and counts zero as measured when paired', () => {
    const l1 = receipt(5, [result('a', 'ha', 0)], leftConfig);
    const l2 = receipt(6, [result('b', 'hb', 0)], leftConfig);
    const r1 = receipt(7, [result('a', 'ha', 0)], rightConfig);
    const report = matchedInlineVolume({
      evaluations: [evaluation(l1), evaluation(l2), evaluation(r1)],
      mappings: [mapping(l1, 'a', 8), mapping(l2, 'b', 8), mapping(r1, 'a', 8)],
      left: selector(leftConfig),
      right: selector(rightConfig),
    });
    expect(report).toMatchObject({
      cohortStatus: 'empty',
      pairedPullRequests: [],
      excludedPullRequests: {
        left: [{ pullRequestNumber: 8, reason: 'ambiguous_run_membership' }],
        right: [{ pullRequestNumber: 8, reason: 'ambiguous_run_membership' }],
      },
    });
    const zero = matchedInlineVolume({
      evaluations: [evaluation(l1), evaluation(r1)],
      mappings: [mapping(l1, 'a', 9), mapping(r1, 'a', 9)],
      left: selector(leftConfig),
      right: selector(rightConfig),
    });
    expect(zero).toMatchObject({
      cohortStatus: 'measured',
      changeCounts: { unchanged: 1 },
      pairedPullRequests: [{ leftInlineComments: 0, rightInlineComments: 0, change: 0 }],
    });
  });
});
