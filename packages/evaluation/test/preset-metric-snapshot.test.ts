import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import {
  combinedPresetMetricsReport,
  type CombinedPresetMetricsInput,
} from '../src/combined-preset-metrics.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';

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

const result = (
  caseId: string,
  overrides: Partial<EvaluationCaseResult> = {},
): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(`case:${caseId}`),
  headDigest: hash(`head:${caseId}`),
  resultDigest: hash(`result:${caseId}`),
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
  elapsedMs: 50,
  inputTokens: 2,
  outputTokens: 1,
  ...overrides,
});

function receipt(id: number, results: EvaluationCaseResult[], c = baseConfig): EvaluationReceipt {
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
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
    results,
    evidenceDigest: evaluationDocumentDigest({
      outcome,
      results: [...results].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
    replayed: false,
  };
}

const entry = (r: EvaluationReceipt, c = r.configuration as Config): GroupedReceiptInput => ({
  receipt: r,
  configuration: c,
});

const mapping = (r: EvaluationReceipt, caseId: string, preset = baseConfig.preset) => ({
  evaluationRunId: r.runId,
  caseId,
  repository: 'example/repo',
  pullRequestNumber: 42,
  preset,
});

const observation = (r: EvaluationReceipt, caseId: string, micros: number) => ({
  evaluationRunId: r.runId,
  caseId,
  reviewRunId: `review-${r.runId}-${caseId}`,
  completedAt: '2026-01-02T03:04:05Z',
  actualMicros: micros,
});

const admission = (r: EvaluationReceipt, item: EvaluationCaseResult) => ({
  runId: r.runId,
  caseId: item.caseId,
  corpusDigest: r.corpusDigest,
  configurationDigest: r.configurationDigest,
  headDigest: item.headDigest,
  admittedAtMs: 100,
  failedAtMs: null,
});

const publication = (a: ReturnType<typeof admission>, publishedAtMs = 160) => ({
  runId: a.runId,
  caseId: a.caseId,
  corpusDigest: a.corpusDigest,
  configurationDigest: a.configurationDigest,
  headDigest: a.headDigest,
  receiptId: `publication-${a.runId}-${a.caseId}`,
  publishedAtMs,
  verified: true as const,
});

describe('preset metric snapshot', () => {
  it('rejects a getter on evaluations that presents different runs under identical corpus and configuration pins', () => {
    const firstRun = receipt(1, [result('case-a')]);
    const secondRun = receipt(2, [result('case-b')]);
    const firstAdmission = admission(firstRun, firstRun.results[0]!);
    let reads = 0;

    const input: CombinedPresetMetricsInput = {
      get evaluations() {
        reads += 1;
        return reads === 1 ? [entry(firstRun)] : [entry(secondRun)];
      },
      mappings: [mapping(firstRun, 'case-a')],
      observations: [observation(firstRun, 'case-a', 100)],
      admissions: [firstAdmission],
      publications: [publication(firstAdmission)],
      asOfMs: 500,
      deadlineMs: 100,
    };

    expect(() => combinedPresetMetricsReport(input)).toThrow(
      'Invalid combined preset metrics input',
    );
  });

  it('uses one stable snapshot when caller mutates the evaluations array between passes', () => {
    const originalRun = receipt(3, [result('case-original')]);
    const swappedRun = receipt(4, [result('case-swapped-a'), result('case-swapped-b')]);
    const evaluations = [entry(originalRun)];
    const origAdmission = admission(originalRun, originalRun.results[0]!);
    let mutated = false;

    const input: CombinedPresetMetricsInput = {
      evaluations,
      mappings: [mapping(originalRun, 'case-original')],
      observations: [observation(originalRun, 'case-original', 250)],
      get admissions() {
        if (!mutated) {
          mutated = true;
          evaluations.splice(0, evaluations.length, entry(swappedRun));
        }
        return [origAdmission];
      },
      publications: [publication(origAdmission, 145)],
      asOfMs: 500,
      deadlineMs: 100,
    };

    const report = combinedPresetMetricsReport(input);
    expect(mutated).toBe(true);
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]).toMatchObject({
      corpusDigest: originalRun.corpusDigest,
      configuration: baseConfig,
      completedRuns: 1,
      completedCases: 1,
      metrics: {
        truePositives: 1,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
      },
      costCoverage: { completedCases: 1, mappedCases: 1, observedCases: 1, complete: true },
      costPerPr: { totalActualMicros: 250 },
      costPerPrStatus: 'measured',
      missingAdmissionCount: 0,
      firstReview: { sampleCount: 1, pending: 0, failed: 0, late: 0, durationsMs: [45] },
    });
  });

  it('uses one stable snapshot when caller mutates nested receipt results after the cost pass', () => {
    const r = receipt(5, [result('case-1')]);
    const evaluations = [entry(r)];
    const a = admission(r, r.results[0]!);
    let mutated = false;

    const input: CombinedPresetMetricsInput = {
      evaluations,
      mappings: [mapping(r, 'case-1')],
      observations: [observation(r, 'case-1', 0)],
      get admissions() {
        if (!mutated) {
          mutated = true;
          (r.results as EvaluationCaseResult[]).push(result('case-2'));
        }
        return [a];
      },
      publications: [publication(a)],
      asOfMs: 500,
      deadlineMs: 100,
    };

    const report = combinedPresetMetricsReport(input);
    expect(mutated).toBe(true);
    expect(report.groups[0]).toMatchObject({
      completedCases: 1,
      missingAdmissionCount: 0,
      costCoverage: { completedCases: 1, mappedCases: 1, observedCases: 1, complete: true },
      costPerPr: { totalActualMicros: 0 },
      costPerPrStatus: 'measured',
      firstReview: { sampleCount: 1, durationsMs: [60], pending: 0, failed: 0, late: 0 },
    });
  });

  it('preserves plain-data validation and rejects proxies, sparse arrays, accessors, and unsafe values', () => {
    const r = receipt(6, [result('valid')]);
    const base = {
      mappings: [] as CombinedPresetMetricsInput['mappings'],
      observations: [] as CombinedPresetMetricsInput['observations'],
      admissions: [] as CombinedPresetMetricsInput['admissions'],
      publications: [] as CombinedPresetMetricsInput['publications'],
      asOfMs: 500,
      deadlineMs: 100,
    };

    const proxiedInput = new Proxy(
      { evaluations: [entry(r)], ...base },
      { get: (target, prop) => Reflect.get(target, prop) },
    );
    expect(() => combinedPresetMetricsReport(proxiedInput)).toThrow(
      'Invalid combined preset metrics input',
    );

    const proxiedEvaluations = new Proxy([entry(r)], {
      get: (target, prop) => Reflect.get(target, prop),
    });
    expect(() => combinedPresetMetricsReport({ ...base, evaluations: proxiedEvaluations })).toThrow(
      'Invalid combined preset metrics input',
    );

    const sparse: GroupedReceiptInput[] = [];
    sparse[1] = entry(r);
    expect(() => combinedPresetMetricsReport({ ...base, evaluations: sparse })).toThrow(
      'Invalid combined preset metrics input',
    );

    const extraProp = [entry(r)] as GroupedReceiptInput[] & { extra?: boolean };
    extraProp.extra = true;
    expect(() => combinedPresetMetricsReport({ ...base, evaluations: extraProp })).toThrow(
      'Invalid combined preset metrics input',
    );

    const symbolKey = [entry(r)] as GroupedReceiptInput[] & { [key: symbol]: boolean };
    symbolKey[Symbol('extra')] = true;
    expect(() => combinedPresetMetricsReport({ ...base, evaluations: symbolKey })).toThrow(
      'Invalid combined preset metrics input',
    );

    const withAccessor = [
      {
        configuration: baseConfig,
        get receipt() {
          return r;
        },
      },
    ] as unknown as GroupedReceiptInput[];
    expect(() => combinedPresetMetricsReport({ ...base, evaluations: withAccessor })).toThrow();

    const withToJson = [
      {
        ...entry(r),
        toJSON() {
          return entry(r);
        },
      },
    ] as unknown as GroupedReceiptInput[];
    expect(() => combinedPresetMetricsReport({ ...base, evaluations: withToJson })).toThrow();

    const withUnsafeNumber = [
      {
        receipt: {
          ...r,
          results: [result('bad', { elapsedMs: Number.NaN })],
        },
        configuration: baseConfig,
      },
    ] as unknown as GroupedReceiptInput[];
    expect(() => combinedPresetMetricsReport({ ...base, evaluations: withUnsafeNumber })).toThrow();
  });

  it('keeps normal multi-preset results and incomplete evidence unchanged', () => {
    const strictConfig: Config = { ...baseConfig, preset: 'strict', presetVersion: '2' };
    const stdRun = receipt(7, [result('a'), result('b')]);
    const strictRun = receipt(8, [result('c')], strictConfig);
    const failedBase = receipt(9, [result('incomplete')]);
    const failedRun: EvaluationReceipt = {
      ...failedBase,
      outcome: { status: 'failed', metrics: null },
      evidenceDigest: evaluationDocumentDigest({
        outcome: { status: 'failed', metrics: null },
        results: failedBase.results,
      }),
    };
    const stdAdmission = admission(stdRun, stdRun.results[0]!);
    const strictAdmission = admission(strictRun, strictRun.results[0]!);

    const report = combinedPresetMetricsReport({
      evaluations: [entry(stdRun), entry(strictRun, strictConfig), entry(failedRun)],
      mappings: [
        mapping(stdRun, 'a'),
        mapping(stdRun, 'b'),
        mapping(strictRun, 'c', strictConfig.preset),
      ],
      observations: [observation(stdRun, 'a', 0), observation(strictRun, 'c', 75)],
      admissions: [stdAdmission, strictAdmission],
      publications: [publication(strictAdmission, 220)],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.version).toBe(1);
    expect(report.groups).toHaveLength(2);
    expect(report.groups[0]).toMatchObject({
      configuration: baseConfig,
      completedRuns: 1,
      completedCases: 2,
      incompleteRuns: [{ runId: failedRun.runId, status: 'failed' }],
      metrics: {
        truePositives: 2,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
        inlineCommentsPerPr: 1,
      },
      costCoverage: { completedCases: 2, mappedCases: 2, observedCases: 1, complete: false },
      costPerPr: null,
      costPerPrStatus: 'not_measured',
      missingAdmissionCount: 1,
      firstReview: { sampleCount: 1, pending: 1, failed: 0, late: 1, durationsMs: [] },
    });
    expect(report.groups[1]).toMatchObject({
      configuration: strictConfig,
      completedRuns: 1,
      completedCases: 1,
      incompleteRuns: [],
      costCoverage: { completedCases: 1, mappedCases: 1, observedCases: 1, complete: true },
      costPerPr: { totalActualMicros: 75 },
      costPerPrStatus: 'measured',
      missingAdmissionCount: 0,
      firstReview: { sampleCount: 1, pending: 0, failed: 0, late: 1, durationsMs: [120] },
    });
  });
});
