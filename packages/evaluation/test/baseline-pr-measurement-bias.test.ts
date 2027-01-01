import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { baselineCostEvidenceReport } from '../src/baseline-cost-evidence.js';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { baselinePrMeasurementBias } from '../src/baseline-pr-measurement-bias.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const configuration: Config = {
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
  overrides: Partial<EvaluationCaseResult> = {},
): EvaluationCaseResult {
  const truePositives = overrides.truePositives ?? 1;
  const falsePositives = overrides.falsePositives ?? 0;
  const falseNegatives = overrides.falseNegatives ?? 0;
  const blockingTruePositives = overrides.blockingTruePositives ?? 1;
  const blockingFalsePositives = overrides.blockingFalsePositives ?? 0;
  const clean = overrides.clean ?? false;
  const falseBlock = overrides.falseBlock ?? false;
  const inlineComments = overrides.inlineComments ?? 1;
  return {
    caseId,
    caseDigest: hash(caseId),
    headDigest: hash('head'),
    resultDigest: hash(`result-${caseId}`),
    status: 'completed',
    truePositives,
    falsePositives,
    falseNegatives,
    blockingTruePositives,
    blockingFalsePositives,
    expectedFindings: truePositives + falseNegatives,
    actualFindings: truePositives + falsePositives,
    clean,
    falseBlock,
    inlineComments,
    elapsedMs: 10,
    inputTokens: 2,
    outputTokens: 1,
    ...overrides,
  };
}

function receipt(
  id: number,
  results: EvaluationCaseResult[],
  presetConfig = configuration,
  status: 'completed' | 'failed' = 'completed',
  replayed = false,
): EvaluationReceipt {
  const outcome =
    status === 'completed'
      ? { status: 'completed' as const, metrics: aggregateEvaluationScores(results) }
      : { status: 'failed' as const, metrics: null };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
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
      results: [...results].sort((a, b) =>
        a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
      ),
    }),
    replayed,
  };
}

const evaluation = (r: EvaluationReceipt, c = configuration) => ({ receipt: r, configuration: c });
const mapping = (
  runId: string,
  caseId: string,
  repository = 'example/repo',
  pullRequestNumber = 1,
  preset = configuration.preset,
) => ({
  evaluationRunId: runId,
  caseId,
  repository,
  pullRequestNumber,
  preset,
});
const observation = (runId: string, caseId: string, reviewRunId: string, actualMicros: number) => ({
  evaluationRunId: runId,
  caseId,
  reviewRunId,
  completedAt: '2026-01-02T03:04:05Z',
  actualMicros,
});

