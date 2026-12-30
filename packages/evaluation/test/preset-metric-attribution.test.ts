import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { combinedPresetMetricsReport } from '../src/combined-preset-metrics.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;

const hash = (value: string) => evaluationDocumentDigest(value);
const corpusDigest = hash('synthetic-preset-metric-attribution-corpus-v1');

const standardV1: Config = {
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
const standardV2: Config = { ...standardV1, presetVersion: '2' };
const strictV1: Config = { ...standardV1, preset: 'strict', presetVersion: '1' };

const caseResult = (
  caseId: string,
  head: string,
  counts: {
    truePositives: number;
    falsePositives: number;
    falseNegatives: number;
    blockingTruePositives: number;
    blockingFalsePositives: number;
    falseBlock?: boolean;
    inlineComments: number;
    elapsedMs: number;
    inputTokens: number;
    outputTokens: number;
  },
): EvaluationCaseResult => {
  const expectedFindings = counts.truePositives + counts.falseNegatives;
  const actualFindings = counts.truePositives + counts.falsePositives;
  const clean = expectedFindings === 0;
  return {
    caseId,
    caseDigest: hash(`case:${caseId}`),
    headDigest: hash(head),
    resultDigest: hash(`result:${caseId}:${head}`),
    status: 'completed',
    truePositives: counts.truePositives,
    falsePositives: counts.falsePositives,
    falseNegatives: counts.falseNegatives,
    blockingTruePositives: counts.blockingTruePositives,
    blockingFalsePositives: counts.blockingFalsePositives,
    expectedFindings,
    actualFindings,
    clean,
    falseBlock: counts.falseBlock ?? false,
    inlineComments: counts.inlineComments,
    elapsedMs: counts.elapsedMs,
    inputTokens: counts.inputTokens,
    outputTokens: counts.outputTokens,
  };
};

function receipt(id: number, results: EvaluationCaseResult[], c: Config): EvaluationReceipt {
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  const ordered = [...results].sort((a, b) =>
    a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
  );
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest,
    configurationDigest: evaluationDocumentDigest(c),
    configuration: c,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results: ordered,
    evidenceDigest: evaluationDocumentDigest({ outcome, results: ordered }),
    replayed: false,
  };
}

function incompleteReceipt(
  id: number,
  results: EvaluationCaseResult[],
  c: Config,
  status: 'failed' | 'cancelled' | 'timed_out' | 'incomplete',
): EvaluationReceipt {
  const ordered = [...results].sort((a, b) =>
    a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
  );
  const outcome = { status, metrics: null };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest,
    configurationDigest: evaluationDocumentDigest(c),
    configuration: c,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results: ordered,
    evidenceDigest: evaluationDocumentDigest({ outcome, results: ordered }),
    replayed: false,
  };
}

const entry = (r: EvaluationReceipt, c = r.configuration as Config): GroupedReceiptInput => ({
  receipt: r,
  configuration: c,
});

const mapping = (
  r: EvaluationReceipt,
  caseId: string,
  repository: string,
  pullRequestNumber: number,
  preset: string,
) => ({
  evaluationRunId: r.runId,
  caseId,
  repository,
  pullRequestNumber,
  preset,
});

const observation = (r: EvaluationReceipt, caseId: string, actualMicros: number) => ({
  evaluationRunId: r.runId,
  caseId,
  reviewRunId: `review-${r.runId}-${caseId}`,
  completedAt: '2026-01-02T03:04:05Z',
  actualMicros,
});

const admission = (
  r: EvaluationReceipt,
  item: EvaluationCaseResult,
  admittedAtMs: number,
  failedAtMs: number | null = null,
) => ({
  runId: r.runId,
  caseId: item.caseId,
  corpusDigest: r.corpusDigest,
  configurationDigest: r.configurationDigest,
  headDigest: item.headDigest,
  admittedAtMs,
  failedAtMs,
});

