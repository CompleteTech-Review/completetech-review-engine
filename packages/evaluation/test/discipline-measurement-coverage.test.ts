import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import type { EvaluationCasePullRequestMapping } from '../src/baseline-cost-evidence.js';
import { disciplineCostByPr } from '../src/discipline-cost-by-pr.js';
import { disciplineFirstReview } from '../src/discipline-first-review.js';
import {
  disciplineMeasurementCoverage,
  type DisciplineMeasurementCoverageInput,
} from '../src/discipline-measurement-coverage.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const corpus = { id: 'corpus-1', revision: '1', digest: hash('corpus-1') };

const makeConfig = (preset: string, presetVersion = '1'): Config => ({
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset,
  presetVersion,
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
});

const makeResult = (caseId: string, head: string): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(`case:${caseId}`),
  headDigest: hash(head),
  resultDigest: hash(`result:${caseId}:${head}`),
  status: 'completed',
  truePositives: 0,
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: 0,
  blockingFalsePositives: 0,
  expectedFindings: 0,
  actualFindings: 0,
  clean: true,
  falseBlock: false,
  inlineComments: 0,
  elapsedMs: 12345,
  inputTokens: 1,
  outputTokens: 1,
});

const makeReceipt = (
  id: number,
  config: Config,
  results: EvaluationCaseResult[],
  status: 'completed' | 'failed' = 'completed',
): EvaluationReceipt => {
  const outcome =
    status === 'completed'
      ? { status, metrics: aggregateEvaluationScores(results) }
      : { status, metrics: null };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: corpus.digest,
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
};

const makeMapping = (
  runId: string,
  caseId: string,
  repository: string,
  pullRequestNumber: number,
  preset: string,
): EvaluationCasePullRequestMapping => ({
  evaluationRunId: runId,
  caseId,
  repository,
  pullRequestNumber,
  preset,
});

const makeObservation = (
  runId: string,
  caseId: string,
  reviewRunId: string,
  actualMicros: number,
) => ({
  evaluationRunId: runId,
  caseId,
  reviewRunId,
  completedAt: '2026-02-03T04:05:06Z',
  actualMicros,
});

const makeAdmission = (
  receipt: EvaluationReceipt,
  result: EvaluationCaseResult,
  admittedAtMs: number,
  failedAtMs: number | null = null,
) => ({
  runId: receipt.runId,
  caseId: result.caseId,
  corpusDigest: receipt.corpusDigest,
  configurationDigest: receipt.configurationDigest,
  headDigest: result.headDigest,
  admittedAtMs,
  failedAtMs,
});

const makePublication = (
  admission: ReturnType<typeof makeAdmission>,
  receiptId: string,
  publishedAtMs: number,
) => ({
  ...admission,
  receiptId,
  publishedAtMs,
  verified: true as const,
});

