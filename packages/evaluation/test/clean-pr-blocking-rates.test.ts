import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import {
  cleanPrBlockingRatesReport,
  type EvaluationCasePullRequestMapping,
} from '../src/clean-pr-blocking-rates.js';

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

function caseResult(
  caseId: string,
  options: {
    clean: boolean;
    falseBlock?: boolean;
    advisoryFindings?: number;
    truePositives?: number;
    falsePositives?: number;
    falseNegatives?: number;
    blockingTruePositives?: number;
    blockingFalsePositives?: number;
    inlineComments?: number;
  },
): EvaluationCaseResult {
  const falseBlock = options.falseBlock ?? false;
  const advisory = options.advisoryFindings ?? 0;
  const truePositives = options.truePositives ?? (options.clean ? 0 : 1);
  const falsePositives = options.falsePositives ?? (falseBlock ? 1 : advisory);
  const falseNegatives = options.falseNegatives ?? 0;
  const blockingTruePositives = options.blockingTruePositives ?? 0;
  const blockingFalsePositives = options.blockingFalsePositives ?? (falseBlock ? 1 : 0);
  const expectedFindings = truePositives + falseNegatives;
  const actualFindings = truePositives + falsePositives;
  const inlineComments = options.inlineComments ?? actualFindings;
  return {
    caseId,
    caseDigest: hash(caseId),
    headDigest: hash('head'),
    resultDigest: hash(
      `result-${caseId}-${String(options.clean)}-${String(falseBlock)}-${String(advisory)}-${String(inlineComments)}`,
    ),
    status: 'completed',
    truePositives,
    falsePositives,
    falseNegatives,
    blockingTruePositives,
    blockingFalsePositives,
    expectedFindings,
    actualFindings,
    clean: options.clean,
    falseBlock,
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

describe('clean PR blocking rates report', () => {
  it('counts a mapped clean PR once when two associated cases false-block and preserves case metrics', () => {
    const r = receipt(1, [
      caseResult('case-a', { clean: true, falseBlock: true }),
      caseResult('case-b', { clean: true, falseBlock: true }),
    ]);
    const report = cleanPrBlockingRatesReport({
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
        cleanCases: 2,
        falseBlocks: 2,
        falseBlockRate: 1,
      },
      cleanPullRequestCoverage: {
        completedCases: 2,
        mappedCases: 2,
        unmappedCases: 0,
        distinctPullRequests: 1,
        complete: true,
      },
      cleanPullRequests: 1,
      excludedPullRequests: 0,
      falseBlockedPullRequests: 1,
      cleanPullRequestFalseBlockRate: 1,
      cleanPullRequestFalseBlockRateStatus: 'measured',
      timeToFirstReviewStatus: 'not_measured',
      costPerPrStatus: 'not_measured',
    });
  });

  it('does not count a clean PR with only advisory findings as false-blocked', () => {
    const r = receipt(1, [
      caseResult('clean-advisory', { clean: true, falseBlock: false, advisoryFindings: 2 }),
      caseResult('clean-blocked', { clean: true, falseBlock: true }),
    ]);
    const report = cleanPrBlockingRatesReport({
      evaluations: [evaluation(r)],
      mappings: [
        mapping(r.runId, 'clean-advisory', 'org/repo', 1),
        mapping(r.runId, 'clean-blocked', 'org/repo', 2),
      ],
    });

    expect(report.groups[0]).toMatchObject({
      metrics: {
        cleanCases: 2,
        falseBlocks: 1,
        falseBlockRate: 0.5,
      },
      cleanPullRequestCoverage: {
        completedCases: 2,
        mappedCases: 2,
        unmappedCases: 0,
        distinctPullRequests: 2,
        complete: true,
      },
      cleanPullRequests: 2,
      excludedPullRequests: 0,
      falseBlockedPullRequests: 1,
      cleanPullRequestFalseBlockRate: 0.5,
      cleanPullRequestFalseBlockRateStatus: 'measured',
    });
  });

  it('excludes a mixed PR even when its clean case false-blocks', () => {
    const r = receipt(1, [
      caseResult('mixed-clean-blocked', { clean: true, falseBlock: true }),
      caseResult('mixed-seeded', { clean: false }),
      caseResult('pure-clean', { clean: true, falseBlock: false }),
    ]);
    const report = cleanPrBlockingRatesReport({
      evaluations: [evaluation(r)],
      mappings: [
        mapping(r.runId, 'mixed-clean-blocked', 'org/repo', 10),
        mapping(r.runId, 'mixed-seeded', 'org/repo', 10),
        mapping(r.runId, 'pure-clean', 'org/repo', 11),
      ],
    });

    expect(report.groups[0]).toMatchObject({
      metrics: {
        cleanCases: 2,
        falseBlocks: 1,
        falseBlockRate: 0.5,
      },
      cleanPullRequestCoverage: {
        completedCases: 3,
        mappedCases: 3,
        unmappedCases: 0,
        distinctPullRequests: 2,
        complete: true,
      },
      cleanPullRequests: 1,
      excludedPullRequests: 1,
      falseBlockedPullRequests: 0,
      cleanPullRequestFalseBlockRate: 0,
      cleanPullRequestFalseBlockRateStatus: 'measured',
    });
  });

  it('withholds the overall rate when all mapped PRs are seeded or mixed (zero clean PRs)', () => {
    const r = receipt(1, [
      caseResult('seeded-a', { clean: false }),
      caseResult('mixed-clean', { clean: true, falseBlock: false }),
      caseResult('mixed-seeded', { clean: false }),
    ]);
    const report = cleanPrBlockingRatesReport({
      evaluations: [evaluation(r)],
      mappings: [
        mapping(r.runId, 'seeded-a', 'org/repo', 1),
        mapping(r.runId, 'mixed-clean', 'org/repo', 2),
        mapping(r.runId, 'mixed-seeded', 'org/repo', 2),
      ],
    });

    expect(report.groups[0]).toMatchObject({
      metrics: {
        cleanCases: 1,
        falseBlocks: 0,
        falseBlockRate: 0,
      },
      cleanPullRequestCoverage: {
        completedCases: 3,
        mappedCases: 3,
        unmappedCases: 0,
        distinctPullRequests: 2,
        complete: true,
      },
      cleanPullRequests: 0,
      excludedPullRequests: 2,
      falseBlockedPullRequests: 0,
      cleanPullRequestFalseBlockRate: null,
      cleanPullRequestFalseBlockRateStatus: 'not_measured',
    });
  });

  it('treats repeated PR numbers in different repositories as distinct PRs', () => {
    const r = receipt(1, [
      caseResult('repo-one-clean', { clean: true, falseBlock: true }),
      caseResult('repo-two-clean', { clean: true, falseBlock: false }),
    ]);
    const report = cleanPrBlockingRatesReport({
      evaluations: [evaluation(r)],
      mappings: [
        mapping(r.runId, 'repo-one-clean', 'org/repo-one', 7),
        mapping(r.runId, 'repo-two-clean', 'org/repo-two', 7),
      ],
    });

    expect(report.groups[0]).toMatchObject({
      cleanPullRequestCoverage: {
        completedCases: 2,
        mappedCases: 2,
        unmappedCases: 0,
        distinctPullRequests: 2,
        complete: true,
      },
      cleanPullRequests: 2,
      excludedPullRequests: 0,
      falseBlockedPullRequests: 1,
      cleanPullRequestFalseBlockRate: 0.5,
      cleanPullRequestFalseBlockRateStatus: 'measured',
    });
  });

  it('scopes PR identity per completed run within a group', () => {
    const first = receipt(1, [caseResult('case-a', { clean: true, falseBlock: true })]);
    const second = receipt(2, [caseResult('case-a', { clean: true, falseBlock: false })]);
    const report = cleanPrBlockingRatesReport({
      evaluations: [evaluation(first), evaluation(second)],
      mappings: [
        mapping(first.runId, 'case-a', 'org/repo', 42),
        mapping(second.runId, 'case-a', 'ORG/REPO', 42),
      ],
    });

    expect(report.groups[0]).toMatchObject({
      completedRuns: 2,
      completedCases: 2,
      cleanPullRequestCoverage: {
        completedCases: 2,
        mappedCases: 2,
        unmappedCases: 0,
        distinctPullRequests: 2,
        complete: true,
      },
      cleanPullRequests: 2,
      excludedPullRequests: 0,
      falseBlockedPullRequests: 1,
      cleanPullRequestFalseBlockRate: 0.5,
      cleanPullRequestFalseBlockRateStatus: 'measured',
    });
  });

  it('deduplicates exact replayed receipts', () => {
    const r = receipt(1, [caseResult('case-a', { clean: true, falseBlock: true })]);
    const replayed = { ...r, replayed: true };
    const report = cleanPrBlockingRatesReport({
      evaluations: [evaluation(r), evaluation(replayed)],
      mappings: [mapping(r.runId, 'case-a', 'org/repo', 10)],
    });

    expect(report.groups[0]).toMatchObject({
      completedRuns: 1,
      completedCases: 1,
      metrics: {
        cleanCases: 1,
        falseBlocks: 1,
        falseBlockRate: 1,
      },
      cleanPullRequestCoverage: {
        completedCases: 1,
        mappedCases: 1,
        unmappedCases: 0,
        distinctPullRequests: 1,
        complete: true,
      },
      cleanPullRequests: 1,
      excludedPullRequests: 0,
      falseBlockedPullRequests: 1,
      cleanPullRequestFalseBlockRate: 1,
      cleanPullRequestFalseBlockRateStatus: 'measured',
    });
  });

  it('separates groups by corpus and versioned agent, preset and model', () => {
    const v2: RecordedConfiguration = { ...baseConfig, presetVersion: '2', modelVersion: '2' };
    const r1 = receipt(1, [caseResult('case-a', { clean: true, falseBlock: false })]);
    const r2 = receipt(2, [caseResult('case-b', { clean: true, falseBlock: true })], {
      configuration: v2,
    });
    const r3 = receipt(3, [caseResult('case-c', { clean: false })], { corpus: 'other-corpus' });

    const report = cleanPrBlockingRatesReport({
      evaluations: [evaluation(r1), evaluation(r2), evaluation(r3)],
      mappings: [
        mapping(r1.runId, 'case-a', 'org/repo', 1),
        mapping(r2.runId, 'case-b', 'org/repo', 1),
        mapping(r3.runId, 'case-c', 'org/repo', 1),
      ],
    });

    expect(report.groups).toHaveLength(3);
    expect(report.groups.map((g) => g.cleanPullRequestFalseBlockRate).sort()).toEqual([0, 1, null]);
  });

  it('withholds the overall rate when mapping coverage is incomplete', () => {
    const r = receipt(1, [
      caseResult('case-a', { clean: true, falseBlock: true }),
      caseResult('case-b', { clean: true, falseBlock: false }),
    ]);
    const report = cleanPrBlockingRatesReport({
      evaluations: [evaluation(r)],
      mappings: [mapping(r.runId, 'case-a', 'org/repo', 42)],
    });

    expect(report.groups[0]).toMatchObject({
      metrics: {
        cleanCases: 2,
        falseBlocks: 1,
        falseBlockRate: 0.5,
      },
      cleanPullRequestCoverage: {
        completedCases: 2,
        mappedCases: 1,
        unmappedCases: 1,
        distinctPullRequests: 1,
        complete: false,
      },
      cleanPullRequests: 1,
      excludedPullRequests: 0,
      falseBlockedPullRequests: 1,
      cleanPullRequestFalseBlockRate: null,
      cleanPullRequestFalseBlockRateStatus: 'not_measured',
    });
  });

  it('excludes cancelled and failed runs from counts and rejects mappings to them', () => {
    const cancelled = receipt(1, [caseResult('case-a', { clean: true, falseBlock: true })], {
      status: 'cancelled',
    });
    const report = cleanPrBlockingRatesReport({
      evaluations: [evaluation(cancelled)],
      mappings: [],
    });

    expect(report.groups[0]).toMatchObject({
      completedRuns: 0,
      completedCases: 0,
      metrics: null,
      incompleteRuns: [{ runId: cancelled.runId, status: 'cancelled' }],
      cleanPullRequestCoverage: {
        completedCases: 0,
        mappedCases: 0,
        unmappedCases: 0,
        distinctPullRequests: 0,
        complete: false,
      },
      cleanPullRequests: 0,
      excludedPullRequests: 0,
      falseBlockedPullRequests: 0,
      cleanPullRequestFalseBlockRate: null,
      cleanPullRequestFalseBlockRateStatus: 'not_measured',
    });

    expect(() =>
      cleanPrBlockingRatesReport({
        evaluations: [evaluation(cancelled)],
        mappings: [mapping(cancelled.runId, 'case-a', 'org/repo', 42)],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
  });

  it('rejects duplicate, conflicting, mismatched and malformed mappings', () => {
    const r = receipt(1, [caseResult('case-a', { clean: true, falseBlock: false })]);
    const valid = mapping(r.runId, 'case-a', 'org/repo', 42);
    const base = { evaluations: [evaluation(r)] };

    expect(() => cleanPrBlockingRatesReport({ ...base, mappings: [valid, valid] })).toThrow(
      'Invalid evaluation case pull-request mapping',
    );
    expect(() =>
      cleanPrBlockingRatesReport({
        ...base,
        mappings: [valid, { ...valid, pullRequestNumber: 43 }],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
    expect(() =>
      cleanPrBlockingRatesReport({
        ...base,
        mappings: [valid, { ...valid, repository: 'org/other' }],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
    expect(() =>
      cleanPrBlockingRatesReport({ ...base, mappings: [{ ...valid, preset: 'deep' }] }),
    ).toThrow('Invalid evaluation case pull-request mapping');
    expect(() =>
      cleanPrBlockingRatesReport({ ...base, mappings: [{ ...valid, repository: '   ' }] }),
    ).toThrow('Invalid evaluation case pull-request mapping');
    expect(() =>
      cleanPrBlockingRatesReport({ ...base, mappings: [{ ...valid, pullRequestNumber: 0 }] }),
    ).toThrow('Invalid evaluation case pull-request mapping');
    expect(() =>
      cleanPrBlockingRatesReport({ ...base, mappings: [{ ...valid, caseId: 'missing' }] }),
    ).toThrow('Invalid evaluation case pull-request mapping');
    expect(() =>
      cleanPrBlockingRatesReport({
        ...base,
        mappings: [{ ...valid, evaluationRunId: '00000000-0000-4000-8000-999999999999' }],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
  });

  it('rejects conflicting receipts for the same run and invalid top-level input', () => {
    const first = receipt(1, [caseResult('case-a', { clean: true, falseBlock: false })]);
    const conflicting = receipt(1, [caseResult('case-a', { clean: true, falseBlock: true })]);
    expect(() =>
      cleanPrBlockingRatesReport({
        evaluations: [evaluation(first), evaluation(conflicting)],
        mappings: [mapping(first.runId, 'case-a', 'org/repo', 1)],
      }),
    ).toThrow('Conflicting receipts');
    expect(() =>
      cleanPrBlockingRatesReport(
        null as unknown as Parameters<typeof cleanPrBlockingRatesReport>[0],
      ),
    ).toThrow('Invalid clean PR blocking rates input');
  });
});