function assertReconcilesToBaseline(
  input: Parameters<typeof baselinePrMeasurementBias>[0],
  biasReport: ReturnType<typeof baselinePrMeasurementBias>,
) {
  const baseline = baselineCostEvidenceReport(input);
  expect(biasReport.version).toBe(baseline.version);
  expect(biasReport.groups).toHaveLength(baseline.groups.length);
  for (let i = 0; i < baseline.groups.length; i++) {
    const base = baseline.groups[i]!;
    const bias = biasReport.groups[i]!;
    expect(bias.corpusDigest).toBe(base.corpusDigest);
    expect(bias.configuration).toEqual(base.configuration);
    expect(bias.configurationDigests).toEqual(base.configurationDigests);
    expect(bias.completedRuns).toBe(base.completedRuns);
    expect(bias.completedCases).toBe(base.completedCases);
    expect(bias.incompleteRuns).toEqual(base.incompleteRuns);
    expect(bias.costCoverage).toEqual(base.costCoverage);
    expect(bias.costPerPr).toEqual(base.costPerPr);
    expect(bias.costPerPrStatus).toBe(base.costPerPrStatus);
    expect(bias.metrics).toEqual(base.metrics);

    const { fullyMeasured, partiallyMeasured, unmeasured, unmapped } = bias.partitions;
    const all = [fullyMeasured, partiallyMeasured, unmeasured, unmapped];
    const sum = (key: keyof typeof unmapped) =>
      all.reduce((total, partition) => total + (partition[key] as number), 0);

    const totalCases = sum('completedCases');
    expect(totalCases).toBe(base.completedCases);
    expect(totalCases).toBe(base.costCoverage.completedCases);
    expect(sum('observedCases')).toBe(base.costCoverage.observedCases);
    expect(
      fullyMeasured.completedCases + partiallyMeasured.completedCases + unmeasured.completedCases,
    ).toBe(base.costCoverage.mappedCases);
    expect(unmapped.completedCases).toBe(
      base.costCoverage.completedCases - base.costCoverage.mappedCases,
    );
    expect(unmapped.observedCases).toBe(0);

    if (base.metrics === null) {
      expect(totalCases).toBe(0);
    } else {
      const tp = sum('truePositives');
      const fp = sum('falsePositives');
      const fn = sum('falseNegatives');
      const btp = sum('blockingTruePositives');
      const bfp = sum('blockingFalsePositives');
      const cleanCases = sum('cleanCases');
      const falseBlocks = sum('falseBlocks');
      const inlineComments = sum('inlineComments');
      expect(tp).toBe(base.metrics.truePositives);
      expect(fp).toBe(base.metrics.falsePositives);
      expect(fn).toBe(base.metrics.falseNegatives);
      expect(btp).toBe(base.metrics.blockingTruePositives);
      expect(bfp).toBe(base.metrics.blockingFalsePositives);
      expect(cleanCases).toBe(base.metrics.cleanCases);
      expect(falseBlocks).toBe(base.metrics.falseBlocks);
      expect(inlineComments / totalCases).toBe(base.metrics.inlineCommentsPerPr);
    }
  }
}

