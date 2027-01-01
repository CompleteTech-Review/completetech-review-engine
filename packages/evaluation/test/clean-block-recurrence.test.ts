import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import type { EvaluationCasePullRequestMapping } from '../src/clean-pr-blocking-rates.js';
import { cleanBlockRecurrenceReport } from '../src/clean-block-recurrence.js';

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
  },
): EvaluationCaseResult {
  const falseBlock = options.falseBlock ?? false;
  const advisory = options.advisoryFindings ?? 0;
  const truePositives = options.clean ? 0 : 1;
  const falsePositives = falseBlock ? 1 : advisory;
  const falseNegatives = 0;
  const blockingTruePositives = 0;
  const blockingFalsePositives = falseBlock ? 1 : 0;
  const expectedFindings = truePositives + falseNegatives;
  const actualFindings = truePositives + falsePositives;
  return {
    caseId,
    caseDigest: hash(caseId),
    headDigest: hash('head'),
    resultDigest: hash(
      `result-${caseId}-${String(options.clean)}-${String(falseBlock)}-${String(advisory)}`,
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
    inlineComments: actualFindings,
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

describe('clean block recurrence report', () => {
  it('classifies always, sometimes, never and single-observation clean PRs while preserving per-run denominators', () => {
    const run1 = receipt(1, [
      caseResult('always', { clean: true, falseBlock: true }),
      caseResult('sometimes', { clean: true, falseBlock: true }),
      caseResult('never', { clean: true, falseBlock: false, advisoryFindings: 1 }),
      caseResult('single', { clean: true, falseBlock: true }),
    ]);
    const run2 = receipt(2, [
      caseResult('always', { clean: true, falseBlock: true }),
      caseResult('sometimes', { clean: true, falseBlock: false }),
      caseResult('never', { clean: true, falseBlock: false }),
    ]);

    const report = cleanBlockRecurrenceReport({
      evaluations: [evaluation(run1), evaluation(run2)],
      mappings: [
        mapping(run1.runId, 'always', 'org/repo', 1),
        mapping(run1.runId, 'sometimes', 'org/repo', 2),
        mapping(run1.runId, 'never', 'org/repo', 3),
        mapping(run1.runId, 'single', 'org/repo', 4),
        mapping(run2.runId, 'always', 'ORG/REPO', 1),
        mapping(run2.runId, 'sometimes', 'org/Repo', 2),
        mapping(run2.runId, 'never', '  org/repo  ', 3),
      ],
    });

    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]).toMatchObject({
      completedRuns: 2,
      completedCases: 7,
      cleanPullRequests: 7,
      excludedPullRequests: 0,
      falseBlockedPullRequests: 4,
      cleanPullRequestFalseBlockRate: 4 / 7,
      cleanPullRequestFalseBlockRateStatus: 'measured',
      cleanBlockRecurrence: {
        status: 'measured',
        distinctPullRequests: 4,
        alwaysBlockedPullRequests: 1,
        sometimesBlockedPullRequests: 1,
        neverBlockedPullRequests: 1,
        singleObservationPullRequests: 1,
        excludedPullRequests: 0,
        pullRequests: [
          {
            repository: 'org/repo',
            pullRequestNumber: 1,
            observedRuns: 2,
            cleanRuns: 2,
            falseBlockedRuns: 2,
            classification: 'always_blocked',
          },
          {
            repository: 'org/repo',
            pullRequestNumber: 2,
            observedRuns: 2,
            cleanRuns: 2,
            falseBlockedRuns: 1,
            classification: 'sometimes_blocked',
          },
          {
            repository: 'org/repo',
            pullRequestNumber: 3,
            observedRuns: 2,
            cleanRuns: 2,
            falseBlockedRuns: 0,
            classification: 'never_blocked',
          },
          {
            repository: 'org/repo',
            pullRequestNumber: 4,
            observedRuns: 1,
            cleanRuns: 1,
            falseBlockedRuns: 1,
            classification: 'single_observation',
          },
        ],
      },
    });
  });

  it('counts multiple cases for the same PR in one run as a single observation', () => {
    const run1 = receipt(1, [
      caseResult('case-a', { clean: true, falseBlock: true }),
      caseResult('case-b', { clean: true, falseBlock: false }),
    ]);

    const report = cleanBlockRecurrenceReport({
      evaluations: [evaluation(run1)],
      mappings: [
        mapping(run1.runId, 'case-a', 'org/repo', 42),
        mapping(run1.runId, 'case-b', 'ORG/REPO', 42),
      ],
    });

    expect(report.groups[0]).toMatchObject({
      completedRuns: 1,
      completedCases: 2,
      cleanPullRequests: 1,
      excludedPullRequests: 0,
      falseBlockedPullRequests: 1,
      cleanPullRequestFalseBlockRate: 1,
      cleanPullRequestFalseBlockRateStatus: 'measured',
      cleanBlockRecurrence: {
        status: 'measured',
        distinctPullRequests: 1,
        alwaysBlockedPullRequests: 0,
        sometimesBlockedPullRequests: 0,
        neverBlockedPullRequests: 0,
        singleObservationPullRequests: 1,
        excludedPullRequests: 0,
        pullRequests: [
          {
            repository: 'org/repo',
            pullRequestNumber: 42,
            observedRuns: 1,
            cleanRuns: 1,
            falseBlockedRuns: 1,
            classification: 'single_observation',
          },
        ],
      },
    });
  });

  it('deduplicates replayed receipts without inflating observations', () => {
    const run1 = receipt(1, [caseResult('case-a', { clean: true, falseBlock: true })]);
    const replayed = { ...run1, replayed: true };

    const report = cleanBlockRecurrenceReport({
      evaluations: [evaluation(run1), evaluation(replayed)],
      mappings: [mapping(run1.runId, 'case-a', 'org/repo', 10)],
    });

    expect(report.groups[0]).toMatchObject({
      completedRuns: 1,
      completedCases: 1,
      cleanPullRequests: 1,
      falseBlockedPullRequests: 1,
      cleanPullRequestFalseBlockRate: 1,
      cleanBlockRecurrence: {
        status: 'measured',
        distinctPullRequests: 1,
        alwaysBlockedPullRequests: 0,
        sometimesBlockedPullRequests: 0,
        neverBlockedPullRequests: 0,
        singleObservationPullRequests: 1,
        excludedPullRequests: 0,
        pullRequests: [
          {
            repository: 'org/repo',
            pullRequestNumber: 10,
            observedRuns: 1,
            cleanRuns: 1,
            falseBlockedRuns: 1,
            classification: 'single_observation',
          },
        ],
      },
    });
  });

  it('excludes PRs with mixed or seeded evidence across runs while keeping per-run denominators', () => {
    const run1 = receipt(1, [
      caseResult('switches-to-seeded', { clean: true, falseBlock: true }),
      caseResult('always-seeded', { clean: false }),
      caseResult('stays-clean', { clean: true, falseBlock: false }),
    ]);
    const run2 = receipt(2, [
      caseResult('switches-to-seeded', { clean: false }),
      caseResult('always-seeded', { clean: false }),
      caseResult('stays-clean', { clean: true, falseBlock: false }),
    ]);

    const report = cleanBlockRecurrenceReport({
      evaluations: [evaluation(run1), evaluation(run2)],
      mappings: [
        mapping(run1.runId, 'switches-to-seeded', 'org/repo', 10),
        mapping(run1.runId, 'always-seeded', 'org/repo', 11),
        mapping(run1.runId, 'stays-clean', 'org/repo', 12),
        mapping(run2.runId, 'switches-to-seeded', 'org/repo', 10),
        mapping(run2.runId, 'always-seeded', 'org/repo', 11),
        mapping(run2.runId, 'stays-clean', 'org/repo', 12),
      ],
    });

    expect(report.groups[0]).toMatchObject({
      cleanPullRequests: 3,
      excludedPullRequests: 3,
      falseBlockedPullRequests: 1,
      cleanPullRequestFalseBlockRate: 1 / 3,
      cleanPullRequestFalseBlockRateStatus: 'measured',
      cleanBlockRecurrence: {
        status: 'measured',
        distinctPullRequests: 3,
        alwaysBlockedPullRequests: 0,
        sometimesBlockedPullRequests: 0,
        neverBlockedPullRequests: 1,
        singleObservationPullRequests: 0,
        excludedPullRequests: 2,
        pullRequests: [
          {
            repository: 'org/repo',
            pullRequestNumber: 10,
            observedRuns: 2,
            cleanRuns: 1,
            falseBlockedRuns: 1,
            classification: 'excluded',
          },
          {
            repository: 'org/repo',
            pullRequestNumber: 11,
            observedRuns: 2,
            cleanRuns: 0,
            falseBlockedRuns: 0,
            classification: 'excluded',
          },
          {
            repository: 'org/repo',
            pullRequestNumber: 12,
            observedRuns: 2,
            cleanRuns: 2,
            falseBlockedRuns: 0,
            classification: 'never_blocked',
          },
        ],
      },
    });
  });

  it('keeps identical PR numbers in separate repositories distinct', () => {
    const run1 = receipt(1, [
      caseResult('repo-one', { clean: true, falseBlock: true }),
      caseResult('repo-two', { clean: true, falseBlock: false }),
    ]);
    const run2 = receipt(2, [
      caseResult('repo-one', { clean: true, falseBlock: true }),
      caseResult('repo-two', { clean: true, falseBlock: false }),
    ]);

    const report = cleanBlockRecurrenceReport({
      evaluations: [evaluation(run1), evaluation(run2)],
      mappings: [
        mapping(run1.runId, 'repo-one', 'org/repo-one', 7),
        mapping(run1.runId, 'repo-two', 'org/repo-two', 7),
        mapping(run2.runId, 'repo-one', 'ORG/REPO-ONE', 7),
        mapping(run2.runId, 'repo-two', 'ORG/REPO-TWO', 7),
      ],
    });

    expect(report.groups[0]?.cleanBlockRecurrence).toEqual({
      status: 'measured',
      distinctPullRequests: 2,
      alwaysBlockedPullRequests: 1,
      sometimesBlockedPullRequests: 0,
      neverBlockedPullRequests: 1,
      singleObservationPullRequests: 0,
      excludedPullRequests: 0,
      pullRequests: [
        {
          repository: 'org/repo-one',
          pullRequestNumber: 7,
          observedRuns: 2,
          cleanRuns: 2,
          falseBlockedRuns: 2,
          classification: 'always_blocked',
        },
        {
          repository: 'org/repo-two',
          pullRequestNumber: 7,
          observedRuns: 2,
          cleanRuns: 2,
          falseBlockedRuns: 0,
          classification: 'never_blocked',
        },
      ],
    });
  });

  it('isolates recurrence by corpus and versioned agent, preset and model', () => {
    const presetV2: RecordedConfiguration = { ...baseConfig, presetVersion: '2' };
    const modelV2: RecordedConfiguration = { ...baseConfig, modelVersion: '2' };
    const run1 = receipt(1, [caseResult('case-a', { clean: true, falseBlock: true })]);
    const run2 = receipt(2, [caseResult('case-a', { clean: true, falseBlock: false })], {
      configuration: presetV2,
    });
    const run3 = receipt(3, [caseResult('case-a', { clean: true, falseBlock: false })], {
      configuration: modelV2,
    });
    const run4 = receipt(4, [caseResult('case-a', { clean: true, falseBlock: false })], {
      corpus: 'other-corpus',
    });

    const report = cleanBlockRecurrenceReport({
      evaluations: [evaluation(run1), evaluation(run2), evaluation(run3), evaluation(run4)],
      mappings: [
        mapping(run1.runId, 'case-a', 'org/repo', 5),
        mapping(run2.runId, 'case-a', 'org/repo', 5),
        mapping(run3.runId, 'case-a', 'org/repo', 5),
        mapping(run4.runId, 'case-a', 'org/repo', 5),
      ],
    });

    expect(report.groups).toHaveLength(4);
    for (const group of report.groups) {
      expect(group.cleanBlockRecurrence).toMatchObject({
        status: 'measured',
        distinctPullRequests: 1,
        alwaysBlockedPullRequests: 0,
        sometimesBlockedPullRequests: 0,
        neverBlockedPullRequests: 0,
        singleObservationPullRequests: 1,
        excludedPullRequests: 0,
      });
    }
  });

  it('withholds classification when mapping coverage is incomplete or there are no completed runs', () => {
    const run1 = receipt(1, [
      caseResult('case-a', { clean: true, falseBlock: true }),
      caseResult('case-b', { clean: true, falseBlock: false }),
    ]);
    const run2 = receipt(2, [caseResult('case-a', { clean: true, falseBlock: true })]);
    const cancelled = receipt(3, [caseResult('case-a', { clean: true, falseBlock: true })], {
      status: 'cancelled',
    });

    const incompleteReport = cleanBlockRecurrenceReport({
      evaluations: [evaluation(run1), evaluation(run2)],
      mappings: [
        mapping(run1.runId, 'case-a', 'org/repo', 1),
        mapping(run2.runId, 'case-a', 'org/repo', 1),
      ],
    });

    expect(incompleteReport.groups[0]).toMatchObject({
      cleanPullRequestCoverage: {
        completedCases: 3,
        mappedCases: 2,
        unmappedCases: 1,
        complete: false,
      },
      cleanPullRequestFalseBlockRate: null,
      cleanPullRequestFalseBlockRateStatus: 'not_measured',
      cleanBlockRecurrence: {
        status: 'not_measured',
        distinctPullRequests: null,
        alwaysBlockedPullRequests: null,
        sometimesBlockedPullRequests: null,
        neverBlockedPullRequests: null,
        singleObservationPullRequests: null,
        excludedPullRequests: null,
        pullRequests: [],
      },
    });

    const cancelledReport = cleanBlockRecurrenceReport({
      evaluations: [evaluation(cancelled)],
      mappings: [],
    });

    expect(cancelledReport.groups[0]?.cleanBlockRecurrence).toEqual({
      status: 'not_measured',
      distinctPullRequests: null,
      alwaysBlockedPullRequests: null,
      sometimesBlockedPullRequests: null,
      neverBlockedPullRequests: null,
      singleObservationPullRequests: null,
      excludedPullRequests: null,
      pullRequests: [],
    });
  });

  it('propagates validation errors from cleanPrBlockingRatesReport', () => {
    const run1 = receipt(1, [caseResult('case-a', { clean: true, falseBlock: false })]);
    const conflicting = receipt(1, [caseResult('case-a', { clean: true, falseBlock: true })]);

    expect(() =>
      cleanBlockRecurrenceReport({
        evaluations: [evaluation(run1), evaluation(conflicting)],
        mappings: [mapping(run1.runId, 'case-a', 'org/repo', 1)],
      }),
    ).toThrow('Conflicting receipts');

    expect(() =>
      cleanBlockRecurrenceReport(
        null as unknown as Parameters<typeof cleanBlockRecurrenceReport>[0],
      ),
    ).toThrow('Invalid clean PR blocking rates input');
  });
});