const publication = (a: ReturnType<typeof admission>, publishedAtMs: number) => ({
  runId: a.runId,
  caseId: a.caseId,
  corpusDigest: a.corpusDigest,
  configurationDigest: a.configurationDigest,
  headDigest: a.headDigest,
  receiptId: `publication-${a.runId}-${a.caseId}`,
  publishedAtMs,
  verified: true as const,
});

function buildFixture() {
  // Incomplete run appears before the first completion in standard v1.
  const failedBeforeFirst = incompleteReceipt(
    1,
    [
      caseResult('case-incomplete', 'head:alpha-pr42-failed', {
        truePositives: 1,
        falsePositives: 0,
        falseNegatives: 0,
        blockingTruePositives: 1,
        blockingFalsePositives: 0,
        inlineComments: 1,
        elapsedMs: 90,
        inputTokens: 9,
        outputTokens: 4,
      }),
    ],
    standardV1,
    'failed',
  );

  // Cohort 1: reviewer v1 / standard v1 / model v1
  const s1AlphaR1 = caseResult('case-alpha-r1', 'head:alpha-pr42-r1', {
    truePositives: 2,
    falsePositives: 1,
    falseNegatives: 1,
    blockingTruePositives: 1,
    blockingFalsePositives: 1,
    inlineComments: 3,
    elapsedMs: 100,
    inputTokens: 10,
    outputTokens: 5,
  });
  const s1AlphaR2 = caseResult('case-alpha-r2', 'head:alpha-pr42-r2', {
    truePositives: 1,
    falsePositives: 0,
    falseNegatives: 0,
    blockingTruePositives: 1,
    blockingFalsePositives: 0,
    inlineComments: 1,
    elapsedMs: 80,
    inputTokens: 8,
    outputTokens: 4,
  });
  const s1BetaR1 = caseResult('case-beta-r1', 'head:beta-pr42-r1', {
    truePositives: 0,
    falsePositives: 1,
    falseNegatives: 0,
    blockingTruePositives: 0,
    blockingFalsePositives: 1,
    falseBlock: true,
    inlineComments: 0,
    elapsedMs: 60,
    inputTokens: 6,
    outputTokens: 3,
  });
  const runS1a = receipt(2, [s1AlphaR1], standardV1);
  const runS1b = receipt(3, [s1AlphaR2, s1BetaR1], standardV1);

  // Cohort 2: reviewer v1 / standard v2 / model v1 (missing cost observation in this cohort only)
  const s2Alpha = caseResult('case-alpha-v2', 'head:alpha-pr42-v2', {
    truePositives: 1,
    falsePositives: 1,
    falseNegatives: 0,
    blockingTruePositives: 0,
    blockingFalsePositives: 0,
    inlineComments: 2,
    elapsedMs: 50,
    inputTokens: 5,
    outputTokens: 2,
  });
  const s2Gamma = caseResult('case-gamma-v2', 'head:gamma-pr42-v2', {
    truePositives: 0,
    falsePositives: 0,
    falseNegatives: 0,
    blockingTruePositives: 0,
    blockingFalsePositives: 0,
    inlineComments: 0,
    elapsedMs: 40,
    inputTokens: 4,
    outputTokens: 2,
  });
  const runS2 = receipt(4, [s2Alpha, s2Gamma], standardV2);

  // Cohort 3: reviewer v1 / strict v1 / model v1 (zero actual cost + missing admission)
  const strictAlpha = caseResult('case-alpha-strict', 'head:alpha-pr42-strict', {
    truePositives: 2,
    falsePositives: 0,
    falseNegatives: 2,
    blockingTruePositives: 2,
    blockingFalsePositives: 0,
    inlineComments: 1,
    elapsedMs: 70,
    inputTokens: 7,
    outputTokens: 3,
  });
  const strictBeta = caseResult('case-beta-strict', 'head:beta-pr42-strict', {
    truePositives: 0,
    falsePositives: 0,
    falseNegatives: 0,
    blockingTruePositives: 0,
    blockingFalsePositives: 0,
    inlineComments: 0,
    elapsedMs: 30,
    inputTokens: 3,
    outputTokens: 1,
  });
  const runStrict = receipt(5, [strictAlpha, strictBeta], strictV1);

  const admS1AlphaR1 = admission(runS1a, s1AlphaR1, 1000);
  const admS1AlphaR2 = admission(runS1b, s1AlphaR2, 1100);
  const admS1BetaR1 = admission(runS1b, s1BetaR1, 1200);
  const admS2Alpha = admission(runS2, s2Alpha, 1300);
  const admS2Gamma = admission(runS2, s2Gamma, 1400, 1460);
  const admStrictAlpha = admission(runStrict, strictAlpha, 1500);

  // Interleaved input order: incomplete run first, then cohorts interleaved.
  return {
    refs: {
      failedBeforeFirst,
      runS1a,
      runS1b,
      runS2,
      runStrict,
      s1AlphaR1,
      s2Alpha,
      strictAlpha,
      admS1AlphaR1,
      admS2Alpha,
      admStrictAlpha,
    },
    input: {
      evaluations: [
        entry(failedBeforeFirst),
        entry(runS2),
        entry(runS1a),
        entry(runStrict),
        entry(runS1b),
      ],
      mappings: [
        mapping(runStrict, strictBeta.caseId, 'example/beta', 42, 'strict'),
        mapping(runS1a, s1AlphaR1.caseId, 'example/alpha', 42, 'standard'),
        mapping(runS2, s2Gamma.caseId, 'example/gamma', 42, 'standard'),
        // Repeat review of example/alpha#42 using mixed case to confirm repo grouping.
        mapping(runS1b, s1AlphaR2.caseId, 'Example/Alpha', 42, 'standard'),
        mapping(runStrict, strictAlpha.caseId, 'example/alpha', 42, 'strict'),
        mapping(runS1b, s1BetaR1.caseId, 'example/beta', 42, 'standard'),
        mapping(runS2, s2Alpha.caseId, 'example/alpha', 42, 'standard'),
      ],
      observations: [
        observation(runS1b, s1BetaR1.caseId, 400),
        observation(runStrict, strictBeta.caseId, 0),
        // Zero actual cost on first review of example/alpha#42 in standard v1.
        observation(runS1a, s1AlphaR1.caseId, 0),
        observation(runS2, s2Gamma.caseId, 0),
        observation(runS1b, s1AlphaR2.caseId, 600),
        observation(runStrict, strictAlpha.caseId, 300),
        // Intentionally omit cost observation for s2Alpha in standard v2 only.
      ],
      admissions: [admS2Gamma, admS1AlphaR2, admStrictAlpha, admS1BetaR1, admS2Alpha, admS1AlphaR1],
      publications: [
        publication(admS2Alpha, 1350),
        publication(admStrictAlpha, 1555),
        publication(admS1AlphaR1, 1040),
        publication(admS1AlphaR2, 1220),
      ],
      asOfMs: 2000,
      deadlineMs: 100,
    },
  };
}

