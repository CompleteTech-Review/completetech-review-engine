import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import {
  cleanPrAdvisoryBreakdownReport,
  type EvaluationCasePullRequestMapping,
} from '../src/clean-pr-advisory-breakdown.js';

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
    truePositives?: number;
    falsePositives?: number;
    falseNegatives?: number;
    blockingTruePositives?: number;
    blockingFalsePositives?: number;
    inlineComments?: number;
  },
): EvaluationCaseResult {
  const falseBlock = options.falseBlock ?? false;
  const truePositives = options.truePositives ?? (options.clean ? 0 : 1);
  const falsePositives = options.falsePositives ?? (falseBlock ? 1 : 0);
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
      `result-${caseId}-${String(options.clean)}-${String(falseBlock)}-${String(falsePositives)}-${String(blockingFalsePositives)}-${String(inlineComments)}`,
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

describe('clean PR advisory breakdown report', () => {
  it('counts several advisory-only cases on one clean PR once under advisoryOnlyPullRequests', () => {
    const r = receipt(1, [
      caseResult('adv-1', { clean: true, falsePositives: 2 }),
      caseResult('adv-2', { clean: true, falsePositives: 1 }),
    ]);
    const report = cleanPrAdvisoryBreakdownReport({
      evaluations: [evaluation(r)],
      mappings: [
        mapping(r.runId, 'adv-1', 'org/repo', 12),
        mapping(r.runId, 'adv-2', 'ORG/REPO', 12),
      ],
    });

    expect(report.version).toBe(1);
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]).toMatchObject({
      completedRuns: 1,
      completedCases: 2,
      metrics: {
        cleanCases: 2,
        falseBlocks: 0,
        falseBlockRate: 0,
        falsePositives: 3,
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
      falseBlockedPullRequests: 0,
      cleanPullRequestFalseBlockRate: 0,
      cleanPullRequestFalseBlockRateStatus: 'measured',
      cleanPullRequestAdvisoryBreakdown: {
        noFalsePositivePullRequests: 0,
        advisoryOnlyPullRequests: 1,
        falseBlockedPullRequests: 0,
        totalCleanPullRequests: 1,
        excludedPullRequests: 0,
        advisoryOnlyPullRequestRate: 1,
        status: 'measured',
      },
      unmapped: {
        completedCases: 0,
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
      },
    });
  });

  it('counts a false block alongside advisory findings once under falseBlockedPullRequests only', () => {
    const r = receipt(1, [
      caseResult('adv-case', { clean: true, falsePositives: 3 }),
      caseResult('block-case', {
        clean: true,
        falseBlock: true,
        falsePositives: 2,
        blockingFalsePositives: 1,
      }),
      caseResult('single-both', {
        clean: true,
        falseBlock: true,
        falsePositives: 4,
        blockingFalsePositives: 1,
      }),
    ]);
    const report = cleanPrAdvisoryBreakdownReport({
      evaluations: [evaluation(r)],
      mappings: [
        mapping(r.runId, 'adv-case', 'org/repo', 20),
        mapping(r.runId, 'block-case', 'org/repo', 20),
        mapping(r.runId, 'single-both', 'org/repo', 21),
      ],
    });

    const group = report.groups[0]!;
    expect(group).toMatchObject({
      metrics: {
        cleanCases: 3,
        falseBlocks: 2,
        falseBlockRate: 2 / 3,
        falsePositives: 9,
      },
      cleanPullRequests: 2,
      excludedPullRequests: 0,
      falseBlockedPullRequests: 2,
      cleanPullRequestFalseBlockRate: 1,
      cleanPullRequestFalseBlockRateStatus: 'measured',
      cleanPullRequestAdvisoryBreakdown: {
        noFalsePositivePullRequests: 0,
        advisoryOnlyPullRequests: 0,
        falseBlockedPullRequests: 2,
        totalCleanPullRequests: 2,
        excludedPullRequests: 0,
        advisoryOnlyPullRequestRate: 0,
        status: 'measured',
      },
    });
  });

  it('partitions clean PRs into quiet, advisory-only, and false-blocked and reconciles totals', () => {
    const r = receipt(1, [
      caseResult('quiet', { clean: true }),
      caseResult('adv-only', { clean: true, falsePositives: 2 }),
      caseResult('blocked', { clean: true, falseBlock: true }),
    ]);
    const report = cleanPrAdvisoryBreakdownReport({
      evaluations: [evaluation(r)],
      mappings: [
        mapping(r.runId, 'quiet', 'org/repo', 1),
        mapping(r.runId, 'adv-only', 'org/repo', 2),
        mapping(r.runId, 'blocked', 'org/repo', 3),
      ],
    });

    const group = report.groups[0]!;
    const breakdown = group.cleanPullRequestAdvisoryBreakdown;
    expect(breakdown).toEqual({
      noFalsePositivePullRequests: 1,
      advisoryOnlyPullRequests: 1,
      falseBlockedPullRequests: 1,
      totalCleanPullRequests: 3,
      excludedPullRequests: 0,
      advisoryOnlyPullRequestRate: 1 / 3,
      status: 'measured',
    });
    expect(
      breakdown.noFalsePositivePullRequests +
        breakdown.advisoryOnlyPullRequests +
        breakdown.falseBlockedPullRequests,
    ).toBe(group.cleanPullRequests);
    expect(group.cleanPullRequestFalseBlockRate).toBe(1 / 3);
    expect(group.cleanPullRequestFalseBlockRateStatus).toBe('measured');
    expect(group.timeToFirstReviewStatus).toBe('not_measured');
    expect(group.costPerPrStatus).toBe('not_measured');
  });

  it('keeps mixed PRs excluded even when clean cases on them have advisory findings or false blocks', () => {
    const r = receipt(1, [
      caseResult('mixed-clean-adv', { clean: true, falsePositives: 2 }),
      caseResult('mixed-clean-block', { clean: true, falseBlock: true }),
      caseResult('mixed-seeded', { clean: false }),
      caseResult('pure-quiet', { clean: true }),
    ]);
    const report = cleanPrAdvisoryBreakdownReport({
      evaluations: [evaluation(r)],
      mappings: [
        mapping(r.runId, 'mixed-clean-adv', 'org/repo', 10),
        mapping(r.runId, 'mixed-clean-block', 'org/repo', 10),
        mapping(r.runId, 'mixed-seeded', 'org/repo', 10),
        mapping(r.runId, 'pure-quiet', 'org/repo', 11),
      ],
    });

    expect(report.groups[0]).toMatchObject({
      metrics: {
        cleanCases: 3,
        falseBlocks: 1,
        falseBlockRate: 1 / 3,
      },
      cleanPullRequests: 1,
      excludedPullRequests: 1,
      falseBlockedPullRequests: 0,
      cleanPullRequestFalseBlockRate: 0,
      cleanPullRequestFalseBlockRateStatus: 'measured',
      cleanPullRequestAdvisoryBreakdown: {
        noFalsePositivePullRequests: 1,
        advisoryOnlyPullRequests: 0,
        falseBlockedPullRequests: 0,
        totalCleanPullRequests: 1,
        excludedPullRequests: 1,
        advisoryOnlyPullRequestRate: 0,
        status: 'measured',
      },
    });
  });

  it('discloses missing mappings and marks rates not_measured', () => {
    const r = receipt(1, [
      caseResult('mapped-adv', { clean: true, falsePositives: 1 }),
      caseResult('unmapped-block', { clean: true, falseBlock: true }),
    ]);
    const report = cleanPrAdvisoryBreakdownReport({
      evaluations: [evaluation(r)],
      mappings: [mapping(r.runId, 'mapped-adv', 'org/repo', 5)],
    });

    expect(report.groups[0]).toMatchObject({
      cleanPullRequestCoverage: {
        completedCases: 2,
        mappedCases: 1,
        unmappedCases: 1,
        distinctPullRequests: 1,
        complete: false,
      },
      cleanPullRequests: 1,
      excludedPullRequests: 0,
      falseBlockedPullRequests: 0,
      cleanPullRequestFalseBlockRate: null,
      cleanPullRequestFalseBlockRateStatus: 'not_measured',
      cleanPullRequestAdvisoryBreakdown: {
        noFalsePositivePullRequests: 0,
        advisoryOnlyPullRequests: 1,
        falseBlockedPullRequests: 0,
        totalCleanPullRequests: 1,
        excludedPullRequests: 0,
        advisoryOnlyPullRequestRate: null,
        status: 'not_measured',
      },
      unmapped: {
        completedCases: 1,
        truePositives: 0,
        falsePositives: 1,
        falseNegatives: 0,
      },
    });
  });

  it('withholds rates when zero clean PRs exist', () => {
    const r = receipt(1, [
      caseResult('seeded', { clean: false }),
      caseResult('mixed-clean', { clean: true, falsePositives: 1 }),
      caseResult('mixed-seeded', { clean: false }),
    ]);
    const report = cleanPrAdvisoryBreakdownReport({
      evaluations: [evaluation(r)],
      mappings: [
        mapping(r.runId, 'seeded', 'org/repo', 1),
        mapping(r.runId, 'mixed-clean', 'org/repo', 2),
        mapping(r.runId, 'mixed-seeded', 'org/repo', 2),
      ],
    });

    expect(report.groups[0]).toMatchObject({
      cleanPullRequests: 0,
      excludedPullRequests: 2,
      falseBlockedPullRequests: 0,
      cleanPullRequestFalseBlockRate: null,
      cleanPullRequestFalseBlockRateStatus: 'not_measured',
      cleanPullRequestAdvisoryBreakdown: {
        noFalsePositivePullRequests: 0,
        advisoryOnlyPullRequests: 0,
        falseBlockedPullRequests: 0,
        totalCleanPullRequests: 0,
        excludedPullRequests: 2,
        advisoryOnlyPullRequestRate: null,
        status: 'not_measured',
      },
    });
  });

  it('deduplicates exact duplicate replay receipts without double-counting', () => {
    const r = receipt(1, [caseResult('adv', { clean: true, falsePositives: 2 })]);
    const replayed = { ...r, replayed: true };
    const report = cleanPrAdvisoryBreakdownReport({
      evaluations: [evaluation(r), evaluation(replayed)],
      mappings: [mapping(r.runId, 'adv', 'org/repo', 10)],
    });

    expect(report.groups[0]).toMatchObject({
      completedRuns: 1,
      completedCases: 1,
      cleanPullRequests: 1,
      cleanPullRequestFalseBlockRate: 0,
      cleanPullRequestFalseBlockRateStatus: 'measured',
      cleanPullRequestAdvisoryBreakdown: {
        noFalsePositivePullRequests: 0,
        advisoryOnlyPullRequests: 1,
        falseBlockedPullRequests: 0,
        totalCleanPullRequests: 1,
        excludedPullRequests: 0,
        advisoryOnlyPullRequestRate: 1,
        status: 'measured',
      },
    });
  });

  it('counts independent runs sharing a PR number separately', () => {
    const first = receipt(1, [caseResult('case-a', { clean: true, falsePositives: 2 })]);
    const second = receipt(2, [caseResult('case-a', { clean: true, falseBlock: true })]);
    const third = receipt(3, [caseResult('case-a', { clean: true })]);
    const report = cleanPrAdvisoryBreakdownReport({
      evaluations: [evaluation(first), evaluation(second), evaluation(third)],
      mappings: [
        mapping(first.runId, 'case-a', 'org/repo', 42),
        mapping(second.runId, 'case-a', 'ORG/REPO', 42),
        mapping(third.runId, 'case-a', 'org/repo', 42),
      ],
    });

    expect(report.groups[0]).toMatchObject({
      completedRuns: 3,
      completedCases: 3,
      cleanPullRequestCoverage: {
        completedCases: 3,
        mappedCases: 3,
        unmappedCases: 0,
        distinctPullRequests: 3,
        complete: true,
      },
      cleanPullRequests: 3,
      excludedPullRequests: 0,
      falseBlockedPullRequests: 1,
      cleanPullRequestFalseBlockRate: 1 / 3,
      cleanPullRequestFalseBlockRateStatus: 'measured',
      cleanPullRequestAdvisoryBreakdown: {
        noFalsePositivePullRequests: 1,
        advisoryOnlyPullRequests: 1,
        falseBlockedPullRequests: 1,
        totalCleanPullRequests: 3,
        excludedPullRequests: 0,
        advisoryOnlyPullRequestRate: 1 / 3,
        status: 'measured',
      },
    });
  });

  it('separates groups by versioned configuration and rejects conflicting receipts or invalid inputs', () => {
    const v2: RecordedConfiguration = { ...baseConfig, presetVersion: '2' };
    const r1 = receipt(1, [caseResult('a', { clean: true, falsePositives: 1 })]);
    const r2 = receipt(2, [caseResult('b', { clean: true })], { configuration: v2 });
    const report = cleanPrAdvisoryBreakdownReport({
      evaluations: [evaluation(r1), evaluation(r2)],
      mappings: [mapping(r1.runId, 'a', 'org/repo', 1), mapping(r2.runId, 'b', 'org/repo', 1)],
    });
    expect(report.groups).toHaveLength(2);
    expect(
      report.groups.map((g) => ({
        presetVersion: g.configuration.presetVersion,
        advisoryOnly: g.cleanPullRequestAdvisoryBreakdown.advisoryOnlyPullRequests,
        quiet: g.cleanPullRequestAdvisoryBreakdown.noFalsePositivePullRequests,
      })),
    ).toEqual([
      { presetVersion: '1', advisoryOnly: 1, quiet: 0 },
      { presetVersion: '2', advisoryOnly: 0, quiet: 1 },
    ]);

    const conflicting = receipt(1, [caseResult('a', { clean: true, falseBlock: true })]);
    expect(() =>
      cleanPrAdvisoryBreakdownReport({
        evaluations: [evaluation(r1), evaluation(conflicting)],
        mappings: [mapping(r1.runId, 'a', 'org/repo', 1)],
      }),
    ).toThrow('Conflicting receipts');

    expect(() =>
      cleanPrAdvisoryBreakdownReport(
        null as unknown as Parameters<typeof cleanPrAdvisoryBreakdownReport>[0],
      ),
    ).toThrow('Invalid clean PR advisory breakdown input');

    // Accessor properties are rejected by canonical digest validation during snapshotting.
    let reads = 0;
    const withGetter = Object.defineProperty(
      { ...mapping(r1.runId, 'a', 'org/repo', 1) },
      'pullRequestNumber',
      {
        enumerable: true,
        get() {
          reads += 1;
          return reads === 1 ? 1 : 2;
        },
      },
    ) as EvaluationCasePullRequestMapping;
    expect(() =>
      cleanPrAdvisoryBreakdownReport({
        evaluations: [evaluation(r1)],
        mappings: [withGetter],
      }),
    ).toThrow();
    expect(reads).toBe(0);
  });

  it('excludes cancelled and failed runs from breakdown counts and rejects mappings to them', () => {
    const failed = receipt(1, [caseResult('case-a', { clean: true, falsePositives: 2 })], {
      status: 'failed',
    });
    const report = cleanPrAdvisoryBreakdownReport({
      evaluations: [evaluation(failed)],
      mappings: [],
    });

    expect(report.groups[0]).toMatchObject({
      completedRuns: 0,
      completedCases: 0,
      metrics: null,
      incompleteRuns: [{ runId: failed.runId, status: 'failed' }],
      cleanPullRequests: 0,
      excludedPullRequests: 0,
      falseBlockedPullRequests: 0,
      cleanPullRequestFalseBlockRate: null,
      cleanPullRequestFalseBlockRateStatus: 'not_measured',
      cleanPullRequestAdvisoryBreakdown: {
        noFalsePositivePullRequests: 0,
        advisoryOnlyPullRequests: 0,
        falseBlockedPullRequests: 0,
        totalCleanPullRequests: 0,
        excludedPullRequests: 0,
        advisoryOnlyPullRequestRate: null,
        status: 'not_measured',
      },
    });

    expect(() =>
      cleanPrAdvisoryBreakdownReport({
        evaluations: [evaluation(failed)],
        mappings: [mapping(failed.runId, 'case-a', 'org/repo', 1)],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
  });
});
