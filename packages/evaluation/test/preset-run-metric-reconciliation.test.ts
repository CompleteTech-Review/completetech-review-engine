import { describe, expect, it, vi } from 'vitest';
import { evaluationDocumentDigest as digest, type EvaluationCaseResult } from '@ctr/db';
import { groupedReceiptReport, type GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { presetRunMetricReconciliation } from '../src/preset-run-metric-reconciliation.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

const standard: GroupedReceiptInput['configuration'] = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'recorded-model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};

function result(caseId: string, tp: number, fp: number, missed = 0): EvaluationCaseResult {
  const clean = tp + missed === 0;
  return {
    caseId,
    caseDigest: digest(caseId),
    headDigest: digest('head'),
    resultDigest: digest([caseId, tp, fp, missed]),
    status: 'completed',
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: missed,
    blockingTruePositives: tp,
    blockingFalsePositives: fp,
    actualFindings: tp + fp,
    expectedFindings: tp + missed,
    clean,
    falseBlock: clean && fp > 0,
    inlineComments: 0,
    elapsedMs: 10,
    inputTokens: 2,
    outputTokens: 1,
  };
}

function run(
  id: number,
  results: EvaluationCaseResult[],
  configuration = standard,
  status: 'completed' | 'failed' | 'timed_out' = 'completed',
): GroupedReceiptInput {
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(results) : null,
  };
  return {
    configuration,
    receipt: {
      runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
      corpusDigest: digest('corpus'),
      configuration,
      configurationDigest: digest(configuration),
      runtimeProvenance: {
        runnerVersion: 'ctr-eval/recorded-reference-v1',
        nodeVersion: 'v24',
        executableDigest: digest('runner'),
      },
      baselineRunId: null,
      epoch: '1',
      outcome,
      results,
      evidenceDigest: digest({
        outcome,
        results: results.toSorted((a, b) => a.caseId.localeCompare(b.caseId)),
      }),
      replayed: false,
    },
  };
}

function replay({ receipt, configuration }: GroupedReceiptInput): GroupedReceiptInput {
  return {
    configuration,
    receipt: { ...receipt, replayed: true, results: receipt.results.toReversed() },
  };
}

