import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { groupedReceiptReport } from '../src/grouped-receipt-report.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const configuration: RecordedConfiguration = {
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
const completed = (caseId: string): EvaluationCaseResult => ({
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
  elapsedMs: 12,
  inputTokens: 2,
  outputTokens: 3,
});
const stopped = (caseId: string): EvaluationCaseResult => ({
  ...completed(caseId),
  resultDigest: null,
  status: 'not_run',
  truePositives: 0,
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: 0,
  blockingFalsePositives: 0,
  actualFindings: 0,
  falseBlock: false,
  inlineComments: 0,
  elapsedMs: 0,
  inputTokens: 0,
  outputTokens: 0,
});
function receipt(
  id: string,
  results: EvaluationCaseResult[],
  status: 'completed' | 'cancelled' = 'completed',
): EvaluationReceipt {
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(results) : null,
  } as const;
  const ordered = [...results].sort((a, b) =>
    a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
  );
  return {
    runId: `00000000-0000-4000-8000-${id.padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
    configurationDigest: evaluationDocumentDigest(configuration),
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results,
    evidenceDigest: evaluationDocumentDigest({ outcome, results: ordered }),
    replayed: false,
  };
}
const entry = (value: EvaluationReceipt) => ({ receipt: value, configuration });
function withResults(value: EvaluationReceipt, results: EvaluationCaseResult[]): EvaluationReceipt {
  const ordered = [...results].sort((a, b) =>
    a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
  );
  return {
    ...value,
    results,
    evidenceDigest: evaluationDocumentDigest({ outcome: value.outcome, results: ordered }),
  };
}

describe('recorded case validation in grouped receipts', () => {
  it('rejects malformed rows even when the receipt evidence digest is recomputed', () => {
    const valid = completed('case-a');
    const malformed: unknown[] = [
      { ...valid, caseId: 'bad/id' },
      { ...valid, caseDigest: 'not-a-digest' },
      { ...valid, headDigest: 'not-a-digest' },
      { ...valid, resultDigest: 'not-a-digest' },
      { ...valid, status: 'unknown' },
      { ...valid, truePositives: -1 },
      { ...valid, expectedFindings: 2 },
      { ...valid, clean: true },
      { ...valid, falseBlock: true },
      { ...valid, inlineComments: 2 },
      { ...valid, extra: 'field' },
    ];
    const source = receipt('1', [valid]);
    for (const row of malformed) {
      expect(() =>
        groupedReceiptReport([entry(withResults(source, [row as EvaluationCaseResult]))]),
      ).toThrow();
    }
  });

  it('accepts persisted stopped-run not_run rows and rejects nonzero stopped usage', () => {
    const cancelled = receipt('2', [stopped('case-a')], 'cancelled');
    expect(groupedReceiptReport([entry(cancelled)]).groups[0]).toMatchObject({
      completedRuns: 0,
      incompleteRuns: [{ runId: cancelled.runId, status: 'cancelled' }],
    });
    const malformed = withResults(cancelled, [{ ...stopped('case-a'), inputTokens: 1 }]);
    expect(() => groupedReceiptReport([entry(malformed)])).toThrow();
  });

  it('validates before grouping while preserving replay order and completed group totals', () => {
    const a = receipt('3', [completed('case-a')]);
    const b = receipt('4', [completed('case-b')]);
    const incomplete = receipt('5', [stopped('case-c')], 'cancelled');
    const inputs = [entry(a), entry(b), entry(incomplete), entry({ ...a, replayed: true })];
    const report = groupedReceiptReport(inputs);
    expect(JSON.stringify(groupedReceiptReport([...inputs].reverse()))).toBe(
      JSON.stringify(report),
    );
    expect(report.groups[0]).toMatchObject({
      completedRuns: 2,
      completedCases: 2,
      incompleteRuns: [{ runId: incomplete.runId, status: 'cancelled' }],
      metrics: { truePositives: 2, falsePositives: 0, falseNegatives: 0 },
    });
  });
});
