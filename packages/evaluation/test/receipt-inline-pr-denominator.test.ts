import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import {
  mappedInlineCommentsReport,
  type EvaluationCasePullRequestMapping,
} from '../src/mapped-inline-comments.js';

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
    replayed?: boolean;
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
    replayed: options.replayed ?? false,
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

describe('mapped inline comments report', () => {
  it('divides by distinct mapped PRs when two cases belong to one PR and keeps case-based metric untouched', () => {
    const r = receipt(1, [caseResult('case-a', 2), caseResult('case-b', 4)]);
    const report = mappedInlineCommentsReport({
      evaluations: [evaluation(r)],
      mappings: [
        mapping(r.runId, 'case-a', 'org/repo', 42),
        mapping(r.runId, 'case-b', 'ORG/REPO', 42),
      ],
    });

    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]).toMatchObject({
      completedRuns: 1,
      completedCases: 2,
      metrics: {
        inlineCommentsPerPr: 3,
      },
      inlineCommentCoverage: {
        completedCases: 2,
        mappedCases: 2,
        unmappedCases: 0,
        distinctPullRequests: 1,
        complete: true,
      },
      totalInlineComments: 6,
      inlineCommentsPerMappedPr: 6,
      inlineCommentsPerMappedPrStatus: 'measured',
      timeToFirstReviewStatus: 'not_measured',
      costPerPrStatus: 'not_measured',
    });
  });

  it('treats the same PR number in different repositories as distinct PRs', () => {
    const r = receipt(1, [caseResult('case-a', 2), caseResult('case-b', 4)]);
    const report = mappedInlineCommentsReport({
      evaluations: [evaluation(r)],
      mappings: [
        mapping(r.runId, 'case-a', 'org/repo-one', 7),
        mapping(r.runId, 'case-b', 'org/repo-two', 7),
      ],
    });

    expect(report.groups[0]).toMatchObject({
      inlineCommentCoverage: {
        completedCases: 2,
        mappedCases: 2,
        unmappedCases: 0,
        distinctPullRequests: 2,
        complete: true,
      },
      totalInlineComments: 6,
      inlineCommentsPerMappedPr: 3,
      inlineCommentsPerMappedPrStatus: 'measured',
    });
  });

  it('counts the same PR once per completed run in a group', () => {
    const first = receipt(1, [caseResult('case-a', 3)]);
    const second = receipt(2, [caseResult('case-a', 3)]);
    const report = mappedInlineCommentsReport({
      evaluations: [evaluation(first), evaluation(second)],
      mappings: [
        mapping(first.runId, 'case-a', 'org/repo', 42),
        mapping(second.runId, 'case-a', 'ORG/REPO', 42),
      ],
    });

    expect(report.groups[0]).toMatchObject({
      completedRuns: 2,
      completedCases: 2,
      inlineCommentCoverage: {
        completedCases: 2,
        mappedCases: 2,
        unmappedCases: 0,
        distinctPullRequests: 2,
        complete: true,
      },
      totalInlineComments: 6,
      inlineCommentsPerMappedPr: 3,
      inlineCommentsPerMappedPrStatus: 'measured',
    });
  });

  it('counts replayed receipts once per completed case', () => {
    const r = receipt(1, [caseResult('case-a', 3)]);
    const replayed = { ...r, replayed: true };
    const report = mappedInlineCommentsReport({
      evaluations: [evaluation(r), evaluation(replayed)],
      mappings: [mapping(r.runId, 'case-a', 'org/repo', 10)],
    });

    expect(report.groups[0]).toMatchObject({
      completedRuns: 1,
      completedCases: 1,
      inlineCommentCoverage: {
        completedCases: 1,
        mappedCases: 1,
        unmappedCases: 0,
        distinctPullRequests: 1,
        complete: true,
      },
      totalInlineComments: 3,
      inlineCommentsPerMappedPr: 3,
      inlineCommentsPerMappedPrStatus: 'measured',
    });
  });

  it('reports zero inline comments per mapped PR as measured zero', () => {
    const r = receipt(1, [caseResult('clean-a', 0), caseResult('clean-b', 0)]);
    const report = mappedInlineCommentsReport({
      evaluations: [evaluation(r)],
      mappings: [
        mapping(r.runId, 'clean-a', 'org/repo', 1),
        mapping(r.runId, 'clean-b', 'org/repo', 2),
      ],
    });

    expect(report.groups[0]).toMatchObject({
      inlineCommentCoverage: {
        completedCases: 2,
        mappedCases: 2,
        unmappedCases: 0,
        distinctPullRequests: 2,
        complete: true,
      },
      totalInlineComments: 0,
      inlineCommentsPerMappedPr: 0,
      inlineCommentsPerMappedPrStatus: 'measured',
    });
  });

  it('separates groups by corpus and versioned agent, preset and model', () => {
    const v2: RecordedConfiguration = { ...baseConfig, presetVersion: '2', modelVersion: '2' };
    const r1 = receipt(1, [caseResult('case-a', 2)]);
    const r2 = receipt(2, [caseResult('case-b', 5)], { configuration: v2 });
    const r3 = receipt(3, [caseResult('case-c', 1)], { corpus: 'other-corpus' });

    const report = mappedInlineCommentsReport({
      evaluations: [evaluation(r1), evaluation(r2), evaluation(r3)],
      mappings: [
        mapping(r1.runId, 'case-a', 'org/repo', 1),
        mapping(r2.runId, 'case-b', 'org/repo', 1),
        mapping(r3.runId, 'case-c', 'org/repo', 1),
      ],
    });

    expect(report.groups).toHaveLength(3);
    expect(report.groups.map((g) => g.inlineCommentsPerMappedPr).sort()).toEqual([1, 2, 5]);
  });

  it('withholds the ratio and reports missing coverage when mappings are incomplete', () => {
    const r = receipt(1, [caseResult('case-a', 2), caseResult('case-b', 4)]);
    const report = mappedInlineCommentsReport({
      evaluations: [evaluation(r)],
      mappings: [mapping(r.runId, 'case-a', 'org/repo', 42)],
    });

    expect(report.groups[0]).toMatchObject({
      metrics: {
        inlineCommentsPerPr: 3,
      },
      inlineCommentCoverage: {
        completedCases: 2,
        mappedCases: 1,
        unmappedCases: 1,
        distinctPullRequests: 1,
        complete: false,
      },
      totalInlineComments: 6,
      inlineCommentsPerMappedPr: null,
      inlineCommentsPerMappedPrStatus: 'not_measured',
    });
  });

  it('excludes cancelled runs from counts and withholds the ratio when no completed cases exist', () => {
    const cancelled = receipt(1, [caseResult('case-a', 2)], { status: 'cancelled' });
    const report = mappedInlineCommentsReport({
      evaluations: [evaluation(cancelled)],
      mappings: [],
    });

    expect(report.groups[0]).toMatchObject({
      completedRuns: 0,
      completedCases: 0,
      incompleteRuns: [{ runId: cancelled.runId, status: 'cancelled' }],
      inlineCommentCoverage: {
        completedCases: 0,
        mappedCases: 0,
        unmappedCases: 0,
        distinctPullRequests: 0,
        complete: false,
      },
      totalInlineComments: 0,
      inlineCommentsPerMappedPr: null,
      inlineCommentsPerMappedPrStatus: 'not_measured',
    });

    expect(() =>
      mappedInlineCommentsReport({
        evaluations: [evaluation(cancelled)],
        mappings: [mapping(cancelled.runId, 'case-a', 'org/repo', 42)],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
  });

  it('rejects duplicate, conflicting, mismatched and malformed mappings', () => {
    const r = receipt(1, [caseResult('case-a', 2)]);
    const valid = mapping(r.runId, 'case-a', 'org/repo', 42);
    const base = { evaluations: [evaluation(r)] };

    expect(() => mappedInlineCommentsReport({ ...base, mappings: [valid, valid] })).toThrow(
      'Invalid evaluation case pull-request mapping',
    );
    expect(() =>
      mappedInlineCommentsReport({
        ...base,
        mappings: [valid, { ...valid, pullRequestNumber: 43 }],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
    expect(() =>
      mappedInlineCommentsReport({
        ...base,
        mappings: [valid, { ...valid, repository: 'org/other' }],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
    expect(() =>
      mappedInlineCommentsReport({ ...base, mappings: [{ ...valid, preset: 'deep' }] }),
    ).toThrow('Invalid evaluation case pull-request mapping');
    expect(() =>
      mappedInlineCommentsReport({ ...base, mappings: [{ ...valid, repository: '   ' }] }),
    ).toThrow('Invalid evaluation case pull-request mapping');
    expect(() =>
      mappedInlineCommentsReport({ ...base, mappings: [{ ...valid, pullRequestNumber: 0 }] }),
    ).toThrow('Invalid evaluation case pull-request mapping');
    expect(() =>
      mappedInlineCommentsReport({ ...base, mappings: [{ ...valid, caseId: 'missing' }] }),
    ).toThrow('Invalid evaluation case pull-request mapping');
    expect(() =>
      mappedInlineCommentsReport({
        ...base,
        mappings: [{ ...valid, evaluationRunId: '00000000-0000-4000-8000-999999999999' }],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
  });

  it('rejects conflicting receipts for the same run and invalid top-level input', () => {
    const first = receipt(1, [caseResult('case-a', 1)]);
    const conflicting = receipt(1, [caseResult('case-a', 2)]);
    expect(() =>
      mappedInlineCommentsReport({
        evaluations: [evaluation(first), evaluation(conflicting)],
        mappings: [mapping(first.runId, 'case-a', 'org/repo', 1)],
      }),
    ).toThrow('Conflicting receipts');
    expect(() =>
      mappedInlineCommentsReport(
        null as unknown as Parameters<typeof mappedInlineCommentsReport>[0],
      ),
    ).toThrow('Invalid mapped inline comments input');
  });
});
