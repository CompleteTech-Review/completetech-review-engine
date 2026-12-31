import { evaluationDocumentDigest, type EvaluationCaseResult } from '@ctr/db';
import { describe, expect, it } from 'vitest';
import { groupedReceiptReport, type GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { presetPrRateDenominatorsReport } from '../src/preset-pr-rate-denominators.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

function result(caseId: string, tp: number, fp: number, fn: number): EvaluationCaseResult {
  return {
    caseId,
    caseDigest: evaluationDocumentDigest(caseId),
    headDigest: evaluationDocumentDigest('head'),
    resultDigest: evaluationDocumentDigest([caseId, tp, fp, fn]),
    status: 'completed',
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    expectedFindings: tp + fn,
    actualFindings: tp + fp,
    blockingTruePositives: 0,
    blockingFalsePositives: 0,
    clean: tp + fn === 0,
    falseBlock: false,
    inlineComments: 0,
    elapsedMs: 1,
    inputTokens: 0,
    outputTokens: 0,
  };
}

function run(
  id: number,
  cases: EvaluationCaseResult[],
  presetVersion = '1',
  status: 'completed' | 'failed' = 'completed',
): GroupedReceiptInput {
  const configuration: GroupedReceiptInput['configuration'] = {
    mode: 'recorded-reference-v1',
    agent: 'reviewer',
    agentVersion: '1',
    preset: 'standard',
    presetVersion,
    model: 'model',
    modelVersion: '1',
    perCaseTimeoutMs: 1000,
    totalTimeoutMs: 5000,
  };
  const results = cases.toSorted((a, b) => (a.caseId < b.caseId ? -1 : 1));
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(results) : null,
  };
  return {
    configuration,
    receipt: {
      runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
      corpusDigest: evaluationDocumentDigest('corpus'),
      configurationDigest: evaluationDocumentDigest(configuration),
      configuration,
      runtimeProvenance: {
        runnerVersion: 'ctr-eval/recorded-reference-v1',
        nodeVersion: 'v24',
        executableDigest: evaluationDocumentDigest('runner'),
      },
      baselineRunId: null,
      epoch: '1',
      outcome,
      results,
      evidenceDigest: evaluationDocumentDigest({ outcome, results }),
      replayed: false,
    },
  };
}

const mapping = (
  evaluation: GroupedReceiptInput,
  caseId: string,
  pullRequestNumber: number,
  repository = 'org/repo',
) => ({
  evaluationRunId: evaluation.receipt.runId,
  caseId,
  preset: evaluation.configuration.preset,
  repository,
  pullRequestNumber,
});

