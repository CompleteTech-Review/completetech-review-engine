import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { regressionChangeCoverage } from '../src/regression-change-coverage.js';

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
function row(id: string, tp: number, fp: number, fn: number): EvaluationCaseResult {
  return {
    caseId: id,
    caseDigest: hash(id),
    headDigest: hash('head'),
    resultDigest: hash(`${id}-${tp}-${fp}-${fn}`),
    status: 'completed',
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    blockingTruePositives: tp,
    blockingFalsePositives: fp,
    expectedFindings: tp + fn,
    actualFindings: tp + fp,
    clean: tp + fn === 0,
    falseBlock: tp + fn === 0 && fp > 0,
    inlineComments: tp + fp,
    elapsedMs: 10,
    inputTokens: 2,
    outputTokens: 1,
  };
}
function receipt(id: string, rows: EvaluationCaseResult[], complete = true): EvaluationReceipt {
  const results = [...rows].sort((a, b) => a.caseId.localeCompare(b.caseId));
  const outcome = {
    status: complete ? ('completed' as const) : ('failed' as const),
    metrics: complete ? aggregateEvaluationScores(results) : null,
  };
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
    evidenceDigest: evaluationDocumentDigest({ outcome, results }),
    replayed: false,
  };
}
const side = (r: EvaluationReceipt) => ({ receipt: r, configuration });
const change = (identity: string, baseline: EvaluationReceipt, candidate: EvaluationReceipt) => ({
  identity,
  oldRevision: 'prompt@old',
  newRevision: 'prompt@new',
  baselineReceiptDigest: evaluationDocumentDigest(baseline),
  candidateReceiptDigest: evaluationDocumentDigest(candidate),
});
const pair = (
  c: ReturnType<typeof change>,
  baseline: EvaluationReceipt,
  candidate: EvaluationReceipt,
) => ({
  identity: c.identity,
  oldRevision: c.oldRevision,
  newRevision: c.newRevision,
  baselineReceiptDigest: c.baselineReceiptDigest,
  candidateReceiptDigest: c.candidateReceiptDigest,
  baseline: side(baseline),
  candidate: side(candidate),
});
const policy = { version: 1 as const, maxPrecisionDecline: 0.1 };

describe('regression change coverage', () => {
  it('requires a matching pair for every changed identity, including a missing second change', () => {
    const a0 = receipt('1', [row('case', 9, 1, 0)]),
      a1 = receipt('2', [row('case', 9, 1, 0)]);
    const b0 = receipt('3', [row('case', 9, 1, 0)]),
      b1 = receipt('4', [row('case', 9, 1, 0)]);
    const changes = [change('prompt/a', a0, a1), change('workflow/b', b0, b1)];
    const report = regressionChangeCoverage(changes, [pair(changes[0]!, a0, a1)], policy);
    expect(report.status).toBe('not_comparable');
    expect(report.missingChanges).toEqual(['workflow/b']);
  });

  it('surfaces a real regression and accepts the reporter exact tolerance boundary', () => {
    const baseline = receipt('1', [row('case', 9, 1, 0)]);
    const boundary = receipt('2', [row('case', 8, 2, 1)]);
    const decline = receipt('3', [row('case', 7, 3, 2)]);
    const entries = [
      change('at-boundary', baseline, boundary),
      change('declined', baseline, decline),
    ];
    const report = regressionChangeCoverage(
      entries,
      entries.map((c, i) => pair(c, baseline, i ? decline : boundary)),
      policy,
    );
    expect(report.status).toBe('regressed');
    expect(report.comparisons.map((item) => [item.identity, item.status])).toEqual([
      ['at-boundary', 'passed'],
      ['declined', 'regressed'],
    ]);
  });

  it('rejects incorrect digest or revision bindings, duplicate changes and unrelated candidates', () => {
    const baseline = receipt('1', [row('case', 9, 1, 0)]),
      candidate = receipt('2', [row('case', 9, 1, 0)]);
    const c = change('prompt/a', baseline, candidate),
      good = pair(c, baseline, candidate);
    expect(() =>
      regressionChangeCoverage([c], [{ ...good, candidateReceiptDigest: hash('wrong') }], policy),
    ).toThrow();
    expect(() =>
      regressionChangeCoverage([c], [{ ...good, newRevision: 'prompt@other' }], policy),
    ).toThrow();
    expect(() => regressionChangeCoverage([c, c], [good], policy)).toThrow();
    expect(() =>
      regressionChangeCoverage([c], [{ ...good, identity: 'elsewhere' }], policy),
    ).toThrow();
  });

  it('rejects incomplete receipts through the existing reporter', () => {
    const baseline = receipt('1', [row('case', 9, 1, 0)]),
      incomplete = receipt('2', [row('case', 9, 1, 0)], false);
    const c = change('prompt/a', baseline, incomplete);
    expect(regressionChangeCoverage([c], [pair(c, baseline, incomplete)], policy).status).toBe(
      'not_comparable',
    );
  });
});
