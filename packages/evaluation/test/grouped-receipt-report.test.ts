import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
  type EvaluationConfiguration,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';

type RecordedEvaluationConfiguration = Extract<
  EvaluationConfiguration,
  { mode: 'recorded-reference-v1' }
>;
import { groupedReceiptReport } from '../src/grouped-receipt-report.js';

const hash = (s: string) => evaluationDocumentDigest(s);
const config: RecordedEvaluationConfiguration = {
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
function result(id: string, tp: number, fp: number, fn: number): EvaluationCaseResult {
  return {
    caseId: id,
    caseDigest: hash(id),
    headDigest: hash('head'),
    resultDigest: hash('result'),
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
    inlineComments: fp + tp,
    elapsedMs: 10,
    inputTokens: 2,
    outputTokens: 1,
  };
}
function receipt(
  id: string,
  results: EvaluationCaseResult[],
  configuration = config,
  completed = true,
): EvaluationReceipt {
  const outcome = {
    status: completed ? ('completed' as const) : ('failed' as const),
    metrics: completed ? aggregateEvaluationScores(results) : null,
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
    evidenceDigest: evaluationDocumentDigest({
      outcome,
      results: [...results].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
    replayed: false,
  };
}
const entry = (r: EvaluationReceipt, configuration = config) => ({ receipt: r, configuration });

describe('grouped receipt report', () => {
  it('groups pinned versions and computes ratios from retained counts, not run averages', () => {
    const v2 = { ...config, presetVersion: '2', modelVersion: '2' };
    const a = receipt('1', [result('a', 1, 0, 0)]);
    const b = receipt('2', [result('a', 0, 3, 1), result('b', 0, 1, 0)]);
    const c = receipt('3', [result('a', 1, 0, 0)], v2);
    const report = groupedReceiptReport([entry(a), entry(b), entry(c, v2)]);
    expect(report.groups).toHaveLength(2);
    expect(report.groups[0]).toMatchObject({
      configuration: config,
      completedRuns: 2,
      completedCases: 3,
      metrics: {
        truePositives: 1,
        falsePositives: 4,
        falseNegatives: 1,
        precision: 0.2,
        recall: 0.5,
        blockingPrecision: 0.2,
        cleanCases: 1,
        falseBlocks: 1,
        falseBlockRate: 1,
        inlineCommentsPerPr: 5 / 3,
      },
      timeToFirstReview: null,
      timeToFirstReviewStatus: 'not_measured',
      costPerPr: null,
      costPerPrStatus: 'not_measured',
    });
    expect(report.groups[1]?.configuration.presetVersion).toBe('2');
  });
  it('deduplicates replays and separates incomplete runs', () => {
    const a = receipt('1', [result('a', 1, 0, 0)]);
    const failed = receipt('2', [result('a', 1, 0, 0)], config, false);
    expect(
      groupedReceiptReport([entry(a), entry({ ...a, replayed: true }), entry(failed)]),
    ).toMatchObject({
      groups: [
        {
          completedRuns: 1,
          completedCases: 1,
          incompleteRuns: [{ runId: failed.runId, status: 'failed' }],
        },
      ],
    });
  });
  it('serializes the same weighted report for every order of timeout variants and replay receipts', () => {
    const shortBudget = { ...config, perCaseTimeoutMs: 500, totalTimeoutMs: 2500 };
    const longBudget = { ...config, perCaseTimeoutMs: 2000, totalTimeoutMs: 10000 };
    const completedA = receipt('11', [result('a', 1, 0, 0)], shortBudget);
    const completedB = receipt('12', [result('b', 0, 2, 1), result('c', 1, 0, 0)], longBudget);
    const incomplete = receipt('13', [result('d', 1, 0, 0)], shortBudget, false);
    const replay = { ...completedB, replayed: true };
    const inputs = [
      entry(completedA, shortBudget),
      entry(completedB, longBudget),
      entry(incomplete, shortBudget),
      entry(replay, longBudget),
    ];
    const report = groupedReceiptReport(inputs);
    const reversed = groupedReceiptReport([...inputs].reverse());
    const shuffled = groupedReceiptReport([inputs[2]!, inputs[1]!, inputs[0]!, inputs[3]!]);
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(report));
    expect(JSON.stringify(shuffled)).toBe(JSON.stringify(report));

    const digests = [
      evaluationDocumentDigest(shortBudget),
      evaluationDocumentDigest(longBudget),
    ].sort();
    expect(report.groups[0]).toMatchObject({
      configuration:
        digests[0] === evaluationDocumentDigest(shortBudget) ? shortBudget : longBudget,
      configurationDigests: digests,
      completedRuns: 2,
      completedCases: 3,
      incompleteRuns: [{ runId: incomplete.runId, status: 'failed' }],
      metrics: {
        truePositives: 2,
        falsePositives: 2,
        falseNegatives: 1,
        inlineCommentsPerPr: 4 / 3,
      },
      timeToFirstReview: null,
      timeToFirstReviewStatus: 'not_measured',
      costPerPr: null,
      costPerPrStatus: 'not_measured',
    });
  });
  it('refuses non-string reference dimensions even when digests match', () => {
    const referenceKeys = [
      'agent',
      'agentVersion',
      'preset',
      'presetVersion',
      'model',
      'modelVersion',
    ] as const;
    const invalidValues: readonly unknown[] = [1, true, ['v1']];

    for (const key of referenceKeys) {
      for (const value of invalidValues) {
        const malformed = {
          ...config,
          [key]: value,
        } as unknown as RecordedEvaluationConfiguration;
        const r = receipt('20', [result('a', 1, 0, 0)], malformed);
        expect(() => groupedReceiptReport([entry(r, malformed)])).toThrow(
          'Invalid receipt binding',
        );
      }
    }
  });
  it('accepts numeric-looking string reference dimensions and keeps replay deduplication and weighted counts stable', () => {
    const numericStrings: RecordedEvaluationConfiguration = {
      ...config,
      agent: '101',
      agentVersion: '1',
      preset: '202',
      presetVersion: '2',
      model: '303',
      modelVersion: '3',
    };
    const first = receipt('21', [result('a', 1, 0, 0)], numericStrings);
    const second = receipt('22', [result('a', 0, 3, 1), result('b', 0, 1, 0)], numericStrings);
    const replay = { ...second, replayed: true };
    const report = groupedReceiptReport([
      entry(first, numericStrings),
      entry(second, numericStrings),
      entry(replay, numericStrings),
    ]);
    expect(report.groups).toHaveLength(1);
    expect(report.groups[0]).toMatchObject({
      configuration: numericStrings,
      completedRuns: 2,
      completedCases: 3,
      metrics: {
        truePositives: 1,
        falsePositives: 4,
        falseNegatives: 1,
        precision: 0.2,
        recall: 0.5,
        blockingPrecision: 0.2,
        cleanCases: 1,
        falseBlocks: 1,
        falseBlockRate: 1,
        inlineCommentsPerPr: 5 / 3,
      },
    });
  });
  it('refuses configuration mismatches and conflicting receipts for one run', () => {
    const a = receipt('1', [result('a', 1, 0, 0)]);
    expect(() => groupedReceiptReport([entry(a, { ...config, presetVersion: '2' })])).toThrow();
    expect(() =>
      groupedReceiptReport([entry(a), entry(receipt('1', [result('a', 0, 1, 1)]))]),
    ).toThrow();
    expect(() => groupedReceiptReport([entry({ ...a, evidenceDigest: hash('wrong') })])).toThrow();
    expect(() =>
      groupedReceiptReport([
        entry({
          ...a,
          outcome: { ...a.outcome, metrics: { ...a.outcome.metrics!, precision: 0 } },
        }),
      ]),
    ).toThrow();
  });
});
