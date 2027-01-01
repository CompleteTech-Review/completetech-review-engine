import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { presetQualityLeaveOnePrOut } from '../src/preset-quality-leave-one-pr-out.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const config: Config = {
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
function result(caseId: string, tp: number, fp: number, fn: number): EvaluationCaseResult {
  return {
    caseId,
    caseDigest: hash(caseId),
    headDigest: hash('head'),
    resultDigest: hash(`${caseId}-${tp}-${fp}-${fn}`),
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
  corpus = 'corpus',
): EvaluationReceipt {
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash(corpus),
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
      results: [...results].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
    replayed: false,
  };
}
const entry = (r: EvaluationReceipt) => ({ receipt: r, configuration: r.configuration as Config });
const mapping = (
  r: EvaluationReceipt,
  caseId: string,
  repository: string,
  pullRequestNumber: number,
) => ({
  evaluationRunId: r.runId,
  caseId,
  repository,
  pullRequestNumber,
  preset: config.preset,
});

describe('preset quality leave one PR out', () => {
  it('subtracts a large noisy PR across repeated runs by counts before recomputing pooled rates', () => {
    const a = receipt(1, [result('noise', 1, 99, 9), result('steady', 8, 2, 2)]);
    const b = receipt(2, [result('again', 2, 18, 8)]);
    const report = presetQualityLeaveOnePrOut({
      evaluations: [entry(a), entry(b)],
      mappings: [
        mapping(a, 'noise', 'Org/Repo', 41),
        mapping(a, 'steady', 'org/other', 5),
        mapping(b, 'again', 'org/repo', 41),
      ],
    });
    const group = report.groups[0]!;
    const removed = group.leaveOnePullRequestOut.find((row) => row.repository === 'org/repo')!;
    expect(removed.excluded).toEqual({
      completedCases: 2,
      truePositives: 3,
      falsePositives: 117,
      falseNegatives: 17,
    });
    expect(group.totals).toMatchObject({
      truePositives: 11,
      falsePositives: 119,
      falseNegatives: 19,
      precision: 11 / 130,
      recall: 11 / 30,
    });
    expect(removed.remaining).toMatchObject({
      completedCases: 1,
      truePositives: 8,
      falsePositives: 2,
      falseNegatives: 2,
      precision: 0.8,
      recall: 0.8,
    });
    expect(removed.precisionShift).toBeCloseTo(0.8 - 11 / 130);
    expect(removed.recallShift).toBeCloseTo(0.8 - 11 / 30);
  });

  it('keeps identical PR numbers in different repositories separate', () => {
    const r = receipt(3, [result('one', 1, 1, 0), result('two', 0, 3, 2)]);
    const rows = presetQualityLeaveOnePrOut({
      evaluations: [entry(r)],
      mappings: [mapping(r, 'one', 'org/one', 7), mapping(r, 'two', 'org/two', 7)],
    }).groups[0]!.leaveOnePullRequestOut;
    expect(
      rows.map(({ repository, pullRequestNumber }) => [repository, pullRequestNumber]),
    ).toEqual([
      ['org/one', 7],
      ['org/two', 7],
    ]);
    expect(rows[0]?.remaining).toMatchObject({
      truePositives: 0,
      falsePositives: 3,
      falseNegatives: 2,
      precision: 0,
      recall: 0,
    });
  });

  it('retains unmapped counts and returns null rates and shifts for sparse denominators', () => {
    const r = receipt(4, [result('mapped', 0, 0, 0), result('open', 0, 2, 0)]);
    const group = presetQualityLeaveOnePrOut({
      evaluations: [entry(r)],
      mappings: [mapping(r, 'mapped', 'org/repo', 1)],
    }).groups[0]!;
    expect(group.unmapped).toEqual({
      completedCases: 1,
      truePositives: 0,
      falsePositives: 2,
      falseNegatives: 0,
    });
    expect(group.totals).toMatchObject({ precision: 0, recall: null });
    expect(group.leaveOnePullRequestOut[0]).toMatchObject({
      remaining: { precision: 0, recall: null },
      precisionShift: 0,
      recallShift: null,
    });
  });

  it('returns null shifts when removing the sole PR makes a ratio undefined', () => {
    const r = receipt(5, [result('only', 1, 2, 3)]);
    const row = presetQualityLeaveOnePrOut({
      evaluations: [entry(r)],
      mappings: [mapping(r, 'only', 'org/repo', 1)],
    }).groups[0]!.leaveOnePullRequestOut[0]!;
    expect(row.remaining).toMatchObject({
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      precision: null,
      recall: null,
    });
    expect(row.precisionShift).toBeNull();
    expect(row.recallShift).toBeNull();
  });

  it('is deterministic when input evaluations and mappings are reversed', () => {
    const a = receipt(6, [result('a', 2, 1, 4)]);
    const b = receipt(7, [result('b', 1, 3, 0)]);
    const input = {
      evaluations: [entry(a), entry(b)],
      mappings: [mapping(a, 'a', 'org/z', 2), mapping(b, 'b', 'org/a', 1)],
    };
    expect(presetQualityLeaveOnePrOut(input)).toEqual(
      presetQualityLeaveOnePrOut({
        evaluations: [...input.evaluations].reverse(),
        mappings: [...input.mappings].reverse(),
      }),
    );
  });
});
