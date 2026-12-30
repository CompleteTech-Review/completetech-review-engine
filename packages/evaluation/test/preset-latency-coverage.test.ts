import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { firstReviewPresetEvidence } from '../src/first-review-preset-evidence.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';

const hash = (value: string) => evaluationDocumentDigest(value);
const baseConfig = {
  mode: 'recorded-reference-v1' as const,
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'preset-a',
  presetVersion: '1',
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

const makeResult = (caseId: string, elapsedMs = 119999): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(`case:${caseId}`),
  headDigest: hash(`head:${caseId}`),
  resultDigest: hash(`result:${caseId}`),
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
  elapsedMs,
  inputTokens: 0,
  outputTokens: 0,
});

function makeReceipt(
  id: number,
  results: EvaluationCaseResult[],
  config = baseConfig,
  status: 'completed' | 'failed' | 'timed_out' | 'incomplete' = 'completed',
): EvaluationReceipt {
  const outcome =
    status === 'completed'
      ? { status: 'completed' as const, metrics: aggregateEvaluationScores(results) }
      : { status, metrics: null };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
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
      results: [...results].sort((a, b) =>
        a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
      ),
    }),
    replayed: false,
  };
}

const entry = (receipt: EvaluationReceipt): GroupedReceiptInput => ({
  receipt,
  configuration: receipt.configuration as typeof baseConfig,
});

const makeAdmission = (
  receipt: EvaluationReceipt,
  item: EvaluationCaseResult,
  admittedAtMs = 100,
  failedAtMs: number | null = null,
) => ({
  runId: receipt.runId,
  caseId: item.caseId,
  corpusDigest: receipt.corpusDigest,
  configurationDigest: receipt.configurationDigest,
  headDigest: item.headDigest,
  admittedAtMs,
  failedAtMs,
});

const makePublication = (
  admission: ReturnType<typeof makeAdmission>,
  receiptId: string,
  publishedAtMs: number,
) => ({
  runId: admission.runId,
  caseId: admission.caseId,
  corpusDigest: admission.corpusDigest,
  configurationDigest: admission.configurationDigest,
  headDigest: admission.headDigest,
  receiptId,
  publishedAtMs,
  verified: true as const,
});

