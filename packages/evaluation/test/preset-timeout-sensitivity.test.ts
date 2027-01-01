import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
  type EvaluationConfiguration,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { groupedReceiptReport } from '../src/grouped-receipt-report.js';
import { presetTimeoutSensitivity } from '../src/preset-timeout-sensitivity.js';

type Configuration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (s: string) => evaluationDocumentDigest(s);
const config: Configuration = {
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
    inlineComments: tp + fp,
    elapsedMs: 10,
    inputTokens: 2,
    outputTokens: 1,
  };
}
function receipt(
  id: number,
  results: EvaluationCaseResult[],
  c: Configuration,
  status: 'completed' | 'failed' | 'timed_out' | 'cancelled' | 'incomplete' = 'completed',
): EvaluationReceipt {
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(results) : null,
  };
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
const entry = (r: EvaluationReceipt, c: Configuration) => ({ receipt: r, configuration: c });

describe('preset timeout sensitivity', () => {
  it('breaks pooled groups down by validated configuration digest and reconstructs pooled counts', () => {
    const short = { ...config, perCaseTimeoutMs: 500, totalTimeoutMs: 2500 };
    const long = { ...config, perCaseTimeoutMs: 2000, totalTimeoutMs: 10000 };
    const timeoutOnly = { ...config, perCaseTimeoutMs: 3000, totalTimeoutMs: 15000 };
    const inputs = [
      entry(receipt(1, [result('a', 1, 0, 0)], short), short),
      entry(receipt(2, [result('b', 0, 2, 1), result('c', 1, 0, 0)], long), long),
      entry(receipt(3, [result('d', 0, 0, 0)], short, 'failed'), short),
      entry(receipt(4, [result('e', 1, 1, 0)], timeoutOnly, 'timed_out'), timeoutOnly),
    ];
    const report = presetTimeoutSensitivity(inputs);
    const shuffled = presetTimeoutSensitivity([inputs[3]!, inputs[2]!, inputs[1]!, inputs[0]!]);
    expect(shuffled).toEqual(report);
    expect(report.groups).toHaveLength(1);
    const digests = report.groups[0]!.byConfigurationDigest;
    expect(digests.map((x) => x.configurationDigest)).toEqual(
      [long, short, timeoutOnly].map(evaluationDocumentDigest).sort(),
    );
    const shortStats = digests.find(
      (x) => x.configurationDigest === evaluationDocumentDigest(short),
    )!;
    const longStats = digests.find(
      (x) => x.configurationDigest === evaluationDocumentDigest(long),
    )!;
    expect(shortStats).toMatchObject({
      configuration: short,
      completedRuns: 1,
      completedCases: 1,
      incompleteOutcomeCounts: { failed: 1, cancelled: 0, timed_out: 0, incomplete: 0 },
      measures: {
        truePositives: 1,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
        blockingTruePositives: 1,
        blockingFalsePositives: 0,
        blockingPrecision: 1,
        cleanCases: 0,
        falseBlocks: 0,
        falseBlockRate: null,
        inlineComments: 1,
      },
    });
    expect(longStats).toMatchObject({
      completedRuns: 1,
      completedCases: 2,
      incompleteOutcomeCounts: { failed: 0, cancelled: 0, timed_out: 0, incomplete: 0 },
      measures: { truePositives: 1, falsePositives: 2, falseNegatives: 1, inlineComments: 3 },
    });
    const timeoutStats = digests.find(
      (x) => x.configurationDigest === evaluationDocumentDigest(timeoutOnly),
    )!;
    expect(timeoutStats).toMatchObject({
      completedRuns: 0,
      completedCases: 0,
      incompleteOutcomeCounts: { failed: 0, cancelled: 0, timed_out: 1, incomplete: 0 },
      measures: {
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        precision: null,
        recall: null,
        blockingTruePositives: 0,
        blockingFalsePositives: 0,
        blockingPrecision: null,
        cleanCases: 0,
        falseBlocks: 0,
        falseBlockRate: null,
        inlineComments: 0,
      },
    });
    const pooled = groupedReceiptReport(inputs).groups[0]!;
    for (const key of [
      'truePositives',
      'falsePositives',
      'falseNegatives',
      'blockingTruePositives',
      'blockingFalsePositives',
      'cleanCases',
      'falseBlocks',
    ] as const) {
      expect(digests.reduce((sum, group) => sum + group.measures[key], 0)).toBe(
        pooled.metrics![key],
      );
    }
    expect(digests.reduce((sum, group) => sum + group.measures.inlineComments, 0)).toBe(4);
    expect(digests.reduce((sum, group) => sum + group.completedCases, 0)).toBe(
      pooled.completedCases,
    );
  });

  it('deduplicates exact replay and rejects conflicting run identity', () => {
    const r = receipt(8, [result('a', 1, 0, 0)], config);
    expect(
      presetTimeoutSensitivity([entry(r, config), entry({ ...r, replayed: true }, config)])
        .groups[0]!.byConfigurationDigest[0]!.completedRuns,
    ).toBe(1);
    expect(() =>
      presetTimeoutSensitivity([
        entry(r, config),
        entry(receipt(8, [result('a', 0, 1, 1)], config), config),
      ]),
    ).toThrow('Conflicting receipts');
  });
});
