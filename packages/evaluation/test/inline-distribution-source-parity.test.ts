import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { inlineVolumeDistributionReport } from '../src/inline-volume-distribution.js';
import type { EvaluationCasePullRequestMapping } from '../src/mapped-inline-comments.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const hash = (value: string) => evaluationDocumentDigest(value);

const baseConfig: RecordedConfiguration = {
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

function caseResult(caseId: string, inlineComments: number): EvaluationCaseResult {
  return {
    caseId,
    caseDigest: hash(caseId),
    headDigest: hash('head'),
    resultDigest: hash(`result-${caseId}-${inlineComments}`),
    status: 'completed',
    truePositives: inlineComments > 0 ? 1 : 0,
    falsePositives: inlineComments > 1 ? inlineComments - 1 : 0,
    falseNegatives: 0,
    blockingTruePositives: inlineComments > 0 ? 1 : 0,
    blockingFalsePositives: 0,
    expectedFindings: inlineComments > 0 ? 1 : 0,
    actualFindings: inlineComments,
    clean: inlineComments === 0,
    falseBlock: false,
    inlineComments,
    elapsedMs: 10,
    inputTokens: 2,
    outputTokens: 1,
  };
}

function receipt(
  id: number,
  results: EvaluationCaseResult[],
  options: {
    configuration?: RecordedConfiguration;
    corpus?: string;
    status?: 'completed' | 'cancelled' | 'failed';
  } = {},
): EvaluationReceipt {
  const configuration = options.configuration ?? baseConfig;
  const status = options.status ?? 'completed';
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(results) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash(options.corpus ?? 'corpus'),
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

const evaluation = (
  r: EvaluationReceipt,
  configuration = r.configuration as RecordedConfiguration,
) => ({
  receipt: r,
  configuration,
});

const mapping = (
  evaluationRunId: string,
  caseId: string,
  repository: string,
  pullRequestNumber: number,
  preset = baseConfig.preset,
): EvaluationCasePullRequestMapping => ({
  evaluationRunId,
  caseId,
  repository,
  pullRequestNumber,
  preset,
});

function withInheritedIterator<T>(items: T[], alternate: T[], onIterate: () => void): T[] {
  const prototype = Object.create(Array.prototype) as T[];
  Object.defineProperty(prototype, Symbol.iterator, {
    configurable: true,
    value() {
      onIterate();
      return alternate[Symbol.iterator]();
    },
  });
  Object.setPrototypeOf(items, prototype);
  return items;
}

function assertMeasuredGroupReconstructs(
  report: ReturnType<typeof inlineVolumeDistributionReport>,
) {
  for (const group of report.groups) {
    if (!group.inlineCommentCoverage.complete) {
      expect(group.inlineVolumeDistribution).toBeNull();
      expect(group.inlineVolumeDistributionStatus).toBe('not_measured');
      continue;
    }

    expect(group.inlineVolumeDistributionStatus).toBe('measured');
    const distribution = group.inlineVolumeDistribution!;
    const reconstructedReviews = distribution.frequencies.reduce(
      (sum, entry) => sum + entry.reviews,
      0,
    );
    const reconstructedInlineComments = distribution.frequencies.reduce(
      (sum, entry) => sum + entry.inlineComments * entry.reviews,
      0,
    );

    expect(reconstructedReviews).toBe(distribution.reviews);
    expect(reconstructedReviews).toBe(group.inlineCommentCoverage.distinctPullRequests);
    expect(reconstructedInlineComments).toBe(group.totalInlineComments);
    expect(group.inlineCommentsPerMappedPr).toBe(
      reconstructedInlineComments / reconstructedReviews,
    );
  }
}

describe('inlineVolumeDistributionReport source parity', () => {
  it('ignores inherited custom iteration on mappings that would swap PR assignments', () => {
    const r = receipt(1, [caseResult('case-a', 1), caseResult('case-b', 4)]);
    const authenticMappings = [
      mapping(r.runId, 'case-a', 'org/repo', 10),
      mapping(r.runId, 'case-b', 'org/repo', 20),
    ];
    // Alternate iterator exchanges PR assignments so case-b appears on PR 10 and case-a on PR 20.
    const swappedMappings = [
      mapping(r.runId, 'case-a', 'org/repo', 20),
      mapping(r.runId, 'case-b', 'org/repo', 10),
    ];
    let iteratorCalls = 0;
    const mappings = withInheritedIterator(authenticMappings, swappedMappings, () => {
      iteratorCalls += 1;
    });

    const report = inlineVolumeDistributionReport({
      evaluations: [evaluation(r)],
      mappings,
    });

    expect(iteratorCalls).toBe(0);
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]!.inlineVolumeDistribution).toEqual({
      reviews: 2,
      frequencies: [
        { inlineComments: 1, reviews: 1 },
        { inlineComments: 4, reviews: 1 },
      ],
      maximum: {
        inlineComments: 4,
        pullRequests: [{ evaluationRunId: r.runId, repository: 'org/repo', pullRequestNumber: 20 }],
      },
    });
    assertMeasuredGroupReconstructs(report);
  });

  it('ignores inherited custom iteration on evaluations that would swap receipt counts', () => {
    const r1 = receipt(1, [caseResult('case-a', 2)]);
    const swappedR1 = receipt(1, [caseResult('case-a', 99)]);
    let iteratorCalls = 0;
    const evaluations = withInheritedIterator([evaluation(r1)], [evaluation(swappedR1)], () => {
      iteratorCalls += 1;
    });

    const report = inlineVolumeDistributionReport({
      evaluations,
      mappings: [mapping(r1.runId, 'case-a', 'org/repo', 10)],
    });

    expect(iteratorCalls).toBe(0);
    expect(report.groups[0]!.totalInlineComments).toBe(2);
    expect(report.groups[0]!.inlineVolumeDistribution).toEqual({
      reviews: 1,
      frequencies: [{ inlineComments: 2, reviews: 1 }],
      maximum: {
        inlineComments: 2,
        pullRequests: [
          { evaluationRunId: r1.runId, repository: 'org/repo', pullRequestNumber: 10 },
        ],
      },
    });
    assertMeasuredGroupReconstructs(report);
  });

  it('handles a valid cross-run repeat, multiple cases on one PR, and tied maxima', () => {
    const deep: RecordedConfiguration = { ...baseConfig, preset: 'deep', presetVersion: '2' };
    const r1 = receipt(1, [caseResult('a', 2), caseResult('b', 3)]); // PR 10 -> 5 comments (2 cases)
    const r2 = receipt(2, [caseResult('c', 5)]); // PR 10 repeated in run 2 -> 5 comments (tie!)
    const r3 = receipt(3, [caseResult('d', 0)]); // PR 11 -> 0 comments
    const r4 = receipt(4, [caseResult('e', 3)], { configuration: deep }); // deep PR 20 -> 3 comments
    const r5 = receipt(5, [caseResult('f', 1), caseResult('g', 2)], { configuration: deep }); // deep PR 21 -> 3 comments (tie!)

    const report = inlineVolumeDistributionReport({
      evaluations: [
        evaluation(r1),
        evaluation(r2),
        evaluation(r3),
        evaluation(r4, deep),
        evaluation(r5, deep),
      ],
      mappings: [
        mapping(r1.runId, 'a', 'Org/Repo', 10),
        mapping(r1.runId, 'b', 'org/repo', 10),
        mapping(r2.runId, 'c', 'org/repo', 10),
        mapping(r3.runId, 'd', 'org/repo', 11),
        mapping(r4.runId, 'e', 'org/repo', 20, deep.preset),
        mapping(r5.runId, 'f', 'org/repo', 21, deep.preset),
        mapping(r5.runId, 'g', 'ORG/REPO', 21, deep.preset),
      ],
    });

    expect(report.groups).toHaveLength(2);
    const standardGroup = report.groups.find((g) => g.configuration.preset === 'standard')!;
    expect(standardGroup.inlineVolumeDistribution).toEqual({
      reviews: 3,
      frequencies: [
        { inlineComments: 0, reviews: 1 },
        { inlineComments: 5, reviews: 2 },
      ],
      maximum: {
        inlineComments: 5,
        pullRequests: [
          { evaluationRunId: r1.runId, repository: 'org/repo', pullRequestNumber: 10 },
          { evaluationRunId: r2.runId, repository: 'org/repo', pullRequestNumber: 10 },
        ],
      },
    });

    const deepGroup = report.groups.find((g) => g.configuration.preset === 'deep')!;
    expect(deepGroup.inlineVolumeDistribution).toEqual({
      reviews: 2,
      frequencies: [{ inlineComments: 3, reviews: 2 }],
      maximum: {
        inlineComments: 3,
        pullRequests: [
          { evaluationRunId: r4.runId, repository: 'org/repo', pullRequestNumber: 20 },
          { evaluationRunId: r5.runId, repository: 'org/repo', pullRequestNumber: 21 },
        ],
      },
    });

    assertMeasuredGroupReconstructs(report);
  });

  it('keeps distribution unavailable when any completed case is unmapped', () => {
    const r = receipt(1, [caseResult('case-a', 2), caseResult('case-b', 4)]);
    const report = inlineVolumeDistributionReport({
      evaluations: [evaluation(r)],
      mappings: [mapping(r.runId, 'case-a', 'org/repo', 10)],
    });

    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]).toMatchObject({
      inlineCommentCoverage: {
        completedCases: 2,
        mappedCases: 1,
        unmappedCases: 1,
        distinctPullRequests: 1,
        complete: false,
      },
      inlineCommentsPerMappedPr: null,
      inlineCommentsPerMappedPrStatus: 'not_measured',
      inlineVolumeDistribution: null,
      inlineVolumeDistributionStatus: 'not_measured',
    });
    assertMeasuredGroupReconstructs(report);
  });
});
