import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { disciplineCostByPr } from '../src/discipline-cost-by-pr.js';
import {
  disciplineCostDistribution,
  type DisciplineCostDistributionInput,
  type DisciplineCostDistributionReport,
} from '../src/discipline-cost-distribution.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const hash = (value: string) => evaluationDocumentDigest(value);

const standardConfig: Config = {
  mode: 'recorded-reference-v1',
  agent: 'agent',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

const deepConfig: Config = {
  ...standardConfig,
  preset: 'deep',
  presetVersion: '2',
};

const corpus = { id: 'corpus', revision: '1', digest: hash('corpus') };

const caseResult = (caseId: string): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(caseId),
  headDigest: hash('head'),
  resultDigest: hash(`result-${caseId}`),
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
  options: {
    configuration?: Config;
    status?: 'completed' | 'failed' | 'cancelled' | 'timed_out' | 'incomplete';
    replayed?: boolean;
  } = {},
): EvaluationReceipt {
  const configuration = options.configuration ?? standardConfig;
  const status = options.status ?? 'completed';
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(results) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: corpus.digest,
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

const runEntry = (r: EvaluationReceipt, configuration = r.configuration as Config) => ({
  receipt: r,
  configuration,
});

const mapping = (
  evaluationRunId: string,
  caseId: string,
  repository = 'org/repo',
  pullRequestNumber = 7,
  preset = standardConfig.preset,
) => ({
  evaluationRunId,
  caseId,
  repository,
  pullRequestNumber,
  preset,
});

const observation = (
  evaluationRunId: string,
  caseId: string,
  reviewRunId: string,
  actualMicros: number,
  extra?: { committedMicros?: number; reservedMicros?: number },
) => ({
  evaluationRunId,
  caseId,
  reviewRunId,
  completedAt: '2026-02-03T04:05:06Z',
  actualMicros,
  ...(extra?.committedMicros === undefined ? {} : { committedMicros: extra.committedMicros }),
  ...(extra?.reservedMicros === undefined ? {} : { reservedMicros: extra.reservedMicros }),
});

function assertReconcilesWithSummary(
  report: DisciplineCostDistributionReport,
  input: DisciplineCostDistributionInput,
): void {
  const summary = disciplineCostByPr(input);
  expect(report.groups).toHaveLength(summary.groups.length);

  for (let index = 0; index < report.groups.length; index++) {
    const group = report.groups[index]!;
    const baseGroup = summary.groups[index]!;
    expect(group).toMatchObject(baseGroup);

    if (!group.costCoverage.complete) {
      expect(group.costPerPr).toBeNull();
      expect(group.costPerPrStatus).toBe('not_measured');
      expect(group.costDistribution).toBeNull();
      expect(group.costDistributionStatus).toBe('not_measured');
      continue;
    }

    expect(group.costPerPr).not.toBeNull();
    expect(group.costPerPrStatus).toBe('measured');
    expect(group.costDistributionStatus).toBe('measured');
    const dist = group.costDistribution!;

    const reconstructedReviews = dist.frequencies.reduce((sum, entry) => sum + entry.reviews, 0);
    const reconstructedTotalCost = dist.frequencies.reduce(
      (sum, entry) => sum + entry.actualMicros * entry.reviews,
      0,
    );

    expect(reconstructedReviews).toBe(dist.reviews);
    expect(reconstructedTotalCost).toBe(dist.totalActualMicros);
    expect(dist.totalActualMicros).toBe(group.costPerPr!.totalActualMicros);
    expect(dist.observedReviewRuns).toBe(group.costPerPr!.runs);
    expect(dist.observedReviewRuns).toBe(group.costCoverage.observedCases);
    expect(dist.distinctPullRequests).toBe(group.costPerPr!.pullRequests);
    expect(dist.maximum.pullRequests.length).toBeGreaterThanOrEqual(1);
    expect(dist.maximum.actualMicros).toBe(
      dist.frequencies[dist.frequencies.length - 1]!.actualMicros,
    );
  }
}

describe('discipline cost distribution', () => {
  it('distinguishes two presets with equal mean cost per PR but different expensive reviews', () => {
    const standardRun = receipt(1, [caseResult('a'), caseResult('b')], {
      configuration: standardConfig,
    });
    const deepRun = receipt(2, [caseResult('a'), caseResult('b')], {
      configuration: deepConfig,
    });

    const data: DisciplineCostDistributionInput = {
      corpus,
      assignments: [
        { caseId: 'a', discipline: 'api' },
        { caseId: 'b', discipline: 'api' },
      ],
      runs: [runEntry(standardRun), runEntry(deepRun)],
      mappings: [
        mapping(standardRun.runId, 'a', 'org/repo', 10, standardConfig.preset),
        mapping(standardRun.runId, 'b', 'org/repo', 11, standardConfig.preset),
        mapping(deepRun.runId, 'a', 'org/repo', 10, deepConfig.preset),
        mapping(deepRun.runId, 'b', 'org/repo', 11, deepConfig.preset),
      ],
      observations: [
        // standard: [500, 500] -> mean 500, tied max 500
        observation(standardRun.runId, 'a', 'rev-s1', 500),
        observation(standardRun.runId, 'b', 'rev-s2', 500),
        // deep: [0, 1000] -> mean 500, explicit zero + expensive 1000 max
        observation(deepRun.runId, 'a', 'rev-d1', 0),
        observation(deepRun.runId, 'b', 'rev-d2', 1000),
      ],
    };

    const report = disciplineCostDistribution(data);
    assertReconcilesWithSummary(report, data);

    const standardGroup = report.groups.find((g) => g.group.preset === 'standard')!;
    const deepGroup = report.groups.find((g) => g.group.preset === 'deep')!;

    expect(standardGroup.costPerPr!.averageActualMicros).toBe(500);
    expect(deepGroup.costPerPr!.averageActualMicros).toBe(500);

    expect(standardGroup.costDistribution).toEqual({
      reviews: 2,
      distinctPullRequests: 2,
      observedReviewRuns: 2,
      totalActualMicros: 1000,
      frequencies: [{ actualMicros: 500, reviews: 2 }],
      maximum: {
        actualMicros: 500,
        pullRequests: [
          { evaluationRunId: standardRun.runId, repository: 'org/repo', pullRequestNumber: 10 },
          { evaluationRunId: standardRun.runId, repository: 'org/repo', pullRequestNumber: 11 },
        ],
      },
    });

    expect(deepGroup.costDistribution).toEqual({
      reviews: 2,
      distinctPullRequests: 2,
      observedReviewRuns: 2,
      totalActualMicros: 1000,
      frequencies: [
        { actualMicros: 0, reviews: 1 },
        { actualMicros: 1000, reviews: 1 },
      ],
      maximum: {
        actualMicros: 1000,
        pullRequests: [
          { evaluationRunId: deepRun.runId, repository: 'org/repo', pullRequestNumber: 11 },
        ],
      },
    });
  });

  it('groups by exact versioned configuration, discipline, run and normalized repository PR identity for shared PRs and overlapping disciplines', () => {
    const standardV2: Config = { ...standardConfig, presetVersion: '2' };
    const standardAltTimeout: Config = { ...standardConfig, perCaseTimeoutMs: 2000 };

    const r1 = receipt(1, [caseResult('a'), caseResult('b'), caseResult('c'), caseResult('d')], {
      configuration: standardConfig,
    });
    const r2 = receipt(2, [caseResult('a'), caseResult('b'), caseResult('c'), caseResult('d')], {
      configuration: standardAltTimeout,
    });
    const r3 = receipt(3, [caseResult('a'), caseResult('b'), caseResult('c'), caseResult('d')], {
      configuration: standardV2,
    });

    const data: DisciplineCostDistributionInput = {
      corpus,
      assignments: [
        { caseId: 'a', discipline: 'api' },
        { caseId: 'b', discipline: 'api' },
        { caseId: 'c', discipline: 'web' },
        { caseId: 'd', discipline: 'api' },
      ],
      runs: [runEntry(r1), runEntry(r2), runEntry(r3)],
      mappings: [
        // Run 1: a & b share Org/One#7 (api), c overlaps on org/one#7 (web), d is org/two#7 (api)
        mapping(r1.runId, 'a', ' Org/One ', 7),
        mapping(r1.runId, 'b', 'org/one', 7),
        mapping(r1.runId, 'c', 'ORG/ONE', 7),
        mapping(r1.runId, 'd', 'org/two', 7),
        // Run 2 (same versioned config, different timeout): repeats org/one#7 and org/two#7
        mapping(r2.runId, 'a', 'org/one', 7),
        mapping(r2.runId, 'b', 'org/one', 7),
        mapping(r2.runId, 'c', 'org/one', 7),
        mapping(r2.runId, 'd', 'org/two', 7),
        // Run 3 (different presetVersion): isolated into its own versioned group
        mapping(r3.runId, 'a', 'org/one', 7),
        mapping(r3.runId, 'b', 'org/one', 7),
        mapping(r3.runId, 'c', 'org/one', 7),
        mapping(r3.runId, 'd', 'org/two', 7),
      ],
      observations: [
        // Run 1: api org/one#7 = 10 + 20 = 30, api org/two#7 = 30 (tie!), web org/one#7 = 100
        observation(r1.runId, 'a', 'rev-1a', 10),
        observation(r1.runId, 'b', 'rev-1b', 20),
        observation(r1.runId, 'c', 'rev-1c', 100),
        observation(r1.runId, 'd', 'rev-1d', 30),
        // Run 2: api org/one#7 = 15 + 15 = 30 (3-way tie at 30!), api org/two#7 = 5, web org/one#7 = 100 (2-way tie!)
        observation(r2.runId, 'a', 'rev-2a', 15),
        observation(r2.runId, 'b', 'rev-2b', 15),
        observation(r2.runId, 'c', 'rev-2c', 100),
        observation(r2.runId, 'd', 'rev-2d', 5),
        // Run 3 (presetVersion 2): api org/one#7 = 4 + 6 = 10, api org/two#7 = 2, web org/one#7 = 7
        observation(r3.runId, 'a', 'rev-3a', 4),
        observation(r3.runId, 'b', 'rev-3b', 6),
        observation(r3.runId, 'c', 'rev-3c', 7),
        observation(r3.runId, 'd', 'rev-3d', 2),
      ],
    };

    const report = disciplineCostDistribution(data);
    assertReconcilesWithSummary(report, data);
    expect(report.groups).toHaveLength(4);

    const apiV1 = report.groups.find(
      (g) => g.group.presetVersion === '1' && g.discipline === 'api',
    )!;
    expect(apiV1.configurationDigests).toHaveLength(2);
    expect(apiV1.costDistribution).toEqual({
      reviews: 4,
      distinctPullRequests: 2,
      observedReviewRuns: 6,
      totalActualMicros: 95,
      frequencies: [
        { actualMicros: 5, reviews: 1 },
        { actualMicros: 30, reviews: 3 },
      ],
      maximum: {
        actualMicros: 30,
        pullRequests: [
          { evaluationRunId: r1.runId, repository: 'org/one', pullRequestNumber: 7 },
          { evaluationRunId: r1.runId, repository: 'org/two', pullRequestNumber: 7 },
          { evaluationRunId: r2.runId, repository: 'org/one', pullRequestNumber: 7 },
        ],
      },
    });

    const webV1 = report.groups.find(
      (g) => g.group.presetVersion === '1' && g.discipline === 'web',
    )!;
    expect(webV1.costDistribution).toEqual({
      reviews: 2,
      distinctPullRequests: 1,
      observedReviewRuns: 2,
      totalActualMicros: 200,
      frequencies: [{ actualMicros: 100, reviews: 2 }],
      maximum: {
        actualMicros: 100,
        pullRequests: [
          { evaluationRunId: r1.runId, repository: 'org/one', pullRequestNumber: 7 },
          { evaluationRunId: r2.runId, repository: 'org/one', pullRequestNumber: 7 },
        ],
      },
    });

    const apiV2 = report.groups.find(
      (g) => g.group.presetVersion === '2' && g.discipline === 'api',
    )!;
    expect(apiV2.costDistribution).toEqual({
      reviews: 2,
      distinctPullRequests: 2,
      observedReviewRuns: 3,
      totalActualMicros: 12,
      frequencies: [
        { actualMicros: 2, reviews: 1 },
        { actualMicros: 10, reviews: 1 },
      ],
      maximum: {
        actualMicros: 10,
        pullRequests: [{ evaluationRunId: r3.runId, repository: 'org/one', pullRequestNumber: 7 }],
      },
    });
  });

  it('preserves explicit zero actual costs without substituting committed or reserved micros', () => {
    const r = receipt(1, [caseResult('a'), caseResult('b')]);
    const data: DisciplineCostDistributionInput = {
      corpus,
      assignments: [
        { caseId: 'a', discipline: 'api' },
        { caseId: 'b', discipline: 'api' },
      ],
      runs: [runEntry(r)],
      mappings: [mapping(r.runId, 'a', 'org/repo', 1), mapping(r.runId, 'b', 'org/repo', 2)],
      observations: [
        observation(r.runId, 'a', 'rev-a', 0, { committedMicros: 500, reservedMicros: 250 }),
        observation(r.runId, 'b', 'rev-b', 0, { committedMicros: 900, reservedMicros: 100 }),
      ],
    };

    const report = disciplineCostDistribution(data);
    assertReconcilesWithSummary(report, data);
    expect(report.groups[0]).toMatchObject({
      costPerPrStatus: 'measured',
      costDistributionStatus: 'measured',
      costDistribution: {
        reviews: 2,
        distinctPullRequests: 2,
        observedReviewRuns: 2,
        totalActualMicros: 0,
        frequencies: [{ actualMicros: 0, reviews: 2 }],
        maximum: {
          actualMicros: 0,
          pullRequests: [
            { evaluationRunId: r.runId, repository: 'org/repo', pullRequestNumber: 1 },
            { evaluationRunId: r.runId, repository: 'org/repo', pullRequestNumber: 2 },
          ],
        },
      },
    });
  });

  it('deduplicates exact replay receipts without double-counting costs or reviews', () => {
    const r = receipt(1, [caseResult('a'), caseResult('b')]);
    const replay = receipt(1, [caseResult('a'), caseResult('b')], { replayed: true });
    const data: DisciplineCostDistributionInput = {
      corpus,
      assignments: [
        { caseId: 'a', discipline: 'api' },
        { caseId: 'b', discipline: 'api' },
      ],
      runs: [runEntry(r), runEntry(replay)],
      mappings: [mapping(r.runId, 'a', 'org/repo', 1), mapping(r.runId, 'b', 'org/repo', 2)],
      observations: [
        observation(r.runId, 'a', 'rev-a', 40),
        observation(r.runId, 'b', 'rev-b', 90),
      ],
    };

    const report = disciplineCostDistribution(data);
    assertReconcilesWithSummary(report, data);
    expect(report.groups[0]).toMatchObject({
      completedRuns: 1,
      costDistribution: {
        reviews: 2,
        distinctPullRequests: 2,
        observedReviewRuns: 2,
        totalActualMicros: 130,
        frequencies: [
          { actualMicros: 40, reviews: 1 },
          { actualMicros: 90, reviews: 1 },
        ],
        maximum: {
          actualMicros: 90,
          pullRequests: [
            { evaluationRunId: r.runId, repository: 'org/repo', pullRequestNumber: 2 },
          ],
        },
      },
    });
  });

  it('withholds distributions when observations or mappings are missing or only incomplete runs exist', () => {
    const completed = receipt(1, [caseResult('a'), caseResult('b'), caseResult('c')]);
    const failed = receipt(2, [caseResult('a'), caseResult('b'), caseResult('c')], {
      status: 'failed',
    });
    const failedOnly = receipt(3, [caseResult('a'), caseResult('b'), caseResult('c')], {
      configuration: deepConfig,
      status: 'cancelled',
    });

    const data: DisciplineCostDistributionInput = {
      corpus,
      assignments: [
        { caseId: 'a', discipline: 'api' },
        { caseId: 'b', discipline: 'web' },
        { caseId: 'c', discipline: 'infra' },
      ],
      runs: [runEntry(completed), runEntry(failed), runEntry(failedOnly)],
      mappings: [
        mapping(completed.runId, 'a', 'org/repo', 1),
        mapping(completed.runId, 'b', 'org/repo', 2),
        // 'c' (infra) has no mapping
      ],
      observations: [
        observation(completed.runId, 'a', 'rev-a', 25),
        // 'b' (web) has a mapping but no observation
      ],
    };

    const report = disciplineCostDistribution(data);
    assertReconcilesWithSummary(report, data);

    const api = report.groups.find((g) => g.group.preset === 'standard' && g.discipline === 'api')!;
    expect(api).toMatchObject({
      completedRuns: 1,
      incompleteRuns: [{ runId: failed.runId, status: 'failed' }],
      costCoverage: { completedCases: 1, mappedCases: 1, observedCases: 1, complete: true },
      costDistributionStatus: 'measured',
      costDistribution: {
        reviews: 1,
        totalActualMicros: 25,
        frequencies: [{ actualMicros: 25, reviews: 1 }],
      },
    });

    const web = report.groups.find((g) => g.group.preset === 'standard' && g.discipline === 'web')!;
    expect(web).toMatchObject({
      costCoverage: { completedCases: 1, mappedCases: 1, observedCases: 0, complete: false },
      costPerPr: null,
      costDistribution: null,
      costDistributionStatus: 'not_measured',
    });

    const infra = report.groups.find(
      (g) => g.group.preset === 'standard' && g.discipline === 'infra',
    )!;
    expect(infra).toMatchObject({
      costCoverage: { completedCases: 1, mappedCases: 0, observedCases: 0, complete: false },
      costPerPr: null,
      costDistribution: null,
      costDistributionStatus: 'not_measured',
    });

    const deepGroups = report.groups.filter((g) => g.group.preset === 'deep');
    expect(deepGroups).toHaveLength(3);
    for (const group of deepGroups) {
      expect(group).toMatchObject({
        completedRuns: 0,
        incompleteRuns: [{ runId: failedOnly.runId, status: 'cancelled' }],
        costCoverage: { completedCases: 0, mappedCases: 0, observedCases: 0, complete: false },
        costPerPr: null,
        costDistribution: null,
        costDistributionStatus: 'not_measured',
      });
    }
  });

  it('rejects conflicting costs, conflicting receipts, duplicate assignments, preset mismatches, and invalid inputs', () => {
    const r1 = receipt(1, [caseResult('a'), caseResult('b')]);
    const r2 = receipt(2, [caseResult('a'), caseResult('b')]);
    const base: DisciplineCostDistributionInput = {
      corpus,
      assignments: [
        { caseId: 'a', discipline: 'api' },
        { caseId: 'b', discipline: 'api' },
      ],
      runs: [runEntry(r1)],
      mappings: [mapping(r1.runId, 'a', 'org/repo', 1), mapping(r1.runId, 'b', 'org/repo', 2)],
      observations: [
        observation(r1.runId, 'a', 'rev-a', 10),
        observation(r1.runId, 'b', 'rev-b', 20),
      ],
    };

    // Conflicting cost for the same (evaluationRunId, caseId)
    expect(() =>
      disciplineCostDistribution({
        ...base,
        observations: [...base.observations, observation(r1.runId, 'a', 'rev-a-conflict', 99)],
      }),
    ).toThrow('Invalid or duplicate cost observation identity');

    // Reused reviewRunId (with whitespace padding) carrying conflicting cost
    expect(() =>
      disciplineCostDistribution({
        ...base,
        observations: [
          observation(r1.runId, 'a', 'same-review', 10),
          observation(r1.runId, 'b', ' same-review ', 99),
        ],
      }),
    ).toThrow('Invalid or duplicate cost observation identity');

    // Conflicting receipt for the same runId
    const conflictingReceipt = receipt(1, [caseResult('a'), { ...caseResult('b'), elapsedMs: 99 }]);
    expect(() =>
      disciplineCostDistribution({
        ...base,
        runs: [runEntry(r1), runEntry(conflictingReceipt)],
      }),
    ).toThrow('Conflicting receipts');

    // Duplicate discipline assignment
    expect(() =>
      disciplineCostDistribution({
        ...base,
        assignments: [
          { caseId: 'a', discipline: 'api' },
          { caseId: 'a', discipline: 'web' },
          { caseId: 'b', discipline: 'api' },
        ],
      }),
    ).toThrow('Invalid discipline receipt assignments');

    // Preset mismatch on mapping
    expect(() =>
      disciplineCostDistribution({
        ...base,
        mappings: [
          mapping(r1.runId, 'a', 'org/repo', 1, 'deep'),
          mapping(r1.runId, 'b', 'org/repo', 2),
        ],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');

    // Mapping for a failed run
    const failed = receipt(3, [caseResult('a'), caseResult('b')], { status: 'failed' });
    expect(() =>
      disciplineCostDistribution({
        ...base,
        runs: [runEntry(r1), runEntry(failed)],
        mappings: [...base.mappings, mapping(failed.runId, 'a', 'org/repo', 3)],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');

    // Observation referencing an unmapped case
    expect(() =>
      disciplineCostDistribution({
        ...base,
        runs: [runEntry(r1), runEntry(r2)],
        observations: [...base.observations, observation(r2.runId, 'a', 'rev-unmapped', 15)],
      }),
    ).toThrow('Invalid or duplicate cost observation identity');

    // Negative and fractional costs
    expect(() =>
      disciplineCostDistribution({
        ...base,
        observations: [
          observation(r1.runId, 'a', 'rev-a', -1),
          observation(r1.runId, 'b', 'rev-b', 20),
        ],
      }),
    ).toThrow();
    expect(() =>
      disciplineCostDistribution({
        ...base,
        observations: [
          observation(r1.runId, 'a', 'rev-a', 10.5),
          observation(r1.runId, 'b', 'rev-b', 20),
        ],
      }),
    ).toThrow();
  });

  it('produces identical output regardless of input array ordering', () => {
    const r1 = receipt(1, [caseResult('a'), caseResult('b'), caseResult('c')]);
    const r2 = receipt(2, [caseResult('a'), caseResult('b'), caseResult('c')]);
    const r3 = receipt(3, [caseResult('a'), caseResult('b'), caseResult('c')], {
      configuration: deepConfig,
    });
    const forward: DisciplineCostDistributionInput = {
      corpus,
      assignments: [
        { caseId: 'a', discipline: 'api' },
        { caseId: 'b', discipline: 'api' },
        { caseId: 'c', discipline: 'web' },
      ],
      runs: [runEntry(r1), runEntry(r2), runEntry(r3)],
      mappings: [
        mapping(r1.runId, 'a', 'org/a', 1),
        mapping(r1.runId, 'b', 'org/b', 2),
        mapping(r1.runId, 'c', 'org/a', 1),
        mapping(r2.runId, 'a', 'org/a', 1),
        mapping(r2.runId, 'b', 'org/b', 2),
        mapping(r2.runId, 'c', 'org/a', 1),
        mapping(r3.runId, 'a', 'org/a', 1, deepConfig.preset),
        mapping(r3.runId, 'b', 'org/b', 2, deepConfig.preset),
        mapping(r3.runId, 'c', 'org/a', 1, deepConfig.preset),
      ],
      observations: [
        observation(r1.runId, 'a', 'rev-1a', 50),
        observation(r1.runId, 'b', 'rev-1b', 50),
        observation(r1.runId, 'c', 'rev-1c', 0),
        observation(r2.runId, 'a', 'rev-2a', 50),
        observation(r2.runId, 'b', 'rev-2b', 10),
        observation(r2.runId, 'c', 'rev-2c', 25),
        observation(r3.runId, 'a', 'rev-3a', 12),
        observation(r3.runId, 'b', 'rev-3b', 12),
        observation(r3.runId, 'c', 'rev-3c', 3),
      ],
    };

    const reversed: DisciplineCostDistributionInput = {
      corpus,
      assignments: [...forward.assignments].reverse(),
      runs: [...forward.runs].reverse(),
      mappings: [...forward.mappings].reverse(),
      observations: [...forward.observations].reverse(),
    };

    const reportForward = disciplineCostDistribution(forward);
    const reportReversed = disciplineCostDistribution(reversed);
    expect(reportForward).toEqual(reportReversed);
    assertReconcilesWithSummary(reportForward, forward);
  });

  it('enforces safe integer arithmetic at the MAX_SAFE_INTEGER boundary and rejects overflow', () => {
    const halfLow = Math.floor(Number.MAX_SAFE_INTEGER / 2); // 4503599627370495
    const halfHigh = Number.MAX_SAFE_INTEGER - halfLow; // 4503599627370496
    const r = receipt(1, [caseResult('a'), caseResult('b')]);

    // Exact MAX_SAFE_INTEGER total across two cases on one PR succeeds and reconciles.
    const exactMax: DisciplineCostDistributionInput = {
      corpus,
      assignments: [
        { caseId: 'a', discipline: 'api' },
        { caseId: 'b', discipline: 'api' },
      ],
      runs: [runEntry(r)],
      mappings: [mapping(r.runId, 'a', 'org/repo', 1), mapping(r.runId, 'b', 'org/repo', 1)],
      observations: [
        observation(r.runId, 'a', 'rev-a', halfLow),
        observation(r.runId, 'b', 'rev-b', halfHigh),
      ],
    };
    const exactReport = disciplineCostDistribution(exactMax);
    assertReconcilesWithSummary(exactReport, exactMax);
    expect(exactReport.groups[0]!.costDistribution).toMatchObject({
      reviews: 1,
      totalActualMicros: Number.MAX_SAFE_INTEGER,
      frequencies: [{ actualMicros: Number.MAX_SAFE_INTEGER, reviews: 1 }],
      maximum: { actualMicros: Number.MAX_SAFE_INTEGER },
    });

    // Two tied PRs each at halfLow: frequency subtotal 2 * halfLow = MAX_SAFE_INTEGER - 1 succeeds.
    const tiedSafe: DisciplineCostDistributionInput = {
      corpus,
      assignments: [
        { caseId: 'a', discipline: 'api' },
        { caseId: 'b', discipline: 'api' },
      ],
      runs: [runEntry(r)],
      mappings: [mapping(r.runId, 'a', 'org/repo', 1), mapping(r.runId, 'b', 'org/repo', 2)],
      observations: [
        observation(r.runId, 'a', 'rev-a', halfLow),
        observation(r.runId, 'b', 'rev-b', halfLow),
      ],
    };
    const tiedReport = disciplineCostDistribution(tiedSafe);
    assertReconcilesWithSummary(tiedReport, tiedSafe);
    expect(tiedReport.groups[0]!.costDistribution).toMatchObject({
      reviews: 2,
      totalActualMicros: Number.MAX_SAFE_INTEGER - 1,
      frequencies: [{ actualMicros: halfLow, reviews: 2 }],
    });

    // Overflow across two cases on the same PR rejects.
    expect(() =>
      disciplineCostDistribution({
        ...exactMax,
        observations: [
          observation(r.runId, 'a', 'rev-a', Number.MAX_SAFE_INTEGER),
          observation(r.runId, 'b', 'rev-b', 1),
        ],
      }),
    ).toThrow();

    // Overflow across two distinct PRs rejects.
    expect(() =>
      disciplineCostDistribution({
        ...tiedSafe,
        observations: [
          observation(r.runId, 'a', 'rev-a', halfHigh),
          observation(r.runId, 'b', 'rev-b', halfHigh),
        ],
      }),
    ).toThrow();
  });

  it('captures plain input snapshots once without invoking inherited iterators and returns empty groups for empty runs', () => {
    const emptyReport = disciplineCostDistribution({
      corpus,
      assignments: [{ caseId: 'a', discipline: 'api' }],
      runs: [],
      mappings: [],
      observations: [],
    });
    expect(emptyReport).toEqual({ version: 1, groups: [] });

    const r = receipt(1, [caseResult('a'), caseResult('b')]);
    const realObservations = [
      observation(r.runId, 'a', 'rev-a', 10),
      observation(r.runId, 'b', 'rev-b', 50),
    ];
    const swappedObservations = [
      observation(r.runId, 'a', 'rev-a', 999),
      observation(r.runId, 'b', 'rev-b', 999),
    ];
    let iteratorCalls = 0;
    const proto = Object.create(Array.prototype) as typeof realObservations;
    Object.defineProperty(proto, Symbol.iterator, {
      configurable: true,
      value() {
        iteratorCalls += 1;
        return swappedObservations[Symbol.iterator]();
      },
    });
    Object.setPrototypeOf(realObservations, proto);

    const report = disciplineCostDistribution({
      corpus,
      assignments: [
        { caseId: 'a', discipline: 'api' },
        { caseId: 'b', discipline: 'api' },
      ],
      runs: [runEntry(r)],
      mappings: [mapping(r.runId, 'a', 'org/repo', 1), mapping(r.runId, 'b', 'org/repo', 2)],
      observations: realObservations,
    });

    expect(iteratorCalls).toBe(0);
    expect(report.groups[0]!.costDistribution).toMatchObject({
      reviews: 2,
      totalActualMicros: 60,
      frequencies: [
        { actualMicros: 10, reviews: 1 },
        { actualMicros: 50, reviews: 1 },
      ],
    });

    // Rejects Proxy input and accessor properties.
    const proxied = new Proxy(
      {
        corpus,
        assignments: [{ caseId: 'a', discipline: 'api' }],
        runs: [],
        mappings: [],
        observations: [],
      },
      {},
    );
    expect(() => disciplineCostDistribution(proxied)).toThrow(
      'Invalid discipline cost distribution input',
    );
  });
});
