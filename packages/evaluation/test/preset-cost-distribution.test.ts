import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { baselineCostEvidenceReport } from '../src/baseline-cost-evidence.js';
import { presetCostDistributionReport } from '../src/preset-cost-distribution.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const baseConfig: Config = {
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

const caseResult = (caseId: string): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(caseId),
  headDigest: hash('head'),
  resultDigest: hash('result'),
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
  config: Config = baseConfig,
  corpusName = 'corpus',
  failed = false,
): EvaluationReceipt {
  const outcome = {
    status: failed ? ('failed' as const) : ('completed' as const),
    metrics: failed ? null : aggregateEvaluationScores(results),
  };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash(corpusName),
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

const evaluation = (r: EvaluationReceipt, c: Config = baseConfig) => ({
  receipt: r,
  configuration: c,
});
const mapping = (
  runId: string,
  caseId: string,
  repository: string,
  pullRequestNumber: number,
  preset = baseConfig.preset,
) => ({
  evaluationRunId: runId,
  caseId,
  repository,
  pullRequestNumber,
  preset,
});
const observation = (
  runId: string,
  caseId: string,
  reviewRunId: string,
  actualMicros: number,
  completedAt = '2026-01-02T03:04:05Z',
) => ({
  evaluationRunId: runId,
  caseId,
  reviewRunId,
  completedAt,
  actualMicros,
});

describe('presetCostDistributionReport', () => {
  it('splits skewed reruns into single-run and multiple-run partitions and reconciles to totals', () => {
    const r1 = receipt(1, [caseResult('c1'), caseResult('c2'), caseResult('c3'), caseResult('c4')]);
    const r2 = receipt(2, [caseResult('c5'), caseResult('c6')]);

    const input = {
      evaluations: [evaluation(r1), evaluation(r2)],
      mappings: [
        // Two single-run PRs
        mapping(r1.runId, 'c1', 'org/repo', 1),
        mapping(r1.runId, 'c2', 'org/repo', 2),
        // One heavily rerun PR (4 runs, skewing average upward) with mixed repository casing
        mapping(r1.runId, 'c3', 'Org/Repo', 3),
        mapping(r1.runId, 'c4', 'org/REPO', 3),
        mapping(r2.runId, 'c5', 'org/repo', 3),
        mapping(r2.runId, 'c6', 'org/repo', 3),
      ],
      observations: [
        observation(r1.runId, 'c1', 'rev-1', 100),
        observation(r1.runId, 'c2', 'rev-2', 200),
        observation(r1.runId, 'c3', 'rev-3', 300),
        observation(r1.runId, 'c4', 'rev-4', 400),
        observation(r2.runId, 'c5', 'rev-5', 500),
        observation(r2.runId, 'c6', 'rev-6', 800),
      ],
    };

    const baseline = baselineCostEvidenceReport(input);
    const report = presetCostDistributionReport(input);

    expect(report.version).toBe(1);
    expect(report.groups).toHaveLength(1);
    const group = report.groups[0]!;
    expect(group.costPerPr).toEqual(baseline.groups[0]!.costPerPr);
    expect(group.costCoverage).toEqual(baseline.groups[0]!.costCoverage);
    expect(group.costDistributionStatus).toBe('measured');
    expect(group.costDistribution).toEqual({
      singleRun: {
        pullRequests: 2,
        runs: 2,
        actualMicros: 300,
        averageActualMicrosPerPr: 150,
      },
      multipleRun: {
        pullRequests: 1,
        runs: 4,
        actualMicros: 2000,
        averageActualMicrosPerPr: 2000,
      },
      reconciliation: {
        pullRequests: 3,
        runs: 6,
        actualMicros: 2300,
      },
    });
  });

  it('keeps identical PR numbers separate across repositories', () => {
    const r = receipt(1, [caseResult('a'), caseResult('b')]);
    const report = presetCostDistributionReport({
      evaluations: [evaluation(r)],
      mappings: [mapping(r.runId, 'a', 'org/alpha', 42), mapping(r.runId, 'b', 'org/beta', 42)],
      observations: [
        observation(r.runId, 'a', 'rev-a', 120),
        observation(r.runId, 'b', 'rev-b', 180),
      ],
    });

    expect(report.groups[0]?.costDistribution).toEqual({
      singleRun: {
        pullRequests: 2,
        runs: 2,
        actualMicros: 300,
        averageActualMicrosPerPr: 150,
      },
      multipleRun: {
        pullRequests: 0,
        runs: 0,
        actualMicros: 0,
        averageActualMicrosPerPr: 0,
      },
      reconciliation: {
        pullRequests: 2,
        runs: 2,
        actualMicros: 300,
      },
    });
  });

  it('preserves measured zero cost in both single-run and multiple-run partitions', () => {
    const r = receipt(1, [caseResult('a'), caseResult('b'), caseResult('c')]);
    const report = presetCostDistributionReport({
      evaluations: [evaluation(r)],
      mappings: [
        mapping(r.runId, 'a', 'org/repo', 1),
        mapping(r.runId, 'b', 'org/repo', 2),
        mapping(r.runId, 'c', 'org/repo', 2),
      ],
      observations: [
        observation(r.runId, 'a', 'rev-a', 0),
        observation(r.runId, 'b', 'rev-b', 0),
        observation(r.runId, 'c', 'rev-c', 0),
      ],
    });

    expect(report.groups[0]?.costDistributionStatus).toBe('measured');
    expect(report.groups[0]?.costDistribution).toEqual({
      singleRun: {
        pullRequests: 1,
        runs: 1,
        actualMicros: 0,
        averageActualMicrosPerPr: 0,
      },
      multipleRun: {
        pullRequests: 1,
        runs: 2,
        actualMicros: 0,
        averageActualMicrosPerPr: 0,
      },
      reconciliation: {
        pullRequests: 2,
        runs: 3,
        actualMicros: 0,
      },
    });
  });

  it('separates mixed presets, versions, models, and corpora into exact groups', () => {
    const deep: Config = { ...baseConfig, preset: 'deep', presetVersion: '2' };
    const rStandard = receipt(1, [caseResult('a')], baseConfig, 'corpus-1');
    const rDeep = receipt(2, [caseResult('a'), caseResult('b')], deep, 'corpus-1');
    const rOtherCorpus = receipt(3, [caseResult('a')], baseConfig, 'corpus-2');

    const report = presetCostDistributionReport({
      evaluations: [
        evaluation(rStandard, baseConfig),
        evaluation(rDeep, deep),
        evaluation(rOtherCorpus, baseConfig),
      ],
      mappings: [
        mapping(rStandard.runId, 'a', 'org/repo', 10, 'standard'),
        mapping(rDeep.runId, 'a', 'org/repo', 10, 'deep'),
        mapping(rDeep.runId, 'b', 'org/repo', 10, 'deep'),
        mapping(rOtherCorpus.runId, 'a', 'org/repo', 10, 'standard'),
      ],
      observations: [
        observation(rStandard.runId, 'a', 'rev-std', 100),
        observation(rDeep.runId, 'a', 'rev-deep-1', 250),
        observation(rDeep.runId, 'b', 'rev-deep-2', 350),
        observation(rOtherCorpus.runId, 'a', 'rev-c2', 500),
      ],
    });

    expect(report.groups).toHaveLength(3);
    const stdGroup = report.groups.find(
      (g) => g.configuration.preset === 'standard' && g.corpusDigest === hash('corpus-1'),
    );
    const deepGroup = report.groups.find((g) => g.configuration.preset === 'deep');
    const c2Group = report.groups.find(
      (g) => g.configuration.preset === 'standard' && g.corpusDigest === hash('corpus-2'),
    );

    expect(stdGroup?.costDistribution).toEqual({
      singleRun: { pullRequests: 1, runs: 1, actualMicros: 100, averageActualMicrosPerPr: 100 },
      multipleRun: { pullRequests: 0, runs: 0, actualMicros: 0, averageActualMicrosPerPr: 0 },
      reconciliation: { pullRequests: 1, runs: 1, actualMicros: 100 },
    });
    expect(deepGroup?.costDistribution).toEqual({
      singleRun: { pullRequests: 0, runs: 0, actualMicros: 0, averageActualMicrosPerPr: 0 },
      multipleRun: { pullRequests: 1, runs: 2, actualMicros: 600, averageActualMicrosPerPr: 600 },
      reconciliation: { pullRequests: 1, runs: 2, actualMicros: 600 },
    });
    expect(c2Group?.costDistribution).toEqual({
      singleRun: { pullRequests: 1, runs: 1, actualMicros: 500, averageActualMicrosPerPr: 500 },
      multipleRun: { pullRequests: 0, runs: 0, actualMicros: 0, averageActualMicrosPerPr: 0 },
      reconciliation: { pullRequests: 1, runs: 1, actualMicros: 500 },
    });
  });

  it('leaves breakdown unavailable when cost coverage is incomplete', () => {
    const r = receipt(1, [caseResult('a'), caseResult('b')]);
    const report = presetCostDistributionReport({
      evaluations: [evaluation(r)],
      mappings: [mapping(r.runId, 'a', 'org/repo', 7)],
      observations: [observation(r.runId, 'a', 'rev-a', 100)],
    });

    expect(report.groups[0]).toMatchObject({
      costCoverage: { completedCases: 2, mappedCases: 1, observedCases: 1, complete: false },
      costPerPr: null,
      costPerPrStatus: 'not_measured',
      costDistribution: null,
      costDistributionStatus: 'unavailable',
    });
  });

  it('rejects duplicate observations and preserves replay deduplication', () => {
    const r = receipt(1, [caseResult('a')]);
    const replay: EvaluationReceipt = { ...r, replayed: true };
    const map = mapping(r.runId, 'a', 'org/repo', 1);
    const obs = observation(r.runId, 'a', 'rev-a', 50);

    // Exact replay receipt is deduplicated
    const withReplay = presetCostDistributionReport({
      evaluations: [evaluation(r), evaluation(replay)],
      mappings: [map],
      observations: [obs],
    });
    expect(withReplay.groups[0]?.costDistribution?.reconciliation).toEqual({
      pullRequests: 1,
      runs: 1,
      actualMicros: 50,
    });

    // Duplicate observation for the same case or reviewRunId throws
    expect(() =>
      presetCostDistributionReport({
        evaluations: [evaluation(r)],
        mappings: [map],
        observations: [obs, { ...obs, reviewRunId: 'rev-b' }],
      }),
    ).toThrow('Invalid or duplicate cost observation identity');
    expect(() =>
      presetCostDistributionReport({
        evaluations: [evaluation(r)],
        mappings: [map],
        observations: [obs, obs],
      }),
    ).toThrow('Invalid or duplicate cost observation identity');
  });

  it('produces identical output regardless of shuffled input order', () => {
    const deep: Config = { ...baseConfig, preset: 'deep', presetVersion: '2' };
    const r1 = receipt(1, [caseResult('c1'), caseResult('c2')]);
    const r2 = receipt(2, [caseResult('c3'), caseResult('c4')]);
    const r3 = receipt(3, [caseResult('d1')], deep);

    const evaluations = [evaluation(r1), evaluation(r2), evaluation(r3, deep)];
    const mappings = [
      mapping(r1.runId, 'c1', 'org/repo', 1),
      mapping(r1.runId, 'c2', 'org/repo', 2),
      mapping(r2.runId, 'c3', 'org/repo', 2),
      mapping(r2.runId, 'c4', 'org/repo', 3),
      mapping(r3.runId, 'd1', 'org/repo', 1, 'deep'),
    ];
    const observations = [
      observation(r1.runId, 'c1', 'rev-1', 10),
      observation(r1.runId, 'c2', 'rev-2', 20),
      observation(r2.runId, 'c3', 'rev-3', 30),
      observation(r2.runId, 'c4', 'rev-4', 40),
      observation(r3.runId, 'd1', 'rev-5', 50),
    ];

    const forward = presetCostDistributionReport({ evaluations, mappings, observations });
    const reversed = presetCostDistributionReport({
      evaluations: [...evaluations].reverse(),
      mappings: [...mappings].reverse(),
      observations: [...observations].reverse(),
    });

    expect(reversed).toEqual(forward);
  });

  it('rejects unsafe integer actual cost totals', () => {
    const halfPlusOne = Math.floor(Number.MAX_SAFE_INTEGER / 2) + 1;
    const r = receipt(1, [caseResult('a'), caseResult('b')]);

    // Unsafe sum across two runs of the same PR
    expect(() =>
      presetCostDistributionReport({
        evaluations: [evaluation(r)],
        mappings: [mapping(r.runId, 'a', 'org/repo', 1), mapping(r.runId, 'b', 'org/repo', 1)],
        observations: [
          observation(r.runId, 'a', 'rev-a', halfPlusOne),
          observation(r.runId, 'b', 'rev-b', halfPlusOne),
        ],
      }),
    ).toThrow(/safe integer|unsafe/i);

    // Unsafe sum across two distinct single-run PRs
    expect(() =>
      presetCostDistributionReport({
        evaluations: [evaluation(r)],
        mappings: [mapping(r.runId, 'a', 'org/repo', 1), mapping(r.runId, 'b', 'org/repo', 2)],
        observations: [
          observation(r.runId, 'a', 'rev-a', halfPlusOne),
          observation(r.runId, 'b', 'rev-b', halfPlusOne),
        ],
      }),
    ).toThrow(/safe integer|unsafe/i);
  });

  it('rejects accessors and sparse rows without invoking hooks', () => {
    const r = receipt(1, [caseResult('a')]);
    let hookCalled = false;
    const hooked = {
      ...observation(r.runId, 'a', 'rev-a', 10),
      toJSON() {
        hookCalled = true;
        return observation(r.runId, 'a', 'rev-a', 999);
      },
    };
    expect(() =>
      presetCostDistributionReport({
        evaluations: [evaluation(r)],
        mappings: [mapping(r.runId, 'a', 'org/repo', 1)],
        observations: [hooked],
      }),
    ).toThrow();
    expect(hookCalled).toBe(false);

    const sparse: unknown[] = [];
    sparse.length = 1;
    expect(() =>
      presetCostDistributionReport({
        evaluations: [evaluation(r)],
        mappings: sparse as never,
        observations: [],
      }),
    ).toThrow();
  });
});
