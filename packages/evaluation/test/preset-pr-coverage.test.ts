import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { presetPrCoverageReport } from '../src/preset-pr-coverage.js';
import * as evaluationIndex from '../src/index.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const hash = (value: string) => evaluationDocumentDigest(value);
const configuration: Config = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1.0.0',
  preset: 'standard',
  presetVersion: '1.0.0',
  model: 'model-a',
  modelVersion: '2026-01-01',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

const caseResult = (caseId: string, head = 'head'): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(caseId),
  headDigest: hash(head),
  resultDigest: hash(`result:${caseId}:${head}`),
  status: 'completed',
  truePositives: 1,
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: 1,
  blockingFalsePositives: 0,
  expectedFindings: 1,
  actualFindings: 1,
  clean: false,
  falseBlock: false,
  inlineComments: 1,
  elapsedMs: 10,
  inputTokens: 2,
  outputTokens: 1,
});

function receipt(
  id: number,
  results: EvaluationCaseResult[],
  presetConfig: Config = configuration,
  corpus = 'corpus',
  status: 'completed' | 'failed' = 'completed',
): EvaluationReceipt {
  const outcome =
    status === 'completed'
      ? { status: 'completed' as const, metrics: aggregateEvaluationScores(results) }
      : { status: 'failed' as const, metrics: null };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash(corpus),
    configurationDigest: evaluationDocumentDigest(presetConfig),
    configuration: presetConfig,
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

const evaluation = (r: EvaluationReceipt, c: Config = configuration) => ({
  receipt: r,
  configuration: c,
});

const mapping = (
  runId: string,
  caseId: string,
  repository = 'example/repo',
  pullRequestNumber = 42,
  preset = configuration.preset,
) => ({
  evaluationRunId: runId,
  caseId,
  repository,
  pullRequestNumber,
  preset,
});

const costObservation = (
  runId: string,
  caseId: string,
  reviewRunId: string,
  actualMicros: number,
) => ({
  evaluationRunId: runId,
  caseId,
  reviewRunId,
  completedAt: '2026-01-02T03:04:05Z',
  actualMicros,
});

const admission = (
  r: EvaluationReceipt,
  caseId: string,
  admittedAtMs = 1000,
  failedAtMs: number | null = null,
  head = 'head',
) => ({
  runId: r.runId,
  caseId,
  corpusDigest: r.corpusDigest,
  configurationDigest: r.configurationDigest,
  headDigest: hash(head),
  admittedAtMs,
  failedAtMs,
});

const publication = (
  r: EvaluationReceipt,
  caseId: string,
  receiptId: string,
  publishedAtMs: number,
  head = 'head',
) => ({
  runId: r.runId,
  caseId,
  corpusDigest: r.corpusDigest,
  configurationDigest: r.configurationDigest,
  headDigest: hash(head),
  receiptId,
  publishedAtMs,
  verified: true as const,
});

describe('preset PR coverage', () => {
  it('stays internal to @ctr/evaluation', () => {
    expect('presetPrCoverageReport' in evaluationIndex).toBe(false);
  });

  it('never implies complete paired coverage when cost is on one PR and publication is on another', () => {
    const r = receipt(1, [caseResult('case-1'), caseResult('case-2')]);
    const report = presetPrCoverageReport({
      evaluations: [evaluation(r)],
      mappings: [
        mapping(r.runId, 'case-1', 'example/repo', 1),
        mapping(r.runId, 'case-2', 'example/repo', 2),
      ],
      observations: [costObservation(r.runId, 'case-1', 'review-1', 250)],
      admissions: [admission(r, 'case-1', 1000), admission(r, 'case-2', 1000)],
      publications: [publication(r, 'case-2', 'pub-2', 1500)],
      asOfMs: 2000,
      deadlineMs: 1000,
    });

    expect(report.version).toBe(1);
    expect(report.groups).toHaveLength(1);
    const group = report.groups[0]!;
    expect(group.prCoverage).toEqual({
      mappedPullRequests: 2,
      pullRequestsWithActualCost: 1,
      pullRequestsWithZeroCost: 0,
      pullRequestsWithAbsentCost: 1,
      pullRequestsWithIncompleteCost: 0,
      pullRequestsWithVerifiedFirstReview: 1,
      pairedPullRequests: 0,
      complete: false,
      missingMappingCount: 0,
      missingMappings: [],
    });
    expect(group.pullRequests).toMatchObject([
      {
        repository: 'example/repo',
        pullRequestNumber: 1,
        costStatus: 'positive',
        totalActualMicros: 250,
        hasActualCost: true,
        hasVerifiedFirstReview: false,
        completePairedCoverage: false,
      },
      {
        repository: 'example/repo',
        pullRequestNumber: 2,
        costStatus: 'absent',
        totalActualMicros: null,
        hasActualCost: false,
        hasVerifiedFirstReview: true,
        completePairedCoverage: false,
      },
    ]);
  });

  it('distinguishes zero spend from absent spend and handles multiple cases on one PR', () => {
    const r = receipt(1, [
      caseResult('pr1-a'),
      caseResult('pr1-b'),
      caseResult('pr2-zero'),
      caseResult('pr3-absent'),
      caseResult('pr4-partial-a'),
      caseResult('pr4-partial-b'),
    ]);
    const report = presetPrCoverageReport({
      evaluations: [evaluation(r)],
      mappings: [
        mapping(r.runId, 'pr1-a', 'example/repo', 1),
        mapping(r.runId, 'pr1-b', 'example/repo', 1),
        mapping(r.runId, 'pr2-zero', 'example/repo', 2),
        mapping(r.runId, 'pr3-absent', 'example/repo', 3),
        mapping(r.runId, 'pr4-partial-a', 'example/repo', 4),
        mapping(r.runId, 'pr4-partial-b', 'example/repo', 4),
      ],
      observations: [
        costObservation(r.runId, 'pr1-a', 'rev-1a', 100),
        costObservation(r.runId, 'pr1-b', 'rev-1b', 250),
        costObservation(r.runId, 'pr2-zero', 'rev-2', 0),
        costObservation(r.runId, 'pr4-partial-a', 'rev-4a', 50),
      ],
      admissions: [
        admission(r, 'pr1-a', 100),
        admission(r, 'pr1-b', 120),
        admission(r, 'pr2-zero', 200),
        admission(r, 'pr3-absent', 300),
        admission(r, 'pr4-partial-a', 400),
        admission(r, 'pr4-partial-b', 420),
      ],
      publications: [
        publication(r, 'pr1-b', 'pub-1b', 500),
        publication(r, 'pr2-zero', 'pub-2', 450),
        publication(r, 'pr3-absent', 'pub-3', 550),
        publication(r, 'pr4-partial-a', 'pub-4a', 600),
      ],
      asOfMs: 2000,
      deadlineMs: 1000,
    });

    const group = report.groups[0]!;
    expect(group.prCoverage).toMatchObject({
      mappedPullRequests: 4,
      pullRequestsWithActualCost: 2,
      pullRequestsWithZeroCost: 1,
      pullRequestsWithAbsentCost: 1,
      pullRequestsWithIncompleteCost: 1,
      pullRequestsWithVerifiedFirstReview: 4,
      pairedPullRequests: 2,
      complete: false,
      missingMappingCount: 0,
    });
    expect(group.pullRequests).toMatchObject([
      {
        pullRequestNumber: 1,
        caseCount: 2,
        observedCostCases: 2,
        totalActualMicros: 350,
        costStatus: 'positive',
        hasActualCost: true,
        hasVerifiedFirstReview: true,
        completePairedCoverage: true,
        earliestVerifiedReview: {
          caseId: 'pr1-b',
          receiptId: 'pub-1b',
          durationMs: 380,
        },
      },
      {
        pullRequestNumber: 2,
        caseCount: 1,
        observedCostCases: 1,
        totalActualMicros: 0,
        costStatus: 'zero',
        hasActualCost: true,
        hasVerifiedFirstReview: true,
        completePairedCoverage: true,
      },
      {
        pullRequestNumber: 3,
        caseCount: 1,
        observedCostCases: 0,
        totalActualMicros: null,
        costStatus: 'absent',
        hasActualCost: false,
        hasVerifiedFirstReview: true,
        completePairedCoverage: false,
      },
      {
        pullRequestNumber: 4,
        caseCount: 2,
        observedCostCases: 1,
        totalActualMicros: null,
        costStatus: 'incomplete',
        hasActualCost: false,
        hasVerifiedFirstReview: true,
        completePairedCoverage: false,
      },
    ]);
  });

  it('deduplicates retry publications and ignores retries after asOfMs', () => {
    const r = receipt(1, [caseResult('case-1')]);
    const report = presetPrCoverageReport({
      evaluations: [evaluation(r)],
      mappings: [mapping(r.runId, 'case-1', 'example/repo', 7)],
      observations: [costObservation(r.runId, 'case-1', 'rev-1', 0)],
      admissions: [admission(r, 'case-1', 1000)],
      publications: [
        publication(r, 'case-1', 'retry-late', 1800),
        publication(r, 'case-1', 'retry-first', 1200),
        publication(r, 'case-1', 'retry-first', 1200),
        publication(r, 'case-1', 'retry-future', 2500),
      ],
      asOfMs: 2000,
      deadlineMs: 500,
    });

    const pr = report.groups[0]!.pullRequests[0]!;
    expect(pr.completePairedCoverage).toBe(true);
    expect(pr.costStatus).toBe('zero');
    expect(pr.earliestVerifiedReview).toEqual({
      runId: r.runId,
      caseId: 'case-1',
      headDigest: hash('head'),
      receiptId: 'retry-first',
      admittedAtMs: 1000,
      publishedAtMs: 1200,
      durationMs: 200,
      late: false,
    });
    expect(report.groups[0]!.prCoverage.complete).toBe(true);
  });

  it('keeps incomplete runs separate and exposes missing mappings without changing the PR denominator', () => {
    const completed = receipt(1, [caseResult('mapped'), caseResult('unmapped')]);
    const failed = receipt(2, [caseResult('failed-case')], configuration, 'corpus', 'failed');
    const report = presetPrCoverageReport({
      evaluations: [evaluation(completed), evaluation(failed)],
      mappings: [mapping(completed.runId, 'mapped', 'example/repo', 10)],
      observations: [costObservation(completed.runId, 'mapped', 'rev-1', 99)],
      admissions: [admission(completed, 'mapped', 1000), admission(completed, 'unmapped', 1000)],
      publications: [publication(completed, 'mapped', 'pub-1', 1100)],
      asOfMs: 2000,
      deadlineMs: 500,
    });

    const group = report.groups[0]!;
    expect(group.incompleteRuns).toEqual([{ runId: failed.runId, status: 'failed' }]);
    expect(group.prCoverage).toEqual({
      mappedPullRequests: 1,
      pullRequestsWithActualCost: 1,
      pullRequestsWithZeroCost: 0,
      pullRequestsWithAbsentCost: 0,
      pullRequestsWithIncompleteCost: 0,
      pullRequestsWithVerifiedFirstReview: 1,
      pairedPullRequests: 1,
      complete: false,
      missingMappingCount: 1,
      missingMappings: [{ runId: completed.runId, caseId: 'unmapped' }],
    });
    expect(group.unresolvedMappingCount).toBe(1);
    expect(group.unresolvedMappings).toEqual([
      { runId: completed.runId, caseId: 'unmapped', headDigest: hash('head') },
    ]);
  });

  it('preserves exact corpus, agent, preset, and model versions and counts distinct repository+PR pairs', () => {
    const v1 = configuration;
    const v2Preset: Config = { ...configuration, presetVersion: '2.0.0' };
    const v2Agent: Config = { ...configuration, agentVersion: '2.0.0' };
    const v2Model: Config = { ...configuration, modelVersion: '2026-02-01' };

    const r1 = receipt(1, [caseResult('a'), caseResult('b')], v1, 'corpus-a');
    const r2 = receipt(2, [caseResult('a')], v2Preset, 'corpus-a');
    const r3 = receipt(3, [caseResult('a')], v2Agent, 'corpus-a');
    const r4 = receipt(4, [caseResult('a')], v2Model, 'corpus-a');
    const r5 = receipt(5, [caseResult('a')], v1, 'corpus-b');

    const report = presetPrCoverageReport({
      evaluations: [
        evaluation(r1, v1),
        evaluation(r2, v2Preset),
        evaluation(r3, v2Agent),
        evaluation(r4, v2Model),
        evaluation(r5, v1),
      ],
      mappings: [
        mapping(r1.runId, 'a', 'org/alpha', 1),
        mapping(r1.runId, 'b', 'org/beta', 1),
        mapping(r2.runId, 'a', 'org/alpha', 1),
        mapping(r3.runId, 'a', 'org/alpha', 1),
        mapping(r4.runId, 'a', 'org/alpha', 1),
        mapping(r5.runId, 'a', 'org/alpha', 1),
      ],
      observations: [
        costObservation(r1.runId, 'a', 'rev-1a', 10),
        costObservation(r1.runId, 'b', 'rev-1b', 20),
        costObservation(r2.runId, 'a', 'rev-2', 30),
        costObservation(r3.runId, 'a', 'rev-3', 40),
        costObservation(r4.runId, 'a', 'rev-4', 50),
        costObservation(r5.runId, 'a', 'rev-5', 60),
      ],
      admissions: [
        admission(r1, 'a', 100),
        admission(r1, 'b', 100),
        admission(r2, 'a', 100),
        admission(r3, 'a', 100),
        admission(r4, 'a', 100),
        admission(r5, 'a', 100),
      ],
      publications: [
        publication(r1, 'a', 'pub-1a', 200),
        publication(r1, 'b', 'pub-1b', 200),
        publication(r2, 'a', 'pub-2', 200),
        publication(r3, 'a', 'pub-3', 200),
        publication(r4, 'a', 'pub-4', 200),
        publication(r5, 'a', 'pub-5', 200),
      ],
      asOfMs: 1000,
      deadlineMs: 500,
    });

    expect(report.groups).toHaveLength(5);
    const corpusAGroup = report.groups.find(
      (g) =>
        g.corpusDigest === hash('corpus-a') &&
        g.configuration.presetVersion === '1.0.0' &&
        g.configuration.agentVersion === '1.0.0' &&
        g.configuration.modelVersion === '2026-01-01',
    )!;
    expect(corpusAGroup.prCoverage.mappedPullRequests).toBe(2);
    expect(corpusAGroup.prCoverage.pairedPullRequests).toBe(2);
    expect(corpusAGroup.prCoverage.complete).toBe(true);
  });

  it('produces identical output for reordered inputs', () => {
    const r1 = receipt(1, [caseResult('case-1'), caseResult('case-2')]);
    const r2 = receipt(2, [caseResult('case-3')]);
    const evals = [evaluation(r1), evaluation(r2)];
    const maps = [
      mapping(r1.runId, 'case-1', 'example/repo', 1),
      mapping(r1.runId, 'case-2', 'example/repo', 2),
      mapping(r2.runId, 'case-3', 'example/repo', 1),
    ];
    const obs = [
      costObservation(r1.runId, 'case-1', 'rev-1', 10),
      costObservation(r1.runId, 'case-2', 'rev-2', 20),
      costObservation(r2.runId, 'case-3', 'rev-3', 30),
    ];
    const adms = [
      admission(r1, 'case-1', 100),
      admission(r1, 'case-2', 200),
      admission(r2, 'case-3', 150),
    ];
    const pubs = [
      publication(r1, 'case-1', 'pub-1', 300),
      publication(r1, 'case-2', 'pub-2', 400),
      publication(r2, 'case-3', 'pub-3', 350),
    ];

    const forward = presetPrCoverageReport({
      evaluations: evals,
      mappings: maps,
      observations: obs,
      admissions: adms,
      publications: pubs,
      asOfMs: 1000,
      deadlineMs: 500,
    });
    const reversed = presetPrCoverageReport({
      evaluations: [...evals].reverse(),
      mappings: [...maps].reverse(),
      observations: [...obs].reverse(),
      admissions: [...adms].reverse(),
      publications: [...pubs].reverse(),
      asOfMs: 1000,
      deadlineMs: 500,
    });

    expect(reversed).toEqual(forward);
  });

  it('rejects conflicting mappings, preset mismatches, and non-snapshot inputs', () => {
    const r = receipt(1, [caseResult('case-1')]);
    const validMapping = mapping(r.runId, 'case-1', 'example/repo', 10);
    const base = {
      evaluations: [evaluation(r)],
      mappings: [validMapping],
      observations: [costObservation(r.runId, 'case-1', 'rev-1', 10)],
      admissions: [admission(r, 'case-1', 100)],
      publications: [publication(r, 'case-1', 'pub-1', 200)],
      asOfMs: 1000,
      deadlineMs: 500,
    };

    expect(() =>
      presetPrCoverageReport({
        ...base,
        mappings: [validMapping, { ...validMapping, pullRequestNumber: 11 }],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');

    expect(() =>
      presetPrCoverageReport({
        ...base,
        mappings: [{ ...validMapping, preset: 'deep' }],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');

    let readCount = 0;
    const dynamicMapping = {
      evaluationRunId: r.runId,
      caseId: 'case-1',
      repository: 'example/repo',
      preset: configuration.preset,
      get pullRequestNumber() {
        readCount++;
        return readCount === 1 ? 10 : 99;
      },
    };
    expect(() => presetPrCoverageReport({ ...base, mappings: [dynamicMapping] })).toThrow();

    const failed = receipt(2, [caseResult('case-x')], configuration, 'corpus', 'failed');
    expect(() =>
      presetPrCoverageReport({
        ...base,
        evaluations: [evaluation(r), evaluation(failed)],
        mappings: [validMapping, mapping(failed.runId, 'case-x', 'example/repo', 12)],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
  });
});
