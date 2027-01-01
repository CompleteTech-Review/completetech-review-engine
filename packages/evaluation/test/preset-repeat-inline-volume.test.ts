import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { presetRepeatInlineVolumeReport } from '../src/preset-repeat-inline-volume.js';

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
  corpus = 'corpus',
): EvaluationReceipt {
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(results) : null,
  } as const;
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash(corpus),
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

describe('preset repeat inline volume', () => {
  it('sums uneven cases per run and PR, normalizes repository case variants, and reconciles totals', () => {
    const first = receipt(1, [caseResult('a', 1), caseResult('b', 2), caseResult('c', 4)]);
    const second = receipt(2, [caseResult('d', 1)]);
    const third = receipt(3, [caseResult('e', 0), caseResult('f', 5)]);

    const report = presetRepeatInlineVolumeReport({
      evaluations: [evaluation(first), evaluation(second), evaluation(third)],
      mappings: [
        // PR 10 reviewed in run 1 (2 cases -> 3 comments), run 2 (1 case -> 1 comment), run 3 (2 cases -> 5 comments)
        mapping(first.runId, 'a', 'Example/Repo', 10),
        mapping(first.runId, 'b', ' example/repo ', 10),
        mapping(second.runId, 'd', 'EXAMPLE/REPO', 10),
        mapping(third.runId, 'e', 'Example/repo', 10),
        mapping(third.runId, 'f', 'example/REPO', 10),
        // PR 11 reviewed only once in run 1 (1 case -> 4 comments)
        mapping(first.runId, 'c', 'Example/Repo', 11),
      ],
    });

    const group = report.groups[0]!;
    expect(group.repeatInlineVolumeStatus).toBe('measured');
    expect(group.repeatInlineVolume).toEqual({
      distinctPullRequests: 2,
      singleReviewPullRequests: 1,
      repeatedPullRequests: 1,
      totalReviews: 4,
      totalInlineComments: 13,
      reconcilesWithMappedReport: true,
      pullRequests: [
        {
          repository: 'example/repo',
          pullRequestNumber: 10,
          distinctReviews: 3,
          repeated: true,
          totalInlineComments: 9,
          minInlineCommentsPerReview: 1,
          maxInlineCommentsPerReview: 5,
        },
        {
          repository: 'example/repo',
          pullRequestNumber: 11,
          distinctReviews: 1,
          repeated: false,
          totalInlineComments: 4,
          minInlineCommentsPerReview: 4,
          maxInlineCommentsPerReview: 4,
        },
      ],
    });
    expect(group.repeatInlineVolume!.totalReviews).toBe(
      group.inlineCommentCoverage.distinctPullRequests,
    );
    expect(group.repeatInlineVolume!.totalInlineComments).toBe(group.totalInlineComments);
  });

  it('handles zero-comment reviews across single and repeated PRs', () => {
    const first = receipt(1, [caseResult('a', 0), caseResult('b', 0)]);
    const second = receipt(2, [caseResult('c', 0)]);
    const report = presetRepeatInlineVolumeReport({
      evaluations: [evaluation(first), evaluation(second)],
      mappings: [
        mapping(first.runId, 'a', 'example/repo', 1),
        mapping(first.runId, 'b', 'example/repo', 2),
        mapping(second.runId, 'c', 'example/repo', 1),
      ],
    });

    const group = report.groups[0]!;
    expect(group.repeatInlineVolumeStatus).toBe('measured');
    expect(group.repeatInlineVolume).toEqual({
      distinctPullRequests: 2,
      singleReviewPullRequests: 1,
      repeatedPullRequests: 1,
      totalReviews: 3,
      totalInlineComments: 0,
      reconcilesWithMappedReport: true,
      pullRequests: [
        {
          repository: 'example/repo',
          pullRequestNumber: 1,
          distinctReviews: 2,
          repeated: true,
          totalInlineComments: 0,
          minInlineCommentsPerReview: 0,
          maxInlineCommentsPerReview: 0,
        },
        {
          repository: 'example/repo',
          pullRequestNumber: 2,
          distinctReviews: 1,
          repeated: false,
          totalInlineComments: 0,
          minInlineCommentsPerReview: 0,
          maxInlineCommentsPerReview: 0,
        },
      ],
    });
  });

  it('deduplicates replayed receipts and ignores cancelled runs', () => {
    const first = receipt(1, [caseResult('a', 3)]);
    const cancelled = receipt(2, [caseResult('b', 99)], configuration, 'cancelled');
    const report = presetRepeatInlineVolumeReport({
      evaluations: [evaluation(first), evaluation(first), evaluation(cancelled)],
      mappings: [mapping(first.runId, 'a', 'example/repo', 7)],
    });

    const group = report.groups[0]!;
    expect(group.repeatInlineVolumeStatus).toBe('measured');
    expect(group.repeatInlineVolume).toEqual({
      distinctPullRequests: 1,
      singleReviewPullRequests: 1,
      repeatedPullRequests: 0,
      totalReviews: 1,
      totalInlineComments: 3,
      reconcilesWithMappedReport: true,
      pullRequests: [
        {
          repository: 'example/repo',
          pullRequestNumber: 7,
          distinctReviews: 1,
          repeated: false,
          totalInlineComments: 3,
          minInlineCommentsPerReview: 3,
          maxInlineCommentsPerReview: 3,
        },
      ],
    });
  });

  it('keeps equal PR numbers in different repositories separate', () => {
    const first = receipt(1, [caseResult('a', 2), caseResult('b', 6)]);
    const second = receipt(2, [caseResult('c', 4)]);
    const report = presetRepeatInlineVolumeReport({
      evaluations: [evaluation(first), evaluation(second)],
      mappings: [
        mapping(first.runId, 'a', 'org-a/service', 42),
        mapping(first.runId, 'b', 'org-b/service', 42),
        mapping(second.runId, 'c', 'ORG-A/Service', 42),
      ],
    });

    const group = report.groups[0]!;
    expect(group.repeatInlineVolume).toEqual({
      distinctPullRequests: 2,
      singleReviewPullRequests: 1,
      repeatedPullRequests: 1,
      totalReviews: 3,
      totalInlineComments: 12,
      reconcilesWithMappedReport: true,
      pullRequests: [
        {
          repository: 'org-a/service',
          pullRequestNumber: 42,
          distinctReviews: 2,
          repeated: true,
          totalInlineComments: 6,
          minInlineCommentsPerReview: 2,
          maxInlineCommentsPerReview: 4,
        },
        {
          repository: 'org-b/service',
          pullRequestNumber: 42,
          distinctReviews: 1,
          repeated: false,
          totalInlineComments: 6,
          minInlineCommentsPerReview: 6,
          maxInlineCommentsPerReview: 6,
        },
      ],
    });
  });

  it('isolates groups by corpus and versioned configuration', () => {
    const deep: Config = { ...configuration, preset: 'deep', presetVersion: '2' };
    const r1 = receipt(1, [caseResult('a', 1)], configuration, 'completed', 'corpus-a');
    const r2 = receipt(2, [caseResult('b', 5)], deep, 'completed', 'corpus-a');
    const r3 = receipt(3, [caseResult('c', 9)], configuration, 'completed', 'corpus-b');

    const report = presetRepeatInlineVolumeReport({
      evaluations: [evaluation(r1, configuration), evaluation(r2, deep), evaluation(r3)],
      mappings: [
        mapping(r1.runId, 'a', 'example/repo', 10, configuration.preset),
        mapping(r2.runId, 'b', 'example/repo', 10, deep.preset),
        mapping(r3.runId, 'c', 'example/repo', 10, configuration.preset),
      ],
    });

    expect(report.groups).toHaveLength(3);
    for (const group of report.groups) {
      expect(group.repeatInlineVolumeStatus).toBe('measured');
      expect(group.repeatInlineVolume?.distinctPullRequests).toBe(1);
      expect(group.repeatInlineVolume?.singleReviewPullRequests).toBe(1);
      expect(group.repeatInlineVolume?.repeatedPullRequests).toBe(0);
      expect(group.repeatInlineVolume?.reconcilesWithMappedReport).toBe(true);
    }
  });

  it('withholds repeat volume summary when any completed case is unmapped', () => {
    const first = receipt(1, [caseResult('a', 3), caseResult('b', 1)]);
    const report = presetRepeatInlineVolumeReport({
      evaluations: [evaluation(first)],
      mappings: [mapping(first.runId, 'a', 'example/repo', 10)],
    });

    const group = report.groups[0]!;
    expect(group.inlineCommentCoverage).toMatchObject({
      completedCases: 2,
      mappedCases: 1,
      unmappedCases: 1,
      complete: false,
    });
    expect(group.repeatInlineVolume).toBeNull();
    expect(group.repeatInlineVolumeStatus).toBe('not_measured');
  });

  it('produces identical results regardless of input run order', () => {
    const first = receipt(1, [caseResult('a', 2)]);
    const second = receipt(2, [caseResult('b', 7)]);
    const mappings = [
      mapping(first.runId, 'a', 'example/repo', 10),
      mapping(second.runId, 'b', 'example/repo', 10),
    ];

    const forward = presetRepeatInlineVolumeReport({
      evaluations: [evaluation(first), evaluation(second)],
      mappings,
    });
    const reversed = presetRepeatInlineVolumeReport({
      evaluations: [evaluation(second), evaluation(first)],
      mappings: [...mappings].reverse(),
    });

    expect(forward.groups[0]!.repeatInlineVolume).toEqual(reversed.groups[0]!.repeatInlineVolume);
  });
});