describe('baseline PR measurement bias', () => {
  it('partitions mapped PRs into fully measured, partially measured, and unmeasured sets with unmapped cases explicit', () => {
    const r1 = receipt(1, [
      // PR 1: two reviews across two cases, both observed -> fullyMeasured
      caseResult('full-a', { truePositives: 2, falsePositives: 0, blockingTruePositives: 1 }),
      caseResult('full-b', { truePositives: 1, falsePositives: 1, blockingTruePositives: 1 }),
      // PR 2: two reviews, one observed and one missing -> partiallyMeasured
      caseResult('partial-a', {
        truePositives: 1,
        falsePositives: 1,
        falseNegatives: 1,
        blockingTruePositives: 0,
        blockingFalsePositives: 1,
      }),
      caseResult('partial-b', {
        truePositives: 0,
        falsePositives: 2,
        blockingTruePositives: 0,
        blockingFalsePositives: 2,
        clean: true,
        falseBlock: false,
      }),
    ]);
    const r2 = receipt(2, [
      // PR 1 again in a second run (also observed) -> still fullyMeasured
      caseResult('full-c', {
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        blockingTruePositives: 0,
        blockingFalsePositives: 0,
        clean: true,
        falseBlock: false,
        inlineComments: 0,
      }),
      // PR 3: unmeasured (mapped, zero observations)
      caseResult('unmeas-a', {
        truePositives: 0,
        falsePositives: 3,
        clean: true,
        falseBlock: true,
        blockingTruePositives: 0,
        blockingFalsePositives: 1,
        inlineComments: 3,
      }),
      // Unmapped completed case
      caseResult('unmapped-a', {
        truePositives: 1,
        falsePositives: 0,
        falseNegatives: 2,
        inlineComments: 1,
      }),
    ]);
    const input = {
      evaluations: [evaluation(r1), evaluation(r2)],
      mappings: [
        mapping(r1.runId, 'full-a', 'org/repo', 1),
        mapping(r1.runId, 'full-b', 'org/repo', 1),
        mapping(r2.runId, 'full-c', 'org/repo', 1),
        mapping(r1.runId, 'partial-a', 'org/repo', 2),
        mapping(r1.runId, 'partial-b', 'org/repo', 2),
        mapping(r2.runId, 'unmeas-a', 'org/repo', 3),
      ],
      observations: [
        observation(r1.runId, 'full-a', 'rev-1', 100),
        observation(r1.runId, 'full-b', 'rev-2', 150),
        observation(r2.runId, 'full-c', 'rev-3', 50),
        observation(r1.runId, 'partial-a', 'rev-4', 80),
      ],
    };

    const report = baselinePrMeasurementBias(input);
    assertReconcilesToBaseline(input, report);

    const group = report.groups[0]!;
    expect(group.costPerPr).toBeNull();
    expect(group.costPerPrStatus).toBe('not_measured');
    expect(group.costCoverage).toEqual({
      completedCases: 7,
      mappedCases: 6,
      observedCases: 4,
      complete: false,
    });

    expect(group.partitions.fullyMeasured).toEqual({
      pullRequests: 1,
      completedCases: 3,
      observedCases: 3,
      truePositives: 3,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 3 / 4,
      recall: 1,
      blockingTruePositives: 2,
      blockingFalsePositives: 0,
      blockingPrecision: 1,
      cleanCases: 1,
      falseBlocks: 0,
      falseBlockRate: 0,
      inlineComments: 2,
    });
    expect(group.partitions.partiallyMeasured).toEqual({
      pullRequests: 1,
      completedCases: 2,
      observedCases: 1,
      truePositives: 1,
      falsePositives: 3,
      falseNegatives: 1,
      precision: 1 / 4,
      recall: 1 / 2,
      blockingTruePositives: 0,
      blockingFalsePositives: 3,
      blockingPrecision: 0,
      cleanCases: 1,
      falseBlocks: 0,
      falseBlockRate: 0,
      inlineComments: 2,
    });
    expect(group.partitions.unmeasured).toEqual({
      pullRequests: 1,
      completedCases: 1,
      observedCases: 0,
      truePositives: 0,
      falsePositives: 3,
      falseNegatives: 0,
      precision: 0,
      recall: null,
      blockingTruePositives: 0,
      blockingFalsePositives: 1,
      blockingPrecision: 0,
      cleanCases: 1,
      falseBlocks: 1,
      falseBlockRate: 1,
      inlineComments: 3,
    });
    expect(group.partitions.unmapped).toEqual({
      completedCases: 1,
      observedCases: 0,
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 2,
      precision: 1,
      recall: 1 / 3,
      blockingTruePositives: 1,
      blockingFalsePositives: 0,
      blockingPrecision: 1,
      cleanCases: 0,
      falseBlocks: 0,
      falseBlockRate: null,
      inlineComments: 1,
    });
  });

  it('deduplicates repeated identical receipts without double counting cases or metrics', () => {
    const r1 = receipt(1, [caseResult('a'), caseResult('b')]);
    const r1Replay = receipt(
      1,
      [caseResult('a'), caseResult('b')],
      configuration,
      'completed',
      true,
    );
    const input = {
      evaluations: [evaluation(r1), evaluation(r1Replay)],
      mappings: [mapping(r1.runId, 'a', 'org/repo', 10), mapping(r1.runId, 'b', 'org/repo', 10)],
      observations: [
        observation(r1.runId, 'a', 'rev-a', 10),
        observation(r1.runId, 'b', 'rev-b', 20),
      ],
    };

    const report = baselinePrMeasurementBias(input);
    assertReconcilesToBaseline(input, report);

    const group = report.groups[0]!;
    expect(group.completedRuns).toBe(1);
    expect(group.completedCases).toBe(2);
    expect(group.costPerPrStatus).toBe('measured');
    expect(group.costPerPr).toMatchObject({
      pullRequests: 1,
      runs: 2,
      totalActualMicros: 30,
      averageActualMicros: 30,
    });
    expect(group.partitions.fullyMeasured).toMatchObject({
      pullRequests: 1,
      completedCases: 2,
      observedCases: 2,
      truePositives: 2,
    });
    expect(group.partitions.partiallyMeasured.pullRequests).toBe(0);
    expect(group.partitions.unmeasured.pullRequests).toBe(0);
    expect(group.partitions.unmapped.completedCases).toBe(0);
  });

  it('avoids repository and PR number collisions when partitioning', () => {
    const r = receipt(1, [caseResult('c1'), caseResult('c2'), caseResult('c3'), caseResult('c4')]);
    const input = {
      evaluations: [evaluation(r)],
      mappings: [
        // These pairs would collide under naive `${repo}#${pr}` or `${repo}:${pr}` keys.
        mapping(r.runId, 'c1', 'org/a#1', 2),
        mapping(r.runId, 'c2', 'org/a', 12),
        mapping(r.runId, 'c3', 'org/a:1', 2),
        mapping(r.runId, 'c4', 'org/a', 123),
      ],
      observations: [
        observation(r.runId, 'c1', 'rev-1', 10),
        observation(r.runId, 'c3', 'rev-3', 30),
      ],
    };

    const report = baselinePrMeasurementBias(input);
    assertReconcilesToBaseline(input, report);

    const group = report.groups[0]!;
    expect(group.partitions.fullyMeasured).toMatchObject({
      pullRequests: 2,
      completedCases: 2,
      observedCases: 2,
    });
    expect(group.partitions.partiallyMeasured).toMatchObject({
      pullRequests: 0,
      completedCases: 0,
      observedCases: 0,
    });
    expect(group.partitions.unmeasured).toMatchObject({
      pullRequests: 2,
      completedCases: 2,
      observedCases: 0,
    });
  });

  it('preserves undefined (null) precision, recall, blockingPrecision, and falseBlockRate when denominators are zero', () => {
    const r = receipt(1, [
      caseResult('zero-denom', {
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        blockingTruePositives: 0,
        blockingFalsePositives: 0,
        clean: true,
        falseBlock: false,
        inlineComments: 0,
      }),
    ]);
    const input = {
      evaluations: [evaluation(r)],
      mappings: [mapping(r.runId, 'zero-denom', 'org/repo', 5)],
      observations: [observation(r.runId, 'zero-denom', 'rev-z', 0)],
    };

    const report = baselinePrMeasurementBias(input);
    assertReconcilesToBaseline(input, report);

    const group = report.groups[0]!;
    expect(group.costPerPrStatus).toBe('measured');
    expect(group.costPerPr).toMatchObject({
      totalActualMicros: 0,
      averageActualMicros: 0,
    });
    expect(group.partitions.fullyMeasured).toEqual({
      pullRequests: 1,
      completedCases: 1,
      observedCases: 1,
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      precision: null,
      recall: null,
      blockingTruePositives: 0,
      blockingFalsePositives: 0,
      blockingPrecision: null,
      cleanCases: 1,
      falseBlocks: 0,
      falseBlockRate: 0,
      inlineComments: 0,
    });
    expect(group.partitions.partiallyMeasured.precision).toBeNull();
    expect(group.partitions.unmeasured.precision).toBeNull();
    expect(group.partitions.unmapped.precision).toBeNull();
  });

  it('tracks a failed run in incompleteRuns and refuses mappings or observations bound to it', () => {
    const completed = receipt(1, [caseResult('ok')]);
    const failed = receipt(2, [caseResult('bad')], configuration, 'failed');
    const input = {
      evaluations: [evaluation(completed), evaluation(failed)],
      mappings: [mapping(completed.runId, 'ok', 'org/repo', 7)],
      observations: [observation(completed.runId, 'ok', 'rev-ok', 25)],
    };

    const report = baselinePrMeasurementBias(input);
    assertReconcilesToBaseline(input, report);

    const group = report.groups[0]!;
    expect(group.completedRuns).toBe(1);
    expect(group.incompleteRuns).toEqual([{ runId: failed.runId, status: 'failed' }]);
    expect(group.costPerPrStatus).toBe('measured');
    expect(group.partitions.fullyMeasured.completedCases).toBe(1);

    expect(() =>
      baselinePrMeasurementBias({
        evaluations: [evaluation(failed)],
        mappings: [mapping(failed.runId, 'bad', 'org/repo', 7)],
        observations: [],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
  });

  it('rejects duplicate review-run IDs after trimming, preset mismatches, and conflicting receipts', () => {
    const deep = { ...configuration, preset: 'deep', presetVersion: '2' };
    const r1 = receipt(1, [caseResult('a')]);
    const r2 = receipt(2, [caseResult('b')], deep);
    const r1Conflict = receipt(1, [caseResult('a', { truePositives: 2 })]);

    expect(() =>
      baselinePrMeasurementBias({
        evaluations: [evaluation(r1), evaluation(r2, deep)],
        mappings: [
          mapping(r1.runId, 'a', 'org/repo', 1, 'standard'),
          mapping(r2.runId, 'b', 'org/repo', 1, 'deep'),
        ],
        observations: [
          observation(r1.runId, 'a', 'rev-1', 10),
          observation(r2.runId, 'b', ' rev-1 ', 20),
        ],
      }),
    ).toThrow('Invalid or duplicate cost observation identity');

    expect(() =>
      baselinePrMeasurementBias({
        evaluations: [evaluation(r1)],
        mappings: [mapping(r1.runId, 'a', 'org/repo', 1, 'deep')],
        observations: [],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');

    expect(() =>
      baselinePrMeasurementBias({
        evaluations: [evaluation(r1), evaluation(r1Conflict)],
        mappings: [],
        observations: [],
      }),
    ).toThrow('Conflicting receipts');
  });

  it('keeps groups isolated by pinned configuration and reconciles each group independently', () => {
    const deep = { ...configuration, preset: 'deep', presetVersion: '2' };
    const rStd = receipt(1, [caseResult('s1'), caseResult('s2')]);
    const rDeep = receipt(2, [caseResult('d1')], deep);
    const input = {
      evaluations: [evaluation(rStd), evaluation(rDeep, deep)],
      mappings: [
        mapping(rStd.runId, 's1', 'org/repo', 1, 'standard'),
        mapping(rStd.runId, 's2', 'org/repo', 2, 'standard'),
        mapping(rDeep.runId, 'd1', 'org/repo', 1, 'deep'),
      ],
      observations: [
        observation(rStd.runId, 's1', 'rev-s1', 10),
        observation(rDeep.runId, 'd1', 'rev-d1', 40),
      ],
    };

    const report = baselinePrMeasurementBias(input);
    assertReconcilesToBaseline(input, report);

    const std = report.groups.find((g) => g.configuration.preset === 'standard')!;
    const deepGroup = report.groups.find((g) => g.configuration.preset === 'deep')!;
    expect(std.costPerPrStatus).toBe('not_measured');
    expect(std.partitions.fullyMeasured.pullRequests).toBe(1);
    expect(std.partitions.unmeasured.pullRequests).toBe(1);
    expect(deepGroup.costPerPrStatus).toBe('measured');
    expect(deepGroup.partitions.fullyMeasured.pullRequests).toBe(1);
    expect(deepGroup.partitions.unmeasured.pullRequests).toBe(0);
  });

  it('handles groups containing only failed runs with zero counts and null precision', () => {
    const failed = receipt(1, [caseResult('bad')], configuration, 'failed');
    const input = {
      evaluations: [evaluation(failed)],
      mappings: [],
      observations: [],
    };

    const report = baselinePrMeasurementBias(input);
    assertReconcilesToBaseline(input, report);

    const group = report.groups[0]!;
    expect(group.completedCases).toBe(0);
    expect(group.metrics).toBeNull();
    expect(group.costPerPr).toBeNull();
    expect(group.costPerPrStatus).toBe('not_measured');
    expect(group.partitions.fullyMeasured.precision).toBeNull();
    expect(group.partitions.partiallyMeasured.precision).toBeNull();
    expect(group.partitions.unmeasured.precision).toBeNull();
    expect(group.partitions.unmapped.precision).toBeNull();
  });

  it('rejects malformed input containers and sparse arrays', () => {
    expect(() =>
      baselinePrMeasurementBias(null as unknown as Parameters<typeof baselinePrMeasurementBias>[0]),
    ).toThrow('Invalid baseline PR measurement bias input');
    const sparse: unknown[] = [];
    sparse.length = 1;
    expect(() =>
      baselinePrMeasurementBias({
        evaluations: sparse as Parameters<typeof baselinePrMeasurementBias>[0]['evaluations'],
        mappings: [],
        observations: [],
      }),
    ).toThrow('Invalid baseline PR measurement bias rows');
  });
});
