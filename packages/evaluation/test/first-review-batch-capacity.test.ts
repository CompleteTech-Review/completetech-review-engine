import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { firstReviewPresetEvidence } from '../src/first-review-preset-evidence.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';

const digest = (value: unknown) => evaluationDocumentDigest(value);
const config = (preset: string) => ({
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
  caseDigest: digest(`case:${caseId}`),
  headDigest: digest('head'),
  resultDigest: digest(`result:${caseId}`),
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
  elapsedMs: 1,
  inputTokens: 0,
  outputTokens: 0,
});
function makeReceipt(id: number, preset: string): EvaluationReceipt {
  const configuration = config(preset);
  const results = [result('shared-case')];
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: digest('capacity-corpus'),
    configurationDigest: digest(configuration),
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: digest('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results,
    evidenceDigest: digest({ outcome, results }),
    replayed: false,
  };
}

describe('first review batch capacity', () => {
  it('accepts a multi-run report above the document limit and preserves grouping and receipt semantics', () => {
    const receipts = Array.from({ length: 360 }, (_, index) => {
      const preset = index % 2 === 0 ? 'preset-a' : 'preset-b';
      const receipt = makeReceipt(index + 1, preset);
      return { receipt, configuration: receipt.configuration } as GroupedReceiptInput;
    });
    const admissions = receipts.flatMap(({ receipt }, index) =>
      index === 1
        ? []
        : [
            {
              runId: receipt.runId,
              caseId: 'shared-case',
              corpusDigest: receipt.corpusDigest,
              configurationDigest: receipt.configurationDigest,
              headDigest: receipt.results[0]!.headDigest,
              admittedAtMs: 100,
              failedAtMs: null,
            },
          ],
    );
    const first = admissions[0]!;
    const latePublication = {
      runId: first.runId,
      caseId: first.caseId,
      corpusDigest: first.corpusDigest,
      configurationDigest: first.configurationDigest,
      headDigest: first.headDigest,
      receiptId: 'published-late',
      publishedAtMs: 500,
      verified: true as const,
    };
    const input = {
      receipts,
      admissions,
      publications: [latePublication, latePublication],
      asOfMs: 1000,
      deadlineMs: 100,
    };
    expect(Buffer.byteLength(JSON.stringify(input))).toBeGreaterThan(131072);

    const report = firstReviewPresetEvidence(input);
    const presetA = report.groups.find((group) => group.configuration.preset === 'preset-a')!;
    const presetB = report.groups.find((group) => group.configuration.preset === 'preset-b')!;
    expect(presetA.completedRuns).toBe(180);
    expect(presetB.completedRuns).toBe(180);
    expect(presetA.missingAdmissionCount).toBe(0);
    expect(presetB.missingAdmissionCount).toBe(1);
    expect(presetA.firstReview).toEqual({
      sampleCount: 180,
      pending: 179,
      failed: 0,
      late: 180,
      durationsMs: [400],
    });
    expect(presetB.firstReview.sampleCount).toBe(179);
  });

  it('rejects malformed container and observation rows as a whole report', () => {
    const malformedAdmission = Object.defineProperty(
      {
        runId: 'run',
        caseId: 'case',
        corpusDigest: 'digest',
        configurationDigest: 'digest',
        headDigest: 'digest',
        failedAtMs: null,
      },
      'admittedAtMs',
      { enumerable: true, get: () => 1 },
    );
    const base = { receipts: [], admissions: [], publications: [], asOfMs: 1, deadlineMs: 1 };
    expect(() =>
      firstReviewPresetEvidence({ ...base, admissions: [malformedAdmission] } as never),
    ).toThrow();
    expect(() => firstReviewPresetEvidence({ ...base, admissions: [null] } as never)).toThrow();
    const sparse: unknown[] = [];
    sparse.length = 1;
    expect(() => firstReviewPresetEvidence({ ...base, publications: sparse } as never)).toThrow();
    expect(() =>
      firstReviewPresetEvidence({ ...base, publications: [() => 1] } as never),
    ).toThrow();
    expect(() =>
      firstReviewPresetEvidence(
        Object.defineProperty({ ...base }, 'asOfMs', {
          enumerable: true,
          get: () => 1,
        }) as never,
      ),
    ).toThrow();
  });
});