describe('preset PR rate denominators', () => {
  it('classifies whole PRs and pools uneven finding counts including unmapped evidence', () => {
    const evaluation = run(1, [
      result('miss', 0, 0, 3),
      result('extra', 0, 2, 0),
      result('quiet', 0, 0, 0),
      result('split-miss', 0, 0, 1),
      result('split-extra', 0, 4, 0),
      result('caught', 2, 0, 0),
      result('unmapped', 1, 2, 3),
    ]);
    const evaluations = [evaluation];
    const mappings = [
      mapping(evaluation, 'miss', 1),
      mapping(evaluation, 'extra', 2),
      mapping(evaluation, 'quiet', 3),
      mapping(evaluation, 'split-miss', 4),
      mapping(evaluation, 'split-extra', 4, ' ORG/Repo '),
      mapping(evaluation, 'caught', 5),
    ];
    const group = presetPrRateDenominatorsReport({ evaluations, mappings }).groups[0]!;
    expect(group.buckets).toEqual({
      expectedOnly: {
        pullRequests: 1,
        completedCases: 1,
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 3,
        precisionDenominator: 0,
        recallDenominator: 3,
        precision: null,
        recall: 0,
      },
      predictedOnly: {
        pullRequests: 1,
        completedCases: 1,
        truePositives: 0,
        falsePositives: 2,
        falseNegatives: 0,
        precisionDenominator: 2,
        recallDenominator: 0,
        precision: 0,
        recall: null,
      },
      neither: {
        pullRequests: 1,
        completedCases: 1,
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: 0,
        recallDenominator: 0,
        precision: null,
        recall: null,
      },
      both: {
        pullRequests: 2,
        completedCases: 3,
        truePositives: 2,
        falsePositives: 4,
        falseNegatives: 1,
        precisionDenominator: 6,
        recallDenominator: 3,
        precision: 2 / 6,
        recall: 2 / 3,
      },
    });
    expect(group.unmapped).toEqual({
      completedCases: 1,
      truePositives: 1,
      falsePositives: 2,
      falseNegatives: 3,
    });

    const grouped = groupedReceiptReport(evaluations).groups[0]!;
    const contributions = [...Object.values(group.buckets), group.unmapped];
    const sum = (key: keyof typeof group.unmapped) =>
      contributions.reduce((total, row) => total + row[key], 0);
    const tp = sum('truePositives');
    const fp = sum('falsePositives');
    const fn = sum('falseNegatives');
    expect(sum('completedCases')).toBe(grouped.completedCases);
    expect(grouped.metrics).toMatchObject({
      truePositives: tp,
      falsePositives: fp,
      falseNegatives: fn,
      precision: tp / (tp + fp),
      recall: tp / (tp + fn),
    });
    expect(group.metrics).toEqual(grouped.metrics);
  });

  it('keeps repeated numbers distinct across repositories and runs while counting a replay once', () => {
    const first = run(1, [result('a', 0, 1, 0), result('b', 0, 0, 2)]);
    const second = run(2, [result('a', 0, 0, 4)]);
    const evaluations = [
      first,
      second,
      { ...first, receipt: { ...first.receipt, replayed: true } },
    ];
    const mappings = [
      mapping(first, 'a', 7),
      mapping(first, 'b', 7, 'org/other'),
      mapping(second, 'a', 7),
    ];
    const report = presetPrRateDenominatorsReport({ evaluations, mappings });
    expect(report.groups[0]).toMatchObject({
      completedRuns: 2,
      completedCases: 3,
      buckets: {
        predictedOnly: { pullRequests: 1, falsePositives: 1 },
        expectedOnly: { pullRequests: 2, falseNegatives: 6 },
        both: { pullRequests: 0, precision: null, recall: null },
        neither: { pullRequests: 0 },
      },
      metrics: { precision: 0, recall: 0 },
      unmapped: { completedCases: 0 },
    });
    expect(
      presetPrRateDenominatorsReport({
        evaluations: evaluations.toReversed(),
        mappings: mappings.toReversed(),
      }),
    ).toEqual(report);
  });

  it('separates preset versions, unmapped cases and incomplete runs from mapped clean PRs', () => {
    const clean = run(1, [result('quiet', 0, 0, 0)]);
    const unmapped = run(2, [result('miss', 0, 0, 1)], '2');
    const failed = run(3, [result('extra', 0, 3, 0)], '3', 'failed');
    const { groups } = presetPrRateDenominatorsReport({
      evaluations: [failed, clean, unmapped],
      mappings: [mapping(clean, 'quiet', 1)],
    });
    expect(groups).toMatchObject([
      {
        configuration: { presetVersion: '1' },
        buckets: { neither: { pullRequests: 1 } },
        metrics: { precision: null, recall: null },
      },
      {
        configuration: { presetVersion: '2' },
        unmapped: { completedCases: 1, falseNegatives: 1 },
        metrics: { precision: null, recall: 0 },
      },
      {
        configuration: { presetVersion: '3' },
        incompleteRuns: [{ runId: failed.receipt.runId, status: 'failed' }],
        unmapped: { completedCases: 0, falsePositives: 0 },
        metrics: null,
      },
    ]);
    for (const group of groups.slice(1)) {
      for (const bucket of Object.values(group.buckets)) {
        expect(bucket).toMatchObject({
          pullRequests: 0,
          completedCases: 0,
          precision: null,
          recall: null,
        });
      }
    }
  });

  it('propagates mapping and receipt validation failures without changing the input', () => {
    const evaluation = run(1, [result('a', 1, 0, 0)]);
    const row = mapping(evaluation, 'a', 1);
    const input = { evaluations: [evaluation], mappings: [row, row] };
    const original = structuredClone(input);
    expect(() => presetPrRateDenominatorsReport(input)).toThrow(
      'Invalid evaluation case pull-request mapping',
    );
    expect(input).toEqual(original);
    const altered = { ...evaluation.receipt, evidenceDigest: evaluationDocumentDigest('other') };
    expect(() =>
      presetPrRateDenominatorsReport({
        evaluations: [{ ...evaluation, receipt: altered }],
        mappings: [row],
      }),
    ).toThrow('Invalid receipt evidence');
  });
});