describe('preset latency coverage', () => {
  it('identifies nine unmeasured cases when one of ten completed cases has an admission', () => {
    const cases = Array.from({ length: 10 }, (_, i) => makeResult(`case-${i}`, 50 + i));
    const r = makeReceipt(1, cases);
    const a = makeAdmission(r, cases[0]!, 100);
    const p = makePublication(a, 'pub-0', 180);

    const report = firstReviewPresetEvidence({
      receipts: [entry(r)],
      admissions: [a],
      publications: [p],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.groups).toHaveLength(1);
    const group = report.groups[0]!;
    expect(group.completedCases).toBe(10);
    expect(group.missingAdmissionCount).toBe(9);
    expect(group.firstReview).toEqual({
      sampleCount: 1,
      pending: 0,
      failed: 0,
      late: 0,
      durationsMs: [80],
    });
    expect(group.timeToFirstReview).toBeNull();
    expect(group.timeToFirstReviewStatus).toBe('not_measured');
  });

  it('preserves pending, failed, late and verified durations under partial admissions', () => {
    const cases = [
      makeResult('measured-ok', 99999),
      makeResult('measured-late', 10),
      makeResult('pending', 10),
      makeResult('failed', 10),
      makeResult('unmeasured-a', 10),
      makeResult('unmeasured-b', 10),
    ];
    const r = makeReceipt(2, cases);
    const admissions = [
      makeAdmission(r, cases[0]!, 100),
      makeAdmission(r, cases[1]!, 100),
      makeAdmission(r, cases[2]!, 100),
      makeAdmission(r, cases[3]!, 100, 180),
    ];
    const publications = [
      makePublication(admissions[0]!, 'ok-1', 150),
      makePublication(admissions[1]!, 'late-1', 250),
    ];

    const report = firstReviewPresetEvidence({
      receipts: [entry(r)],
      admissions,
      publications,
      asOfMs: 500,
      deadlineMs: 100,
    });

    const group = report.groups[0]!;
    expect(group.completedCases).toBe(6);
    expect(group.missingAdmissionCount).toBe(2);
    expect(group.firstReview).toEqual({
      sampleCount: 4,
      pending: 1,
      failed: 1,
      late: 3,
      durationsMs: [50, 150],
    });
  });

  it('reports all completed cases as missing when admissions are absent without using elapsedMs or zero durations', () => {
    const cases = [makeResult('a', 120), makeResult('b', 0), makeResult('c', 5000)];
    const r = makeReceipt(3, cases);

    const report = firstReviewPresetEvidence({
      receipts: [entry(r)],
      admissions: [],
      publications: [],
      asOfMs: 1000,
      deadlineMs: 100,
    });

    const group = report.groups[0]!;
    expect(group.completedCases).toBe(3);
    expect(group.missingAdmissionCount).toBe(3);
    expect(group.firstReview).toEqual({
      sampleCount: 0,
      pending: 0,
      failed: 0,
      late: 0,
      durationsMs: [],
    });
    expect(group.timeToFirstReview).toBeNull();
    expect(group.timeToFirstReviewStatus).toBe('not_measured');
  });

  it('deduplicates repeated replay receipts when counting missing admissions', () => {
    const cases = [makeResult('one'), makeResult('two'), makeResult('three')];
    const r = makeReceipt(4, cases);
    const a = makeAdmission(r, cases[0]!, 100);
    const p = makePublication(a, 'pub-1', 140);

    const report = firstReviewPresetEvidence({
      receipts: [entry(r), entry({ ...r, replayed: true }), entry({ ...r, replayed: true })],
      admissions: [a],
      publications: [p, p],
      asOfMs: 500,
      deadlineMs: 100,
    });

    const group = report.groups[0]!;
    expect(group.completedRuns).toBe(1);
    expect(group.completedCases).toBe(3);
    expect(group.missingAdmissionCount).toBe(2);
    expect(group.firstReview).toEqual({
      sampleCount: 1,
      pending: 0,
      failed: 0,
      late: 0,
      durationsMs: [40],
    });
  });

  it('tracks identical case IDs separately across different runs', () => {
    const r1 = makeReceipt(5, [makeResult('shared'), makeResult('only-1')]);
    const r2 = makeReceipt(6, [makeResult('shared'), makeResult('only-2')]);
    const a1 = makeAdmission(r1, r1.results[0]!, 100);
    const p1 = makePublication(a1, 'p1', 160);

    const report = firstReviewPresetEvidence({
      receipts: [entry(r1), entry(r2)],
      admissions: [a1],
      publications: [p1],
      asOfMs: 500,
      deadlineMs: 100,
    });

    const group = report.groups[0]!;
    expect(group.completedRuns).toBe(2);
    expect(group.completedCases).toBe(4);
    expect(group.missingAdmissionCount).toBe(3);
    expect(group.firstReview).toEqual({
      sampleCount: 1,
      pending: 0,
      failed: 0,
      late: 0,
      durationsMs: [60],
    });
  });

  it('excludes incomplete runs from missingAdmissionCount even when an admission exists for an incomplete run', () => {
    const completed = makeReceipt(7, [makeResult('done-a'), makeResult('done-b')]);
    const incomplete = makeReceipt(8, [makeResult('inc-a')], baseConfig, 'failed');
    const incompleteAdmission = makeAdmission(incomplete, incomplete.results[0]!, 100, 150);

    const report = firstReviewPresetEvidence({
      receipts: [entry(completed), entry(incomplete)],
      admissions: [incompleteAdmission],
      publications: [],
      asOfMs: 500,
      deadlineMs: 100,
    });

    const group = report.groups[0]!;
    expect(group.completedRuns).toBe(1);
    expect(group.completedCases).toBe(2);
    expect(group.incompleteRuns).toEqual([{ runId: incomplete.runId, status: 'failed' }]);
    expect(group.missingAdmissionCount).toBe(2);
    expect(group.firstReview).toEqual({
      sampleCount: 1,
      pending: 0,
      failed: 1,
      late: 1,
      durationsMs: [],
    });
  });

  it('aggregates multiple timeout variants sharing one group and is invariant to input order', () => {
    const fastTimeout = { ...baseConfig, perCaseTimeoutMs: 500, totalTimeoutMs: 2000 };
    const slowTimeout = { ...baseConfig, perCaseTimeoutMs: 2000, totalTimeoutMs: 8000 };
    const rFast = makeReceipt(9, [makeResult('shared'), makeResult('fast-only')], fastTimeout);
    const rSlow = makeReceipt(10, [makeResult('shared'), makeResult('slow-only')], slowTimeout);
    const aFast = makeAdmission(rFast, rFast.results[0]!, 100);
    const aSlow = makeAdmission(rSlow, rSlow.results[1]!, 120);
    const pFast = makePublication(aFast, 'pf', 150);
    const pSlow = makePublication(aSlow, 'ps', 240);

    const forward = firstReviewPresetEvidence({
      receipts: [entry(rFast), entry(rSlow), entry({ ...rFast, replayed: true })],
      admissions: [aFast, aSlow],
      publications: [pFast, pSlow],
      asOfMs: 500,
      deadlineMs: 100,
    });

    const reordered = firstReviewPresetEvidence({
      receipts: [entry({ ...rFast, replayed: true }), entry(rSlow), entry(rFast)],
      admissions: [aSlow, aFast],
      publications: [pSlow, pFast],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(reordered).toEqual(forward);
    expect(forward.groups).toHaveLength(1);
    const group = forward.groups[0]!;
    expect(group.configurationDigests).toHaveLength(2);
    expect(group.completedRuns).toBe(2);
    expect(group.completedCases).toBe(4);
    expect(group.missingAdmissionCount).toBe(2);
    expect(group.firstReview).toEqual({
      sampleCount: 2,
      pending: 0,
      failed: 0,
      late: 1,
      durationsMs: [50, 120],
    });
  });
});
