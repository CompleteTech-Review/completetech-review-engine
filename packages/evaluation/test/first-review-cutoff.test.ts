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
const configuration = (preset = 'preset-a') => ({
  mode: 'recorded-reference-v1' as const,
  agent: 'reviewer',
  agentVersion: '1',
  preset,
  presetVersion: '1',
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
});
const result = (caseId: string): EvaluationCaseResult => ({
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
  elapsedMs: 119999,
  inputTokens: 0,
  outputTokens: 0,
});
function receipt(id: number, item: EvaluationCaseResult, preset = 'preset-a'): EvaluationReceipt {
  const config = configuration(preset);
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores([item]) };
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
    results: [item],
    evidenceDigest: evaluationDocumentDigest({ outcome, results: [item] }),
    replayed: false,
  };
}
const entry = (value: EvaluationReceipt): GroupedReceiptInput => ({
  receipt: value,
  configuration: value.configuration as ReturnType<typeof configuration>,
});
const admission = (value: EvaluationReceipt, item: EvaluationCaseResult, admittedAtMs: number) => ({
  runId: value.runId,
  caseId: item.caseId,
  corpusDigest: value.corpusDigest,
  configurationDigest: value.configurationDigest,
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

describe('first review observation cutoff', () => {
  it('accepts an admission exactly at the cutoff and rejects one millisecond later', () => {
    const item = result('case');
    const recorded = receipt(1, item);
    const atCutoff = admission(recorded, item, 100);
    const report = firstReviewPresetEvidence({
      receipts: [entry(recorded)],
      admissions: [atCutoff],
      publications: [],
      asOfMs: 100,
      deadlineMs: 0,
    });
    expect(report.groups[0]?.firstReview).toEqual({
      sampleCount: 1,
      pending: 1,
      failed: 0,
      late: 0,
      durationsMs: [],
    });

    expect(() =>
      firstReviewPresetEvidence({
        receipts: [entry(recorded)],
        admissions: [{ ...atCutoff, admittedAtMs: 101 }],
        publications: [],
        asOfMs: 100,
        deadlineMs: 0,
      }),
    ).toThrow('Invalid or conflicting admission binding');
  });

  it('ignores future publication retries for an admission already observed', () => {
    const item = result('case');
    const recorded = receipt(2, item);
    const admitted = admission(recorded, item, 100);
    const report = firstReviewPresetEvidence({
      receipts: [entry(recorded)],
      admissions: [admitted],
      publications: [
        publication(admitted, 'retry-one', 101),
        publication(admitted, 'retry-two', 150),
      ],
      asOfMs: 100,
      deadlineMs: 0,
    });
    expect(report.groups[0]?.firstReview).toEqual({
      sampleCount: 1,
      pending: 1,
      failed: 0,
      late: 0,
      durationsMs: [],
    });
  });

  it('keeps mixed preset groups separate and preserves the deadline boundary', () => {
    const itemA = result('shared');
    const itemB = result('shared');
    const a = receipt(3, itemA, 'preset-a');
    const b = receipt(4, itemB, 'preset-b');
    const admissionA = admission(a, itemA, 100);
    const admissionB = admission(b, itemB, 100);
    const report = firstReviewPresetEvidence({
      receipts: [entry(a), entry(b)],
      admissions: [admissionA, admissionB],
      publications: [publication(admissionA, 'at-deadline', 200)],
      asOfMs: 200,
      deadlineMs: 100,
    });
    const groupA = report.groups.find((group) => group.configuration.preset === 'preset-a');
    const groupB = report.groups.find((group) => group.configuration.preset === 'preset-b');
    expect(groupA?.firstReview).toEqual({
      sampleCount: 1,
      pending: 0,
      failed: 0,
      late: 0,
      durationsMs: [100],
    });
    expect(groupB?.firstReview).toEqual({
      sampleCount: 1,
      pending: 1,
      failed: 0,
      late: 0,
      durationsMs: [],
    });
  });
});