function rotate<T>(items: readonly T[], offset: number): T[] {
  if (items.length === 0) return [];
  const step = ((offset % items.length) + items.length) % items.length;
  return [...items.slice(step), ...items.slice(0, step)];
}

describe('preset metric attribution', () => {
  it('computes exact denominators for interleaved receipts sharing PR number 42 across repos, revisions, and presets', () => {
    const { refs, input } = buildFixture();
    const report = combinedPresetMetricsReport(input);

    expect(report.version).toBe(1);
    expect(report.groups).toHaveLength(3);

    const standard1 = report.groups.find(
      (g) => g.configuration.preset === 'standard' && g.configuration.presetVersion === '1',
    );
    const standard2 = report.groups.find(
      (g) => g.configuration.preset === 'standard' && g.configuration.presetVersion === '2',
    );
    const strict1 = report.groups.find(
      (g) => g.configuration.preset === 'strict' && g.configuration.presetVersion === '1',
    );

    // Standard v1: 3 completed cases across 2 runs (+1 failed run before first completion).
    // PRs: example/alpha#42 (2 runs: 0 + 600 = 600), example/beta#42 (1 run: 400).
    expect(standard1).toMatchObject({
      completedRuns: 2,
      completedCases: 3,
      incompleteRuns: [{ runId: refs.failedBeforeFirst.runId, status: 'failed' }],
      metrics: {
        truePositives: 3,
        falsePositives: 2,
        falseNegatives: 1,
        precision: 3 / 5,
        recall: 3 / 4,
        blockingTruePositives: 2,
        blockingFalsePositives: 2,
        blockingPrecision: 2 / 4,
        cleanCases: 1,
        falseBlocks: 1,
        falseBlockRate: 1 / 1,
        inlineCommentsPerPr: 4 / 3,
      },
      costCoverage: { completedCases: 3, mappedCases: 3, observedCases: 3, complete: true },
      costPerPr: {
        preset: 'standard',
        pullRequests: 2,
        runs: 3,
        totalCommittedMicros: 0,
        totalReservedMicros: 0,
        totalActualMicros: 1000,
        averageActualMicros: 500,
        medianActualMicros: 500,
        p95ActualMicros: 600,
      },
      costPerPrStatus: 'measured',
      missingAdmissionCount: 0,
      firstReview: {
        sampleCount: 3,
        pending: 1,
        failed: 0,
        late: 2,
        durationsMs: [40, 120],
      },
    });

    // Standard v2: only cohort with a missing cost observation; first-review remains populated.
    expect(standard2).toMatchObject({
      completedRuns: 1,
      completedCases: 2,
      incompleteRuns: [],
      metrics: {
        truePositives: 1,
        falsePositives: 1,
        falseNegatives: 0,
        precision: 1 / 2,
        recall: 1 / 1,
        blockingTruePositives: 0,
        blockingFalsePositives: 0,
        blockingPrecision: null,
        cleanCases: 1,
        falseBlocks: 0,
        falseBlockRate: 0,
        inlineCommentsPerPr: 2 / 2,
      },
      costCoverage: { completedCases: 2, mappedCases: 2, observedCases: 1, complete: false },
      costPerPr: null,
      costPerPrStatus: 'not_measured',
      missingAdmissionCount: 0,
      firstReview: {
        sampleCount: 2,
        pending: 0,
        failed: 1,
        late: 1,
        durationsMs: [50],
      },
    });

    // Strict v1: zero actual cost counted as measured, one missing admission counted separately.
    expect(strict1).toMatchObject({
      completedRuns: 1,
      completedCases: 2,
      incompleteRuns: [],
      metrics: {
        truePositives: 2,
        falsePositives: 0,
        falseNegatives: 2,
        precision: 2 / 2,
        recall: 2 / 4,
        blockingTruePositives: 2,
        blockingFalsePositives: 0,
        blockingPrecision: 2 / 2,
        cleanCases: 1,
        falseBlocks: 0,
        falseBlockRate: 0,
        inlineCommentsPerPr: 1 / 2,
      },
      costCoverage: { completedCases: 2, mappedCases: 2, observedCases: 2, complete: true },
      costPerPr: {
        preset: 'strict',
        pullRequests: 2,
        runs: 2,
        totalCommittedMicros: 0,
        totalReservedMicros: 0,
        totalActualMicros: 300,
        averageActualMicros: 150,
        medianActualMicros: 150,
        p95ActualMicros: 300,
      },
      costPerPrStatus: 'measured',
      missingAdmissionCount: 1,
      firstReview: {
        sampleCount: 1,
        pending: 0,
        failed: 0,
        late: 0,
        durationsMs: [55],
      },
    });
  });

  it('produces identical output across input permutations', () => {
    const { input } = buildFixture();
    const baseline = combinedPresetMetricsReport(input);

    const permutations = [
      {
        ...input,
        evaluations: [...input.evaluations].reverse(),
        mappings: [...input.mappings].reverse(),
        observations: [...input.observations].reverse(),
        admissions: [...input.admissions].reverse(),
        publications: [...input.publications].reverse(),
      },
      {
        ...input,
        evaluations: rotate(input.evaluations, 2),
        mappings: rotate(input.mappings, 3),
        observations: rotate(input.observations, 1),
        admissions: rotate(input.admissions, 4),
        publications: rotate(input.publications, 2),
      },
      {
        ...input,
        evaluations: rotate(input.evaluations, 4),
        mappings: rotate(input.mappings, 5).reverse(),
        observations: rotate(input.observations, 3).reverse(),
        admissions: rotate(input.admissions, 2).reverse(),
        publications: rotate(input.publications, 1).reverse(),
      },
    ];

    for (const permuted of permutations) {
      expect(combinedPresetMetricsReport(permuted)).toEqual(baseline);
    }
  });

  it('rejects changed case associations instead of silently improving another group', () => {
    const { refs, input } = buildFixture();

    // Relabeling a standard mapping as strict fails preset validation.
    expect(() =>
      combinedPresetMetricsReport({
        ...input,
        mappings: input.mappings.map((m) =>
          m.evaluationRunId === refs.runS1a.runId && m.caseId === refs.s1AlphaR1.caseId
            ? { ...m, preset: 'strict' }
            : m,
        ),
      }),
    ).toThrow(/Invalid evaluation case pull-request mapping/);

    // Reassociating a mapping to an incomplete run fails validation.
    expect(() =>
      combinedPresetMetricsReport({
        ...input,
        mappings: input.mappings.map((m) =>
          m.evaluationRunId === refs.runS1a.runId && m.caseId === refs.s1AlphaR1.caseId
            ? { ...m, evaluationRunId: refs.failedBeforeFirst.runId }
            : m,
        ),
      }),
    ).toThrow(/Invalid evaluation case pull-request mapping/);

    // Reassociating a cost observation to another cohort's case fails validation.
    expect(() =>
      combinedPresetMetricsReport({
        ...input,
        observations: input.observations.map((o) =>
          o.evaluationRunId === refs.runS1a.runId && o.caseId === refs.s1AlphaR1.caseId
            ? { ...o, evaluationRunId: refs.runStrict.runId, caseId: refs.strictAlpha.caseId }
            : o,
        ),
      }),
    ).toThrow(/Invalid or duplicate cost observation identity/);

    // Rebinding a latency admission to another configuration digest fails validation.
    expect(() =>
      combinedPresetMetricsReport({
        ...input,
        admissions: input.admissions.map((a) =>
          a.runId === refs.runS1a.runId && a.caseId === refs.s1AlphaR1.caseId
            ? { ...a, configurationDigest: refs.runStrict.configurationDigest }
            : a,
        ),
      }),
    ).toThrow(/Invalid or conflicting admission binding/);

    // Rebinding a latency admission to another revision's headDigest fails validation.
    expect(() =>
      combinedPresetMetricsReport({
        ...input,
        admissions: input.admissions.map((a) =>
          a.runId === refs.runS1a.runId && a.caseId === refs.s1AlphaR1.caseId
            ? { ...a, headDigest: refs.strictAlpha.headDigest }
            : a,
        ),
      }),
    ).toThrow(/Invalid or conflicting admission binding/);

    // Rebinding a verified publication to another case's headDigest fails validation.
    expect(() =>
      combinedPresetMetricsReport({
        ...input,
        publications: input.publications.map((p) =>
          p.runId === refs.admS1AlphaR1.runId && p.caseId === refs.admS1AlphaR1.caseId
            ? { ...p, headDigest: refs.strictAlpha.headDigest }
            : p,
        ),
      }),
    ).toThrow(/Invalid or unbound verified publication/);
  });
});