describe('preset run metric reconciliation', () => {
  it('matches regrouping after removing every copy of each completed run', () => {
    const blockers = run(1, [result('caught', 3, 0), result('clean', 0, 2)]);
    const advisory = run(
      2,
      [
        { ...result('clean', 0, 1), blockingFalsePositives: 0, falseBlock: false },
        result('quiet', 0, 0),
      ],
      { ...standard, perCaseTimeoutMs: 500 },
    );
    const missed = run(3, [result('missed', 0, 0, 1)]);
    const failed = run(4, [result('clean', 0, 1)], standard, 'failed');
    const v2 = { ...standard, presetVersion: '2' };
    const caught = run(5, [result('caught', 2, 0)], v2);
    const falseBlock = run(6, [result('clean', 0, 1)], v2);
    const noisy = run(7, [result('missed', 0, 3, 1)], v2);
    const inputs = [
      noisy,
      falseBlock,
      replay(blockers),
      missed,
      failed,
      caught,
      advisory,
      blockers,
      replay(failed),
    ];
    const original = structuredClone(inputs);
    const report = presetRunMetricReconciliation(inputs);
    expect(inputs).toEqual(original);
    expect(presetRunMetricReconciliation(inputs.toReversed())).toEqual(report);
    expect(report.groups.map(({ runs: _runs, ...group }) => group)).toEqual(
      groupedReceiptReport(inputs).groups,
    );

    const [first, second] = report.groups;
    expect(report.groups).toHaveLength(2);
    expect(first).toMatchObject({
      completedRuns: 3,
      completedCases: 5,
      incompleteRuns: [{ runId: failed.receipt.runId, status: 'failed' }],
      metrics: { blockingPrecision: 3 / 5, falseBlockRate: 1 / 3 },
      runs: [
        {
          runId: blockers.receipt.runId,
          completedCases: 2,
          blockingTruePositives: 3,
          blockingFalsePositives: 2,
          cleanCases: 1,
          falseBlocks: 1,
          withoutRun: { blockingPrecision: null, falseBlockRate: 0 },
        },
        {
          runId: advisory.receipt.runId,
          configurationDigest: advisory.receipt.configurationDigest,
          blockingFalsePositives: 0,
          cleanCases: 2,
          withoutRun: { blockingPrecision: 3 / 5, falseBlockRate: 1 },
        },
        {
          runId: missed.receipt.runId,
          cleanCases: 0,
          withoutRun: { blockingPrecision: 3 / 5, falseBlockRate: 1 / 3 },
        },
      ],
    });
    expect(second).toMatchObject({
      configuration: v2,
      metrics: { blockingPrecision: 2 / 6, falseBlockRate: 1 },
      runs: [
        { runId: caught.receipt.runId, withoutRun: { blockingPrecision: 0, falseBlockRate: 1 } },
        {
          runId: falseBlock.receipt.runId,
          withoutRun: { blockingPrecision: 2 / 5, falseBlockRate: null },
        },
        { runId: noisy.receipt.runId, withoutRun: { blockingPrecision: 2 / 3, falseBlockRate: 1 } },
      ],
    });

    for (const group of report.groups) {
      for (const row of group.runs) {
        const remaining = inputs.filter(({ receipt }) => receipt.runId !== row.runId);
        const regrouped = groupedReceiptReport(remaining).groups.find(
          (other) => other.configuration.presetVersion === group.configuration.presetVersion,
        );
        expect(row.withoutRun).toEqual({
          blockingTruePositives: regrouped?.metrics?.blockingTruePositives,
          blockingFalsePositives: regrouped?.metrics?.blockingFalsePositives,
          cleanCases: regrouped?.metrics?.cleanCases,
          falseBlocks: regrouped?.metrics?.falseBlocks,
          blockingPrecision: regrouped?.metrics?.blockingPrecision,
          falseBlockRate: regrouped?.metrics?.falseBlockRate,
        });
        const source = inputs.find(({ receipt }) => receipt.runId === row.runId)!;
        const { blockingTruePositives, blockingFalsePositives, cleanCases, falseBlocks } =
          source.receipt.outcome.metrics!;
        expect(row).toMatchObject({
          blockingTruePositives,
          blockingFalsePositives,
          cleanCases,
          falseBlocks,
        });
      }
    }
  });

  it('isolates corpora with the same configuration and retains incomplete-only groups', () => {
    const only = run(1, [result('caught', 1, 0)]);
    const timeout = run(2, [], standard, 'timed_out');
    const other = { ...timeout, receipt: { ...timeout.receipt, corpusDigest: digest('other') } };
    const { groups } = presetRunMetricReconciliation([only, other]);
    expect(groups).toHaveLength(2);
    expect(groups.find((g) => g.corpusDigest === only.receipt.corpusDigest)?.runs).toEqual([
      {
        runId: only.receipt.runId,
        configurationDigest: only.receipt.configurationDigest,
        completedCases: 1,
        blockingTruePositives: 1,
        blockingFalsePositives: 0,
        cleanCases: 0,
        falseBlocks: 0,
        withoutRun: {
          blockingTruePositives: 0,
          blockingFalsePositives: 0,
          cleanCases: 0,
          falseBlocks: 0,
          blockingPrecision: null,
          falseBlockRate: null,
        },
      },
    ]);
    expect(groups.find((g) => g.corpusDigest === other.receipt.corpusDigest)).toMatchObject({
      metrics: null,
      incompleteRuns: [{ runId: other.receipt.runId, status: 'timed_out' }],
      runs: [],
    });
    expect(presetRunMetricReconciliation([])).toEqual({ version: 1, groups: [] });
  });

  it('validates all receipts before deduplicating runs or using their metrics', () => {
    const input = run(1, [result('caught', 1, 0)]);
    const { receipt } = input;
    const conflict = run(1, [result('clean', 0, 1)]);
    expect(() => presetRunMetricReconciliation([input, conflict])).toThrow('Conflicting receipts');
    expect(() =>
      presetRunMetricReconciliation([
        input,
        { ...input, configuration: { ...standard, modelVersion: '2' } },
      ]),
    ).toThrow('Invalid receipt binding');
    expect(() =>
      presetRunMetricReconciliation([
        input,
        { ...input, receipt: { ...receipt, evidenceDigest: digest('wrong') } },
      ]),
    ).toThrow('Invalid receipt evidence');
    const outcome = {
      ...receipt.outcome,
      metrics: { ...receipt.outcome.metrics!, falseBlocks: 1 },
    };
    const forged = {
      ...receipt,
      outcome,
      evidenceDigest: digest({ outcome, results: receipt.results }),
    };
    expect(() => presetRunMetricReconciliation([{ ...input, receipt: forged }])).toThrow(
      'Invalid receipt metrics',
    );
  });

  it('rejects changing array entries without invoking their getters', () => {
    const get = vi.fn(() => run(1, [result('caught', 1, 0)]));
    const inputs: GroupedReceiptInput[] = [];
    Object.defineProperty(inputs, '0', { enumerable: true, get });
    expect(() => presetRunMetricReconciliation(inputs)).toThrow();
    expect(get).not.toHaveBeenCalled();
  });
});
