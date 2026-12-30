import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { firstReviewPresetEvidence } from '../src/first-review-preset-evidence.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';

const hash = (s: string) => evaluationDocumentDigest(s);
const config = {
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
const result = (caseId: string, head = 'head'): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(`case:${caseId}`),
  headDigest: hash(head),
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
  elapsedMs: 119999,
  inputTokens: 0,
  outputTokens: 0,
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
const entry = (r: EvaluationReceipt): GroupedReceiptInput => ({
  receipt: r,
  configuration: r.configuration as typeof config,
});
const admission = (r: EvaluationReceipt, item: EvaluationCaseResult, admittedAtMs = 100) => ({
  runId: r.runId,
  caseId: item.caseId,
  corpusDigest: r.corpusDigest,
  configurationDigest: r.configurationDigest,
  headDigest: item.headDigest,
  admittedAtMs,
  failedAtMs: null,
});
const publication = (
  a: ReturnType<typeof admission>,
  receiptId: string,
  publishedAtMs: number,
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

describe('first review preset evidence', () => {
  it('binds by preset, run, case and head; counts earliest verified receipt once across retries and replay', () => {
    const a = receipt(1, [result('shared')]);
    const presetB = { ...config, preset: 'preset-b' };
    const b = receipt(2, [result('shared')], presetB);
    const aa = admission(a, a.results[0]!);
    const bb = admission(b, b.results[0]!);
    const report = firstReviewPresetEvidence({
      receipts: [entry(a), entry({ ...a, replayed: true }), entry(b)],
      admissions: [aa, bb],
      publications: [
        publication(aa, 'retry-late', 300),
        publication(aa, 'receipt-first', 180),
        publication(bb, 'b-review', 250),
      ],
      asOfMs: 500,
      deadlineMs: 100,
    });
    expect(report.groups).toHaveLength(2);
    const groupA = report.groups.find((g) => g.configuration.preset === 'preset-a')!;
    const groupB = report.groups.find((g) => g.configuration.preset === 'preset-b')!;
    expect(groupA.firstReview).toEqual({
      sampleCount: 1,
      pending: 0,
      failed: 0,
      late: 0,
      durationsMs: [80],
    });
    expect(groupB.firstReview).toEqual({
      sampleCount: 1,
      pending: 0,
      failed: 0,
      late: 1,
      durationsMs: [150],
    });
    expect(groupA.timeToFirstReview).toBeNull();
  });

  it('reports pending, failed, late and empty publication groups without using recorded elapsed time', () => {
    const r = receipt(3, [result('pending'), result('failed'), result('empty')]);
    const admissions = r.results.map((item, i) => ({
      ...admission(r, item, 100),
      failedAtMs: i === 1 ? 180 : null,
    }));
    const report = firstReviewPresetEvidence({
      receipts: [entry(r)],
      admissions,
      publications: [],
      asOfMs: 500,
      deadlineMs: 100,
    });
    expect(report.groups[0]?.firstReview).toEqual({
      sampleCount: 3,
      pending: 2,
      failed: 1,
      late: 3,
      durationsMs: [],
    });
  });

  it('rejects replay identity conflicts, wrong run or head, and negative durations', () => {
    const r = receipt(4, [result('case')]);
    const a = admission(r, r.results[0]!);
    const replayConflict = { ...r, replayed: true, epoch: 'different' };
    expect(() =>
      firstReviewPresetEvidence({
        receipts: [entry(r), entry(replayConflict)],
        admissions: [],
        publications: [],
        asOfMs: 5,
        deadlineMs: 1,
      }),
    ).toThrow();
    expect(() =>
      firstReviewPresetEvidence({
        receipts: [entry(r)],
        admissions: [{ ...a, runId: receipt(5, [result('case')]).runId }],
        publications: [],
        asOfMs: 5,
        deadlineMs: 1,
      }),
    ).toThrow();
    expect(() =>
      firstReviewPresetEvidence({
        receipts: [entry(r)],
        admissions: [{ ...a, headDigest: hash('wrong') }],
        publications: [],
        asOfMs: 5,
        deadlineMs: 1,
      }),
    ).toThrow();
    expect(() =>
      firstReviewPresetEvidence({
        receipts: [entry(r)],
        admissions: [a],
        publications: [publication(a, 'too-early', 99)],
        asOfMs: 500,
        deadlineMs: 1,
      }),
    ).toThrow();
  });

  it('rejects a publication with a conflicting binding or unverified status', () => {
    const r = receipt(6, [result('case')]);
    const a = admission(r, r.results[0]!);
    expect(() =>
      firstReviewPresetEvidence({
        receipts: [entry(r)],
        admissions: [a],
        publications: [publication({ ...a, configurationDigest: hash('wrong') }, 'wrong', 120)],
        asOfMs: 500,
        deadlineMs: 100,
      }),
    ).toThrow();
  });

  it('rejects padded, blank, numeric and structured receipt IDs, including beside a valid retry', () => {
    const r = receipt(7, [result('case')]);
    const a = admission(r, r.results[0]!);
    const valid = publication(a, 'valid-receipt', 120);
    const invalidIds: unknown[] = [' padded ', '   ', 42, { id: 'receipt' }];

    for (const receiptId of invalidIds) {
      expect(() =>
        firstReviewPresetEvidence({
          receipts: [entry(r)],
          admissions: [a],
          publications: [valid, { ...valid, receiptId } as unknown as typeof valid],
          asOfMs: 500,
          deadlineMs: 100,
        }),
      ).toThrow('Invalid or unbound verified publication');
    }
  });

  it('deduplicates exact retries, rejects conflicting retry times, and keeps case times independent', () => {
    const r = receipt(8, [result('first'), result('second')]);
    const [firstCase, secondCase] = r.results;
    const firstAdmission = admission(r, firstCase!);
    const secondAdmission = admission(r, secondCase!);
    const firstRetry = publication(firstAdmission, 'same-receipt', 180);
    const secondRetry = publication(secondAdmission, 'same-receipt', 160);
    const report = firstReviewPresetEvidence({
      receipts: [entry(r)],
      admissions: [firstAdmission, secondAdmission],
      publications: [
        firstRetry,
        firstRetry,
        publication(firstAdmission, 'later-receipt', 220),
        secondRetry,
      ],
      asOfMs: 500,
      deadlineMs: 100,
    });
    expect(report.groups[0]?.firstReview.durationsMs).toEqual([60, 80]);

    expect(() =>
      firstReviewPresetEvidence({
        receipts: [entry(r)],
        admissions: [firstAdmission, secondAdmission],
        publications: [firstRetry, { ...firstRetry, publishedAtMs: 181 }],
        asOfMs: 500,
        deadlineMs: 100,
      }),
    ).toThrow('Conflicting publication receipt');
  });

  it('rejects proxied evidence objects and arrays, and symbol-keyed data', () => {
    const r = receipt(9, [result('case')]);
    const a = admission(r, r.results[0]!);
    const p = publication(a, 'receipt', 120);
    const input = {
      receipts: [entry(r)],
      admissions: [a],
      publications: [p],
      asOfMs: 500,
      deadlineMs: 100,
    };
    const withSymbol = <T extends object>(value: T): T => {
      Object.defineProperty(value, Symbol('extra'), { value: true });
      return value;
    };

    expect(() => firstReviewPresetEvidence(new Proxy(input, {}))).toThrow();
    expect(() => firstReviewPresetEvidence(withSymbol({ ...input }))).toThrow();
    expect(() => firstReviewPresetEvidence({ ...input, admissions: new Proxy([a], {}) })).toThrow();
    expect(() =>
      firstReviewPresetEvidence({ ...input, receipts: new Proxy([entry(r)], {}) }),
    ).toThrow();
    expect(() =>
      firstReviewPresetEvidence({ ...input, publications: new Proxy([p], {}) }),
    ).toThrow();
    expect(() => firstReviewPresetEvidence({ ...input, admissions: [new Proxy(a, {})] })).toThrow();
    expect(() =>
      firstReviewPresetEvidence({ ...input, admissions: [withSymbol({ ...a })] }),
    ).toThrow();
    expect(() => firstReviewPresetEvidence({ ...input, admissions: withSymbol([a]) })).toThrow();
  });
});