describe('discipline measurement coverage', () => {
  it('distinguishes two groups with identical marginal totals but disjoint measured PRs and cross-checks individual reports', () => {
    const configA = makeConfig('preset-a');
    const configB = makeConfig('preset-b');
    const runA = makeReceipt(1, configA, [makeResult('c1', 'h1'), makeResult('c2', 'h2')]);
    const runB = makeReceipt(2, configB, [makeResult('c1', 'h1'), makeResult('c2', 'h2')]);

    // Group A (preset-a): PR 1 has cost + first review (both), PR 2 has neither.
    // Marginal totals: 1 cost-measured PR, 1 first-review-measured PR.
    // Group B (preset-b): PR 1 has cost only, PR 2 has first review only.
    // Marginal totals: 1 cost-measured PR, 1 first-review-measured PR.
    const a1Adm = makeAdmission(runA, runA.results[0]!, 100);
    const a2Adm = makeAdmission(runA, runA.results[1]!, 100);
    const b1Adm = makeAdmission(runB, runB.results[0]!, 100);
    const b2Adm = makeAdmission(runB, runB.results[1]!, 100);

    const input: DisciplineMeasurementCoverageInput = {
      corpus,
      assignments: [
        { caseId: 'c1', discipline: 'api' },
        { caseId: 'c2', discipline: 'api' },
      ],
      runs: [
        { receipt: runA, configuration: configA },
        { receipt: runB, configuration: configB },
      ],
      mappings: [
        makeMapping(runA.runId, 'c1', 'org/repo', 1, configA.preset),
        makeMapping(runA.runId, 'c2', 'org/repo', 2, configA.preset),
        makeMapping(runB.runId, 'c1', 'org/repo', 1, configB.preset),
        makeMapping(runB.runId, 'c2', 'org/repo', 2, configB.preset),
      ],
      observations: [
        makeObservation(runA.runId, 'c1', 'rev-a1', 50),
        makeObservation(runB.runId, 'c1', 'rev-b1', 50),
      ],
      admissions: [a1Adm, a2Adm, b1Adm, b2Adm],
      publications: [makePublication(a1Adm, 'pub-a1', 150), makePublication(b2Adm, 'pub-b2', 180)],
      asOfMs: 500,
      deadlineMs: 200,
    };

    const report = disciplineMeasurementCoverage(input);
    const costReport = disciplineCostByPr({
      corpus: input.corpus,
      assignments: input.assignments,
      runs: input.runs,
      mappings: input.mappings,
      observations: input.observations,
    });
    const reviewReport = disciplineFirstReview({
      receipts: input.runs,
      assignments: input.assignments,
      mappings: input.mappings,
      admissions: input.admissions,
      publications: input.publications,
      asOfMs: input.asOfMs,
      deadlineMs: input.deadlineMs,
    });

    expect(report.groups).toHaveLength(2);
    const groupA = report.groups.find((g) => g.configuration.preset === 'preset-a')!;
    const groupB = report.groups.find((g) => g.configuration.preset === 'preset-b')!;

    expect(groupA.pullRequests).toEqual({
      both: 1,
      costOnly: 0,
      firstReviewOnly: 0,
      neither: 1,
    });
    expect(groupB.pullRequests).toEqual({
      both: 0,
      costOnly: 1,
      firstReviewOnly: 1,
      neither: 0,
    });

    // Cross-check against individual reports: cost is not complete for either group
    // and never filled with zero.
    for (const group of report.groups) {
      const costMatch = costReport.groups.find(
        (c) => c.group.preset === group.configuration.preset && c.discipline === group.discipline,
      )!;
      const reviewMatch = reviewReport.groups.find(
        (r) =>
          r.configuration.preset === group.configuration.preset &&
          r.discipline === group.discipline,
      )!;
      expect(group.costCoverage).toEqual(costMatch.costCoverage);
      expect(group.costPerPrStatus).toBe(costMatch.costPerPrStatus);
      expect(group.costPerPrStatus).toBe('not_measured');
      expect(costMatch.costPerPr).toBeNull();
      expect(group.missingMappingCount).toBe(reviewMatch.missingMappingCount);
      expect(group.unresolvedMappingCount).toBe(reviewMatch.unresolvedMappingCount);
    }
  });

  it('handles repeated heads, zero observed cost, pending publication, unresolved mappings, and incomplete runs', () => {
    const config = makeConfig('standard');
    const r = makeReceipt(1, config, [
      makeResult('head-1', 'sha-1'),
      makeResult('head-2', 'sha-2'),
      makeResult('pending-case', 'sha-3'),
      makeResult('unmapped-case', 'sha-4'),
    ]);
    const incomplete = makeReceipt(2, config, [makeResult('failed-case', 'sha-5')], 'failed');

    const [head1, head2, pendingCase, unmappedCase] = r.results;
    const adm1 = makeAdmission(r, head1!, 100);
    const adm2 = makeAdmission(r, head2!, 200);
    const admPending = makeAdmission(r, pendingCase!, 300);
    const admUnmapped = makeAdmission(r, unmappedCase!, 350);

    const report = disciplineMeasurementCoverage({
      corpus,
      assignments: [
        { caseId: 'head-1', discipline: 'api' },
        { caseId: 'head-2', discipline: 'api' },
        { caseId: 'pending-case', discipline: 'api' },
        { caseId: 'unmapped-case', discipline: 'api' },
      ],
      runs: [
        { receipt: r, configuration: config },
        { receipt: incomplete, configuration: config },
      ],
      mappings: [
        // Two repeated heads on org/repo#7 must count as one distinct PR.
        makeMapping(r.runId, 'head-1', 'org/repo', 7, config.preset),
        makeMapping(r.runId, 'head-2', 'org/repo', 7, config.preset),
        // Same PR number in a different repository is a distinct PR.
        makeMapping(r.runId, 'pending-case', 'org/other', 7, config.preset),
      ],
      observations: [
        // Zero observed cost on both heads counts as measured.
        makeObservation(r.runId, 'head-1', 'rev-1', 0),
        makeObservation(r.runId, 'head-2', 'rev-2', 0),
        // pending-case has cost observed but publication is after asOfMs (pending).
        makeObservation(r.runId, 'pending-case', 'rev-3', 10),
      ],
      admissions: [adm1, adm2, admPending, admUnmapped],
      publications: [
        makePublication(adm1, 'pub-1', 150),
        // Pending: published after asOfMs=500 so not yet observed.
        makePublication(admPending, 'pub-after-cutoff', 501),
      ],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.incompleteRunCount).toBe(1);
    expect(report.incompleteRuns).toEqual([{ runId: incomplete.runId, status: 'failed' }]);
    expect(report.groups).toHaveLength(1);
    const group = report.groups[0]!;
    expect(group.completedRuns).toBe(1);
    expect(group.incompleteRunCount).toBe(1);
    expect(group.incompleteRuns).toEqual([{ runId: incomplete.runId, status: 'failed' }]);
    expect(group.pullRequests).toEqual({
      both: 1,
      costOnly: 1,
      firstReviewOnly: 0,
      neither: 0,
    });
    expect(group.missingMappingCount).toBe(1);
    expect(group.unresolvedMappingCount).toBe(1);
    expect(group.pullRequestMeasurements).toEqual([
      {
        repository: 'org/other',
        pullRequestNumber: 7,
        completedCases: 1,
        observedCostCases: 1,
        costMeasured: true,
        firstReviewMeasured: false,
      },
      {
        repository: 'org/repo',
        pullRequestNumber: 7,
        completedCases: 2,
        observedCostCases: 2,
        costMeasured: true,
        firstReviewMeasured: true,
      },
    ]);
  });

  it('requires every case on a repeated-head PR to have observed cost before counting it as cost measured', () => {
    const config = makeConfig('standard');
    const r = makeReceipt(1, config, [
      makeResult('head-1', 'sha-1'),
      makeResult('head-2', 'sha-2'),
    ]);
    const adm1 = makeAdmission(r, r.results[0]!, 100);
    const report = disciplineMeasurementCoverage({
      corpus,
      assignments: [
        { caseId: 'head-1', discipline: 'api' },
        { caseId: 'head-2', discipline: 'api' },
      ],
      runs: [{ receipt: r, configuration: config }],
      mappings: [
        makeMapping(r.runId, 'head-1', 'org/repo', 9, config.preset),
        makeMapping(r.runId, 'head-2', 'org/repo', 9, config.preset),
      ],
      // Only one of the two cases mapped to org/repo#9 has cost observed.
      observations: [makeObservation(r.runId, 'head-1', 'rev-1', 0)],
      admissions: [adm1],
      publications: [makePublication(adm1, 'pub-1', 120)],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.groups[0]!.pullRequests).toEqual({
      both: 0,
      costOnly: 0,
      firstReviewOnly: 1,
      neither: 0,
    });
    expect(report.groups[0]!.costPerPrStatus).toBe('not_measured');
  });

  it('rejects conflicting mappings and duplicate assignments', () => {
    const config = makeConfig('standard');
    const r = makeReceipt(1, config, [makeResult('a', 'sha-a')]);
    const base: DisciplineMeasurementCoverageInput = {
      corpus,
      assignments: [{ caseId: 'a', discipline: 'api' }],
      runs: [{ receipt: r, configuration: config }],
      mappings: [
        makeMapping(r.runId, 'a', 'org/repo', 1, config.preset),
        makeMapping(r.runId, 'a', 'org/repo', 2, config.preset),
      ],
      observations: [],
      admissions: [],
      publications: [],
      asOfMs: 500,
      deadlineMs: 100,
    };
    expect(() => disciplineMeasurementCoverage(base)).toThrow(
      'Invalid evaluation case pull-request mapping',
    );
    expect(() =>
      disciplineMeasurementCoverage({
        ...base,
        mappings: [makeMapping(r.runId, 'a', 'org/repo', 1, config.preset)],
        assignments: [
          { caseId: 'a', discipline: 'api' },
          { caseId: 'a', discipline: 'web' },
        ],
      }),
    ).toThrow('Invalid discipline receipt assignments');
  });
});
