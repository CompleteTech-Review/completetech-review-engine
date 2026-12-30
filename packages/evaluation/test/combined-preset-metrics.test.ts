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
const config: Config = {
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
const result = (caseId: string, head = `head:${caseId}`): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(`case:${caseId}`),
  headDigest: hash(head),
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
});
function receipt(id: number, results: EvaluationCaseResult[], c = config): EvaluationReceipt {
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
const mapping = (r: EvaluationReceipt, caseId: string, preset = config.preset) => ({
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
const publication = (a: ReturnType<typeof admission>) => ({
  runId: a.runId,
  caseId: a.caseId,
  corpusDigest: a.corpusDigest,
  configurationDigest: a.configurationDigest,
  headDigest: a.headDigest,
  receiptId: `publication-${a.runId}`,
  publishedAtMs: 160,
  verified: true as const,
});

describe('combined preset metrics', () => {
  it('keeps missing admissions with the exact versioned group across replay and input reordering', () => {
    const secondVersion = { ...config, presetVersion: '2' };
    const replay = { ...receipt(10, [result('awaiting'), result('missing')]), replayed: true };
    const second = receipt(11, [result('version-two')], secondVersion);
    const incomplete = receipt(12, [result('incomplete')]);
    const failed = {
      ...incomplete,
      outcome: { status: 'failed' as const, metrics: null },
    };
    failed.evidenceDigest = evaluationDocumentDigest({
      outcome: failed.outcome,
      results: failed.results,
    });
    const awaitingAdmission = admission(replay, replay.results[0]!);
    const secondAdmission = admission(second, second.results[0]!);
    const base = {
      evaluations: [entry(replay), entry(second, secondVersion), entry(failed)],
      mappings: [
        mapping(replay, 'awaiting'),
        mapping(replay, 'missing'),
        mapping(second, 'version-two'),
      ],
      observations: [observation(replay, 'awaiting', 0), observation(second, 'version-two', 0)],
      admissions: [awaitingAdmission, secondAdmission],
      publications: [],
      asOfMs: 500,
      deadlineMs: 100,
    };
    const report = combinedPresetMetricsReport(base);
    const reordered = combinedPresetMetricsReport({
      ...base,
      evaluations: [...base.evaluations].reverse(),
      mappings: [...base.mappings].reverse(),
      observations: [...base.observations].reverse(),
      admissions: [...base.admissions].reverse(),
    });

    expect(reordered).toEqual(report);
    expect(report.groups).toHaveLength(2);
    expect(report.groups[0]).toMatchObject({
      configuration: { presetVersion: '1' },
      missingAdmissionCount: 1,
      completedRuns: 1,
      completedCases: 2,
      incompleteRuns: [{ runId: failed.runId, status: 'failed' }],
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
      firstReview: { sampleCount: 1, pending: 1, failed: 0, late: 1, durationsMs: [] },
    });
    expect(report.groups[1]).toMatchObject({
      configuration: { presetVersion: '2' },
      missingAdmissionCount: 0,
      completedCases: 1,
      metrics: { truePositives: 1, falsePositives: 0, falseNegatives: 0, precision: 1, recall: 1 },
      costPerPr: { totalActualMicros: 0 },
      costPerPrStatus: 'measured',
      firstReview: { sampleCount: 1, pending: 1, durationsMs: [] },
    });
  });

  it('joins quality, actual cost, incomplete runs, and first-review breakdown by full versioned identity independent of input order', () => {
    const secondVersion = { ...config, presetVersion: '2' };
    const a = receipt(1, [result('same')]);
    const b = receipt(2, [result('same')], secondVersion);
    const failed = receipt(3, [result('unfinished')]);
    const failedReceipt = { ...failed, outcome: { status: 'failed' as const, metrics: null } };
    failedReceipt.evidenceDigest = evaluationDocumentDigest({
      outcome: failedReceipt.outcome,
      results: failedReceipt.results,
    });
    const entries = [entry(a), entry(b, secondVersion), entry(failedReceipt)];
    const admissions = [admission(a, a.results[0]!), admission(b, b.results[0]!)];
    const base = {
      evaluations: entries,
      mappings: [mapping(a, 'same'), mapping(b, 'same')],
      observations: [observation(a, 'same', 0), observation(b, 'same', 25)],
      admissions,
      publications: admissions.map(publication),
      asOfMs: 500,
      deadlineMs: 100,
    };
    const report = combinedPresetMetricsReport(base);
    const shuffled = combinedPresetMetricsReport({
      ...base,
      evaluations: [...entries].reverse(),
      mappings: [...base.mappings].reverse(),
      observations: [...base.observations].reverse(),
      admissions: [...admissions].reverse(),
      publications: [...base.publications].reverse(),
    });
    expect(shuffled).toEqual(report);
    expect(report.groups).toHaveLength(2);
    expect(report.groups.map((g) => g.configuration.presetVersion)).toEqual(['1', '2']);
    expect(report.groups[0]).toMatchObject({
      completedRuns: 1,
      incompleteRuns: [{ runId: failedReceipt.runId, status: 'failed' }],
      metrics: { precision: 1 },
      costCoverage: { completedCases: 1, mappedCases: 1, observedCases: 1, complete: true },
      costPerPr: { totalActualMicros: 0 },
      costPerPrStatus: 'measured',
      firstReview: { sampleCount: 1, pending: 0, failed: 0, late: 0, durationsMs: [60] },
    });
    expect(report.groups[1]?.costPerPr).toMatchObject({ totalActualMicros: 25 });
  });

  it('keeps missing spend and missing latency independent, preserving zero as measured', () => {
    const r = receipt(4, [result('spend-missing'), result('latency-missing')]);
    const first = admission(r, r.results[0]!);
    const second = admission(r, r.results[1]!);
    const report = combinedPresetMetricsReport({
      evaluations: [entry(r)],
      mappings: [mapping(r, 'spend-missing'), mapping(r, 'latency-missing')],
      observations: [observation(r, 'latency-missing', 0)],
      admissions: [first],
      publications: [publication(first)],
      asOfMs: 500,
      deadlineMs: 100,
    });
    expect(report.groups[0]).toMatchObject({
      costCoverage: { completedCases: 2, mappedCases: 2, observedCases: 1, complete: false },
      costPerPr: null,
      costPerPrStatus: 'not_measured',
      firstReview: { sampleCount: 1, durationsMs: [60], pending: 0 },
    });
    expect(second).toBeDefined();
  });

  it('rejects inconsistent receipt configuration digests', () => {
    const r = receipt(5, [result('case')]);
    const invalid = { ...r, configurationDigest: hash('wrong') };
    expect(() =>
      combinedPresetMetricsReport({
        evaluations: [entry(invalid)],
        mappings: [],
        observations: [],
        admissions: [],
        publications: [],
        asOfMs: 500,
        deadlineMs: 100,
      }),
    ).toThrow();
  });
});
