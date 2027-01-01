import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { cleanPrBlockingRatesReport } from '../src/clean-pr-blocking-rates.js';
import { pairedCleanBlockChanges } from '../src/paired-clean-block-changes.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const hash = (value: string) => evaluationDocumentDigest(value);
const baselineConfig: Config = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'model-a',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};
const candidateConfig: Config = {
  ...baselineConfig,
  model: 'model-b',
  modelVersion: '2',
};

function caseResult(
  caseId: string,
  options: {
    head?: string;
    clean: boolean;
    falseBlock?: boolean;
    advisoryFindings?: number;
  },
): EvaluationCaseResult {
  const head = options.head ?? `head-${caseId}`;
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
    headDigest: hash(head),
    resultDigest: hash(
      `result-${caseId}-${head}-${String(options.clean)}-${String(falseBlock)}-${String(advisory)}`,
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
    configuration?: Config;
    corpus?: string;
    status?: 'completed' | 'cancelled' | 'failed';
    replayed?: boolean;
  } = {},
): EvaluationReceipt {
  const configuration = options.configuration ?? baselineConfig;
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

const entry = (r: EvaluationReceipt, configuration = r.configuration as Config) => ({
  receipt: r,
  configuration,
});
const mapping = (
  r: EvaluationReceipt,
  caseId: string,
  repository: string,
  pullRequestNumber: number,
  preset = (r.configuration as Config).preset,
) => ({
  evaluationRunId: r.runId,
  caseId,
  repository,
  pullRequestNumber,
  preset,
});
const selector = (configuration: Config, corpus = 'corpus') => ({
  corpusDigest: hash(corpus),
  configuration,
});

describe('paired clean PR block changes', () => {
  it('surfaces opposite transitions hidden behind an unchanged aggregate false-block rate', () => {
    const base = receipt(
      1,
      [
        caseResult('both', { clean: true, falseBlock: true }),
        caseResult('neither', { clean: true, falseBlock: false }),
        caseResult('stopped', { clean: true, falseBlock: true }),
        caseResult('started', { clean: true, falseBlock: false }),
      ],
      { configuration: baselineConfig },
    );
    const cand = receipt(
      2,
      [
        caseResult('both', { clean: true, falseBlock: true }),
        caseResult('neither', { clean: true, falseBlock: false }),
        caseResult('stopped', { clean: true, falseBlock: false }),
        caseResult('started', { clean: true, falseBlock: true }),
      ],
      { configuration: candidateConfig },
    );
    const evaluations = [entry(base), entry(cand)];
    const mappings = [
      mapping(base, 'both', 'org/repo', 1),
      mapping(base, 'neither', 'org/repo', 2),
      mapping(base, 'stopped', 'org/repo', 3),
      mapping(base, 'started', 'org/repo', 4),
      mapping(cand, 'both', 'org/repo', 1),
      mapping(cand, 'neither', 'org/repo', 2),
      mapping(cand, 'stopped', 'org/repo', 3),
      mapping(cand, 'started', 'org/repo', 4),
    ];

    const report = pairedCleanBlockChanges({
      evaluations,
      mappings,
      baseline: selector(baselineConfig),
      candidate: selector(candidateConfig),
    });

    const cleanReport = cleanPrBlockingRatesReport({ evaluations, mappings });
    expect(cleanReport.groups.map((g) => g.cleanPullRequestFalseBlockRate)).toEqual([0.5, 0.5]);

    expect(report.counts).toEqual({
      comparable: 4,
      both: 1,
      neither: 1,
      baselineOnly: 1,
      candidateOnly: 1,
      mixed: 0,
      caseCoverageMismatch: 0,
      unmatched: 0,
      ambiguousRunMembership: 0,
    });
    expect(report.transitions).toEqual({
      both: [{ repository: 'org/repo', pullRequestNumber: 1 }],
      neither: [{ repository: 'org/repo', pullRequestNumber: 2 }],
      baselineOnly: [{ repository: 'org/repo', pullRequestNumber: 3 }],
      candidateOnly: [{ repository: 'org/repo', pullRequestNumber: 4 }],
    });
    expect(report.comparableRates).toEqual({
      baseline: 0.5,
      candidate: 0.5,
      status: 'measured',
    });
    expect(report.reconciliation.baseline).toMatchObject({
      cleanPullRequests: 4,
      excludedPullRequests: 0,
      falseBlockedPullRequests: 2,
      pairedCleanPullRequests: 4,
      pairedFalseBlockedPullRequests: 2,
      excludedCleanPullRequests: 0,
      excludedCleanFalseBlockedPullRequests: 0,
      excludedNonCleanPullRequests: 0,
      unmappedCases: 0,
      matchesCleanReport: true,
    });
    expect(report.reconciliation.candidate).toMatchObject({
      cleanPullRequests: 4,
      excludedPullRequests: 0,
      falseBlockedPullRequests: 2,
      pairedCleanPullRequests: 4,
      pairedFalseBlockedPullRequests: 2,
      excludedCleanPullRequests: 0,
      excludedCleanFalseBlockedPullRequests: 0,
      excludedNonCleanPullRequests: 0,
      unmappedCases: 0,
      matchesCleanReport: true,
    });
  });

  it('collapses several cases per clean PR and ignores advisory-only findings', () => {
    const base = receipt(
      3,
      [
        caseResult('pr10-a', { clean: true, falseBlock: true }),
        caseResult('pr10-b', { clean: true, falseBlock: true }),
        caseResult('pr11-a', { clean: true, falseBlock: false, advisoryFindings: 2 }),
        caseResult('pr11-b', { clean: true, falseBlock: false }),
      ],
      { configuration: baselineConfig },
    );
    const cand = receipt(
      4,
      [
        caseResult('pr10-a', { clean: true, falseBlock: false, advisoryFindings: 1 }),
        caseResult('pr10-b', { clean: true, falseBlock: true }),
        caseResult('pr11-a', { clean: true, falseBlock: false, advisoryFindings: 3 }),
        caseResult('pr11-b', { clean: true, falseBlock: true }),
      ],
      { configuration: candidateConfig },
    );
    const report = pairedCleanBlockChanges({
      evaluations: [entry(base), entry(cand)],
      mappings: [
        mapping(base, 'pr10-a', 'org/repo', 10),
        mapping(base, 'pr10-b', 'ORG/REPO', 10),
        mapping(base, 'pr11-a', 'org/repo', 11),
        mapping(base, 'pr11-b', 'org/repo', 11),
        mapping(cand, 'pr10-a', 'org/repo', 10),
        mapping(cand, 'pr10-b', 'org/repo', 10),
        mapping(cand, 'pr11-a', 'ORG/REPO', 11),
        mapping(cand, 'pr11-b', 'org/repo', 11),
      ],
      baseline: selector(baselineConfig),
      candidate: selector(candidateConfig),
    });

    expect(report.counts).toMatchObject({
      comparable: 2,
      both: 1,
      neither: 0,
      baselineOnly: 0,
      candidateOnly: 1,
    });
    expect(report.transitions.both).toEqual([{ repository: 'org/repo', pullRequestNumber: 10 }]);
    expect(report.transitions.candidateOnly).toEqual([
      { repository: 'org/repo', pullRequestNumber: 11 },
    ]);
    expect(report.reconciliation.baseline.matchesCleanReport).toBe(true);
    expect(report.reconciliation.candidate.matchesCleanReport).toBe(true);
  });

  it('separates mixed PRs, differing case sets, unmatched, unmapped and ambiguous repeated runs', () => {
    const b1 = receipt(
      10,
      [
        caseResult('ok', { clean: true, falseBlock: true }),
        caseResult('mixed-clean', { clean: true, falseBlock: true }),
        caseResult('mixed-seeded', { clean: false }),
        caseResult('diff-a', { clean: true, falseBlock: false }),
        caseResult('head-a', { head: 'old', clean: true, falseBlock: false }),
        caseResult('base-only', { clean: true, falseBlock: true }),
        caseResult('unmapped-b', { clean: true, falseBlock: true }),
        caseResult('amb-1', { clean: true, falseBlock: true }),
      ],
      { configuration: baselineConfig },
    );
    const b2 = receipt(11, [caseResult('amb-2', { clean: true, falseBlock: false })], {
      configuration: baselineConfig,
    });
    const c1 = receipt(
      12,
      [
        caseResult('ok', { clean: true, falseBlock: false }),
        caseResult('mixed-clean', { clean: true, falseBlock: false }),
        caseResult('mixed-seeded', { clean: false }),
        caseResult('diff-a', { clean: true, falseBlock: false }),
        caseResult('diff-extra', { clean: true, falseBlock: true }),
        caseResult('head-a', { head: 'new', clean: true, falseBlock: true }),
        caseResult('cand-only', { clean: true, falseBlock: false }),
        caseResult('amb-c', { clean: true, falseBlock: true }),
        caseResult('unmapped-c', { clean: true, falseBlock: false }),
      ],
      { configuration: candidateConfig },
    );

    const evaluations = [entry(b1), entry(b2), entry(c1)];
    const mappings = [
      // Comparable clean pair
      mapping(b1, 'ok', 'org/repo', 1),
      mapping(c1, 'ok', 'org/repo', 1),
      // Mixed PR (excluded on both sides, non-clean)
      mapping(b1, 'mixed-clean', 'org/repo', 2),
      mapping(b1, 'mixed-seeded', 'org/repo', 2),
      mapping(c1, 'mixed-clean', 'org/repo', 2),
      mapping(c1, 'mixed-seeded', 'org/repo', 2),
      // Differing case sets
      mapping(b1, 'diff-a', 'org/repo', 3),
      mapping(c1, 'diff-a', 'org/repo', 3),
      mapping(c1, 'diff-extra', 'org/repo', 3),
      // Differing head digest
      mapping(b1, 'head-a', 'org/repo', 4),
      mapping(c1, 'head-a', 'org/repo', 4),
      // Unmatched
      mapping(b1, 'base-only', 'org/repo', 5),
      mapping(c1, 'cand-only', 'org/repo', 6),
      // Ambiguous repeated run on baseline
      mapping(b1, 'amb-1', 'org/repo', 7),
      mapping(b2, 'amb-2', 'ORG/REPO', 7),
      mapping(c1, 'amb-c', 'org/repo', 7),
    ];

    const report = pairedCleanBlockChanges({
      evaluations,
      mappings,
      baseline: selector(baselineConfig),
      candidate: selector(candidateConfig),
    });

    expect(report.counts).toEqual({
      comparable: 1,
      both: 0,
      neither: 0,
      baselineOnly: 1,
      candidateOnly: 0,
      mixed: 1,
      caseCoverageMismatch: 2,
      unmatched: 2,
      ambiguousRunMembership: 1,
    });
    expect(report.transitions.baselineOnly).toEqual([
      { repository: 'org/repo', pullRequestNumber: 1 },
    ]);

    expect(
      report.excludedPullRequests.baseline.map((row) => [row.pullRequestNumber, row.reason]),
    ).toEqual([
      [2, 'non_clean_pull_request'],
      [3, 'case_coverage_mismatch'],
      [4, 'case_coverage_mismatch'],
      [5, 'no_matching_pull_request'],
      [7, 'ambiguous_run_membership'],
      [7, 'ambiguous_run_membership'],
    ]);
    expect(
      report.excludedPullRequests.candidate.map((row) => [row.pullRequestNumber, row.reason]),
    ).toEqual([
      [2, 'non_clean_pull_request'],
      [3, 'case_coverage_mismatch'],
      [4, 'case_coverage_mismatch'],
      [6, 'no_matching_pull_request'],
      [7, 'ambiguous_run_membership'],
    ]);

    expect(report.reconciliation.baseline).toMatchObject({
      cleanPullRequests: 6,
      excludedPullRequests: 1,
      falseBlockedPullRequests: 3,
      pairedCleanPullRequests: 1,
      pairedFalseBlockedPullRequests: 1,
      excludedCleanPullRequests: 5,
      excludedCleanFalseBlockedPullRequests: 2,
      excludedNonCleanPullRequests: 1,
      unmappedCases: 1,
      matchesCleanReport: true,
    });
    expect(report.reconciliation.candidate).toMatchObject({
      cleanPullRequests: 5,
      excludedPullRequests: 1,
      falseBlockedPullRequests: 3,
      pairedCleanPullRequests: 1,
      pairedFalseBlockedPullRequests: 0,
      excludedCleanPullRequests: 4,
      excludedCleanFalseBlockedPullRequests: 3,
      excludedNonCleanPullRequests: 1,
      unmappedCases: 1,
      matchesCleanReport: true,
    });
    // Because each side has an unmapped case, cleanPrBlockingRatesReport withholds the rate.
    expect(report.reconciliation.baseline.cleanPullRequestFalseBlockRate).toBeNull();
    expect(report.reconciliation.candidate.cleanPullRequestFalseBlockRate).toBeNull();
  });

  it('deduplicates identical replayed receipts and rejects conflicting receipts', () => {
    const base = receipt(20, [caseResult('a', { clean: true, falseBlock: false })], {
      configuration: baselineConfig,
    });
    const baseReplay = { ...base, replayed: true };
    const cand = receipt(21, [caseResult('a', { clean: true, falseBlock: true })], {
      configuration: candidateConfig,
    });

    const report = pairedCleanBlockChanges({
      evaluations: [entry(base), entry(baseReplay), entry(cand)],
      mappings: [mapping(base, 'a', 'org/repo', 5), mapping(cand, 'a', 'org/repo', 5)],
      baseline: selector(baselineConfig),
      candidate: selector(candidateConfig),
    });

    expect(report.counts).toMatchObject({
      comparable: 1,
      candidateOnly: 1,
      ambiguousRunMembership: 0,
    });
    expect(report.reconciliation.baseline.matchesCleanReport).toBe(true);
    expect(report.reconciliation.candidate.matchesCleanReport).toBe(true);

    const conflicting = receipt(20, [caseResult('a', { clean: true, falseBlock: true })], {
      configuration: baselineConfig,
    });
    expect(() =>
      pairedCleanBlockChanges({
        evaluations: [entry(base), entry(conflicting), entry(cand)],
        mappings: [mapping(base, 'a', 'org/repo', 5), mapping(cand, 'a', 'org/repo', 5)],
        baseline: selector(baselineConfig),
        candidate: selector(candidateConfig),
      }),
    ).toThrow('Conflicting receipts');
  });

  it('normalizes repository case and whitespace and is invariant to input order', () => {
    const base = receipt(
      30,
      [
        caseResult('one', { clean: true, falseBlock: true }),
        caseResult('two', { clean: true, falseBlock: false }),
      ],
      { configuration: baselineConfig },
    );
    const cand = receipt(
      31,
      [
        caseResult('one', { clean: true, falseBlock: false }),
        caseResult('two', { clean: true, falseBlock: true }),
      ],
      { configuration: candidateConfig },
    );
    const mappings = [
      mapping(base, 'one', '  Org/Repo-One ', 9),
      mapping(cand, 'one', 'org/repo-one', 9),
      mapping(base, 'two', 'org/repo-two', 9),
      mapping(cand, 'two', 'ORG/REPO-TWO', 9),
    ];

    const first = pairedCleanBlockChanges({
      evaluations: [entry(base), entry(cand)],
      mappings,
      baseline: selector(baselineConfig),
      candidate: selector(candidateConfig),
    });
    const reversed = pairedCleanBlockChanges({
      evaluations: [entry(cand), entry(base)],
      mappings: [...mappings].reverse(),
      baseline: selector(baselineConfig),
      candidate: selector(candidateConfig),
    });

    expect(reversed).toEqual(first);
    expect(first.transitions.baselineOnly).toEqual([
      { repository: 'org/repo-one', pullRequestNumber: 9 },
    ]);
    expect(first.transitions.candidateOnly).toEqual([
      { repository: 'org/repo-two', pullRequestNumber: 9 },
    ]);
  });

  it('reports null comparable rates when there are no comparable clean pairs', () => {
    const base = receipt(
      40,
      [
        caseResult('seeded', { clean: false }),
        caseResult('only-base', { clean: true, falseBlock: true }),
      ],
      { configuration: baselineConfig },
    );
    const cand = receipt(
      41,
      [
        caseResult('seeded', { clean: false }),
        caseResult('only-cand', { clean: true, falseBlock: false }),
      ],
      { configuration: candidateConfig },
    );

    const report = pairedCleanBlockChanges({
      evaluations: [entry(base), entry(cand)],
      mappings: [
        mapping(base, 'seeded', 'org/repo', 1),
        mapping(cand, 'seeded', 'org/repo', 1),
        mapping(base, 'only-base', 'org/repo', 2),
        mapping(cand, 'only-cand', 'org/repo', 3),
      ],
      baseline: selector(baselineConfig),
      candidate: selector(candidateConfig),
    });

    expect(report.counts).toEqual({
      comparable: 0,
      both: 0,
      neither: 0,
      baselineOnly: 0,
      candidateOnly: 0,
      mixed: 1,
      caseCoverageMismatch: 0,
      unmatched: 2,
      ambiguousRunMembership: 0,
    });
    expect(report.comparableRates).toEqual({
      baseline: null,
      candidate: null,
      status: 'not_measured',
    });
    expect(report.reconciliation.baseline.matchesCleanReport).toBe(true);
    expect(report.reconciliation.candidate.matchesCleanReport).toBe(true);
  });

  it('rejects unshared corpus/agent/preset pins, identical groups and missing groups', () => {
    const base = receipt(50, [caseResult('a', { clean: true, falseBlock: false })], {
      configuration: baselineConfig,
    });
    const cand = receipt(51, [caseResult('a', { clean: true, falseBlock: false })], {
      configuration: candidateConfig,
    });
    const mappings = [mapping(base, 'a', 'org/repo', 1), mapping(cand, 'a', 'org/repo', 1)];

    expect(() =>
      pairedCleanBlockChanges({
        evaluations: [entry(base), entry(cand)],
        mappings,
        baseline: selector(baselineConfig),
        candidate: selector(baselineConfig),
      }),
    ).toThrow('Paired groups must share corpus, agent and preset pins');

    expect(() =>
      pairedCleanBlockChanges({
        evaluations: [entry(base), entry(cand)],
        mappings,
        baseline: selector(baselineConfig),
        candidate: selector({ ...candidateConfig, presetVersion: '2' }),
      }),
    ).toThrow('Paired groups must share corpus, agent and preset pins');

    expect(() =>
      pairedCleanBlockChanges({
        evaluations: [entry(base), entry(cand)],
        mappings,
        baseline: selector(baselineConfig),
        candidate: selector({ ...candidateConfig, model: 'missing-model' }),
      }),
    ).toThrow('Each paired group must select exactly one report group');
  });
});
