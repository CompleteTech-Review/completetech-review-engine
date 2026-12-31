import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import type { CombinedPresetMetricsInput } from '../src/combined-preset-metrics.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { presetJointObservationCoverageReport } from '../src/preset-joint-observation-coverage.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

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
      results: [...results].sort((a, b) =>
        a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
      ),
    }),
    replayed: false,
  };
}

function incompleteReceipt(
  id: number,
  results: EvaluationCaseResult[],
  status: 'failed' | 'cancelled' | 'timed_out' | 'incomplete',
  c = baseConfig,
): EvaluationReceipt {
  const outcome = { status, metrics: null };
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
      results: [...results].sort((a, b) =>
        a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
      ),
    }),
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
  preset = (r.configuration as Config).preset,
) => ({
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

const admission = (
  r: EvaluationReceipt,
  item: EvaluationCaseResult,
  admittedAtMs = 100,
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

const publication = (
  a: ReturnType<typeof admission>,
  publishedAtMs = 160,
  receiptId = `publication-${a.runId}-${a.caseId}`,
) => ({
  runId: a.runId,
  caseId: a.caseId,
  corpusDigest: a.corpusDigest,
  configurationDigest: a.configurationDigest,
  headDigest: a.headDigest,
  receiptId,
  publishedAtMs,
  verified: true as const,
});

describe('preset joint observation coverage', () => {
  it('distinguishes equal marginal counts with opposite overlap', () => {
    const r = receipt(1, [result('a'), result('b'), result('c'), result('d')]);
    const mappings = r.results.map((item) => mapping(r, item.caseId));
    const adm = r.results.map((item) => admission(r, item));

    const completeOverlap = presetJointObservationCoverageReport({
      evaluations: [entry(r)],
      mappings,
      observations: [observation(r, 'a', 10), observation(r, 'b', 20)],
      admissions: adm,
      publications: [publication(adm[0]!, 150), publication(adm[1]!, 180)],
      asOfMs: 500,
      deadlineMs: 100,
    });

    const disjointOverlap = presetJointObservationCoverageReport({
      evaluations: [entry(r)],
      mappings,
      observations: [observation(r, 'a', 10), observation(r, 'b', 20)],
      admissions: adm,
      publications: [publication(adm[2]!, 150), publication(adm[3]!, 180)],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(completeOverlap.version).toBe(1);
    expect(completeOverlap.groups[0]?.costCoverage).toEqual(
      disjointOverlap.groups[0]?.costCoverage,
    );
    expect(completeOverlap.groups[0]?.firstReview.durationsMs).toEqual(
      disjointOverlap.groups[0]?.firstReview.durationsMs,
    );
    expect(completeOverlap.groups[0]?.jointCoverage).toEqual({
      completedCases: 4,
      both: 2,
      costOnly: 0,
      durationOnly: 0,
      neither: 2,
    });
    expect(disjointOverlap.groups[0]?.jointCoverage).toEqual({
      completedCases: 4,
      both: 0,
      costOnly: 2,
      durationOnly: 2,
      neither: 0,
    });
  });

  it('preserves measured zero cost and zero duration', () => {
    const r = receipt(2, [
      result('zero-both'),
      result('cost-zero-only'),
      result('duration-zero-only'),
    ]);
    const mappings = r.results.map((item) => mapping(r, item.caseId));
    const zeroBothAdm = admission(r, r.results[0]!, 100);
    const durationZeroAdm = admission(r, r.results[2]!, 100);

    const report = presetJointObservationCoverageReport({
      evaluations: [entry(r)],
      mappings,
      observations: [observation(r, 'zero-both', 0), observation(r, 'cost-zero-only', 0)],
      admissions: [zeroBothAdm, durationZeroAdm],
      publications: [publication(zeroBothAdm, 100), publication(durationZeroAdm, 100)],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.groups[0]?.jointCoverage).toEqual({
      completedCases: 3,
      both: 1,
      costOnly: 1,
      durationOnly: 1,
      neither: 0,
    });
    expect(report.groups[0]?.firstReview.durationsMs).toEqual([0, 0]);
    expect(report.groups[0]?.costCoverage).toEqual({
      completedCases: 3,
      mappedCases: 3,
      observedCases: 2,
      complete: false,
    });
  });

  it('applies cutoff, retry, and repeated publication rules without double-counting', () => {
    const r = receipt(3, [
      result('retry-and-duplicate'),
      result('after-cutoff'),
      result('failed-admission'),
      result('pending-admission'),
      result('missing-admission'),
    ]);
    const mappings = r.results.map((item) => mapping(r, item.caseId));
    const retryAdm = admission(r, r.results[0]!, 100);
    const afterCutoffAdm = admission(r, r.results[1]!, 100);
    const failedAdm = admission(r, r.results[2]!, 100, 150);
    const pendingAdm = admission(r, r.results[3]!, 100, null);

    const report = presetJointObservationCoverageReport({
      evaluations: [entry(r)],
      mappings,
      observations: [
        observation(r, 'retry-and-duplicate', 5),
        observation(r, 'after-cutoff', 10),
        observation(r, 'failed-admission', 15),
      ],
      admissions: [retryAdm, afterCutoffAdm, failedAdm, pendingAdm],
      publications: [
        publication(retryAdm, 140, 'pub-1'),
        publication(retryAdm, 140, 'pub-1'),
        publication(retryAdm, 180, 'pub-2'),
        publication(retryAdm, 600, 'pub-late'),
        publication(afterCutoffAdm, 501, 'pub-after'),
      ],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.groups[0]).toMatchObject({
      completedCases: 5,
      missingAdmissionCount: 1,
      jointCoverage: {
        completedCases: 5,
        both: 1,
        costOnly: 2,
        durationOnly: 0,
        neither: 2,
      },
      firstReview: {
        sampleCount: 4,
        pending: 2,
        failed: 1,
        late: 3,
        durationsMs: [40],
      },
    });
  });

  it('distinguishes incomplete runs and excludes them from completed-case denominators', () => {
    const completed = receipt(4, [result('done-1'), result('done-2')]);
    const failed = incompleteReceipt(5, [result('inc-1')], 'failed');
    const failedAdm = admission(failed, failed.results[0]!, 100);
    const completedAdm = admission(completed, completed.results[0]!, 100);

    const report = presetJointObservationCoverageReport({
      evaluations: [entry(completed), entry(failed)],
      mappings: [mapping(completed, 'done-1'), mapping(completed, 'done-2')],
      observations: [observation(completed, 'done-1', 25)],
      admissions: [completedAdm, failedAdm],
      publications: [publication(completedAdm, 150), publication(failedAdm, 120)],
      asOfMs: 500,
      deadlineMs: 100,
    });

    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]).toMatchObject({
      completedRuns: 1,
      completedCases: 2,
      incompleteRuns: [{ runId: failed.runId, status: 'failed' }],
      missingAdmissionCount: 1,
      jointCoverage: {
        completedCases: 2,
        both: 1,
        costOnly: 0,
        durationOnly: 0,
        neither: 1,
      },
    });
    expect(report.groups[0]?.firstReview.durationsMs).toEqual([20, 50]);
  });

  it('keeps reused case names separate across configurations and is invariant to input order', () => {
    const v1 = baseConfig;
    const v2: Config = { ...baseConfig, presetVersion: '2' };
    const r1 = receipt(6, [result('shared-case', 'head-v1')], v1);
    const r2 = receipt(7, [result('shared-case', 'head-v2')], v2);
    const replayR1: EvaluationReceipt = { ...r1, replayed: true };
    const a1 = admission(r1, r1.results[0]!, 100);
    const a2 = admission(r2, r2.results[0]!, 100);

    const baseInput: CombinedPresetMetricsInput = {
      evaluations: [entry(r1, v1), entry(r2, v2), entry(replayR1, v1)],
      mappings: [mapping(r1, 'shared-case'), mapping(r2, 'shared-case')],
      observations: [observation(r1, 'shared-case', 100)],
      admissions: [a1, a2],
      publications: [publication(a2, 130)],
      asOfMs: 500,
      deadlineMs: 100,
    };

    const ordered = presetJointObservationCoverageReport(baseInput);
    const shuffled = presetJointObservationCoverageReport({
      ...baseInput,
      evaluations: [...baseInput.evaluations].reverse(),
      mappings: [...baseInput.mappings].reverse(),
      observations: [...baseInput.observations].reverse(),
      admissions: [...baseInput.admissions].reverse(),
      publications: [...baseInput.publications].reverse(),
    });

    expect(shuffled).toEqual(ordered);
    expect(ordered.groups).toHaveLength(2);
    expect(ordered.groups[0]).toMatchObject({
      configuration: { presetVersion: '1' },
      completedRuns: 1,
      completedCases: 1,
      jointCoverage: {
        completedCases: 1,
        both: 0,
        costOnly: 1,
        durationOnly: 0,
        neither: 0,
      },
    });
    expect(ordered.groups[1]).toMatchObject({
      configuration: { presetVersion: '2' },
      completedRuns: 1,
      completedCases: 1,
      jointCoverage: {
        completedCases: 1,
        both: 0,
        costOnly: 0,
        durationOnly: 1,
        neither: 0,
      },
    });
  });

  it('rejects contradictory identities and mutated snapshot inputs', () => {
    const r = receipt(8, [result('case-1')]);
    const a = admission(r, r.results[0]!, 100);

    expect(() =>
      presetJointObservationCoverageReport({
        evaluations: [entry(r)],
        mappings: [mapping(r, 'case-1')],
        observations: [observation(r, 'case-1', 10)],
        admissions: [{ ...a, headDigest: hash('wrong-head') }],
        publications: [],
        asOfMs: 500,
        deadlineMs: 100,
      }),
    ).toThrow();

    expect(() =>
      presetJointObservationCoverageReport({
        evaluations: [entry(r)],
        mappings: [mapping(r, 'case-1')],
        observations: [observation(r, 'case-1', 10)],
        admissions: [a],
        publications: [publication(a, 140, 'dup'), publication(a, 141, 'dup')],
        asOfMs: 500,
        deadlineMs: 100,
      }),
    ).toThrow();

    expect(() =>
      presetJointObservationCoverageReport({
        evaluations: [entry(r)],
        mappings: [mapping(r, 'case-1', 'other-preset')],
        observations: [],
        admissions: [],
        publications: [],
        asOfMs: 500,
        deadlineMs: 100,
      }),
    ).toThrow();

    const conflicting = { ...r, configurationDigest: hash('wrong') };
    expect(() =>
      presetJointObservationCoverageReport({
        evaluations: [entry(conflicting)],
        mappings: [],
        observations: [],
        admissions: [],
        publications: [],
        asOfMs: 500,
        deadlineMs: 100,
      }),
    ).toThrow();

    let reads = 0;
    const getterInput: CombinedPresetMetricsInput = {
      get evaluations() {
        reads += 1;
        return reads === 1 ? [entry(r)] : [];
      },
      mappings: [mapping(r, 'case-1')],
      observations: [observation(r, 'case-1', 10)],
      admissions: [a],
      publications: [publication(a, 140)],
      asOfMs: 500,
      deadlineMs: 100,
    };
    expect(() => presetJointObservationCoverageReport(getterInput)).toThrow(
      'Invalid joint observation coverage input',
    );
  });
});
