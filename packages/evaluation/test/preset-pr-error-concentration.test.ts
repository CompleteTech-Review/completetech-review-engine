import { evaluationDocumentDigest, type EvaluationCaseResult } from '@ctr/db';
import { describe, expect, it } from 'vitest';
import { groupedReceiptReport, type GroupedReceiptInput } from '../src/grouped-receipt-report.js';
import { presetPrErrorConcentrationReport } from '../src/preset-pr-error-concentration.js';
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

describe('preset PR error concentration', () => {
  it('partitions mapped PRs by FP/FN presence, differs from denominator buckets, and reconstructs totals', () => {
    const evaluation = run(1, [
      result('extra-with-tp', 1, 2, 0),
      result('miss-with-tp', 2, 0, 1),
      result('empty-pred-miss', 0, 0, 3),
      result('split-extra', 0, 4, 0),
      result('split-miss', 0, 0, 1),
      result('empty-clean', 0, 0, 0),
      result('perfect', 2, 0, 0),
      result('unmapped', 1, 2, 3),
    ]);
    const evaluations = [evaluation];
    const mappings = [
      mapping(evaluation, 'extra-with-tp', 1),
      mapping(evaluation, 'miss-with-tp', 2),
      mapping(evaluation, 'empty-pred-miss', 3),
      mapping(evaluation, 'split-extra', 4),
      mapping(evaluation, 'split-miss', 4, ' ORG/Repo '),
      mapping(evaluation, 'empty-clean', 5),
      mapping(evaluation, 'perfect', 6),
    ];

    const report = presetPrErrorConcentrationReport({ evaluations, mappings });
    const group = report.groups[0]!;
    const denominators = presetPrRateDenominatorsReport({ evaluations, mappings }).groups[0]!;

    expect(group.buckets).toEqual({
      falsePositivesOnly: {
        pullRequests: 1,
        completedCases: 1,
        truePositives: 1,
        falsePositives: 2,
        falseNegatives: 0,
      },
      falseNegativesOnly: {
        pullRequests: 2,
        completedCases: 2,
        truePositives: 2,
        falsePositives: 0,
        falseNegatives: 4,
      },
      both: {
        pullRequests: 1,
        completedCases: 2,
        truePositives: 0,
        falsePositives: 4,
        falseNegatives: 1,
      },
      neither: {
        pullRequests: 2,
        completedCases: 2,
        truePositives: 2,
        falsePositives: 0,
        falseNegatives: 0,
      },
    });
    expect(group.unmapped).toEqual({
      completedCases: 1,
      truePositives: 1,
      falsePositives: 2,
      falseNegatives: 3,
    });

    // Denominator buckets count whether precision/recall have a denominator, so
    // extra-with-tp, miss-with-tp, and perfect all fall into `both` there.
    expect(denominators.buckets.both.pullRequests).toBe(4);
    expect(group.buckets.both.pullRequests).toBe(1);
    expect(denominators.buckets.neither.pullRequests).toBe(1);
    expect(group.buckets.neither.pullRequests).toBe(2);

    // Exact reconstruction of group totals across the four buckets + unmapped.
    const grouped = groupedReceiptReport(evaluations).groups[0]!;
    const contributions = [...Object.values(group.buckets), group.unmapped];
    const sum = (key: keyof typeof group.unmapped) =>
      contributions.reduce((total, row) => total + row[key], 0);
    const totalPrs = Object.values(group.buckets).reduce(
      (total, bucket) => total + bucket.pullRequests,
      0,
    );
    const tp = sum('truePositives');
    const fp = sum('falsePositives');
    const fn = sum('falseNegatives');
    expect(totalPrs).toBe(group.pullRequests.length);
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

  it('keeps reused PR numbers distinct across repositories and runs while counting replays once', () => {
    const first = run(1, [result('a', 0, 1, 0), result('b', 0, 0, 2)]);
    const second = run(2, [result('a', 1, 1, 4)]);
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

    const report = presetPrErrorConcentrationReport({ evaluations, mappings });
    expect(report.groups[0]).toMatchObject({
      completedRuns: 2,
      completedCases: 3,
      buckets: {
        falsePositivesOnly: {
          pullRequests: 1,
          completedCases: 1,
          truePositives: 0,
          falsePositives: 1,
          falseNegatives: 0,
        },
        falseNegativesOnly: {
          pullRequests: 1,
          completedCases: 1,
          truePositives: 0,
          falsePositives: 0,
          falseNegatives: 2,
        },
        both: {
          pullRequests: 1,
          completedCases: 1,
          truePositives: 1,
          falsePositives: 1,
          falseNegatives: 4,
        },
        neither: {
          pullRequests: 0,
          completedCases: 0,
          truePositives: 0,
          falsePositives: 0,
          falseNegatives: 0,
        },
      },
      unmapped: { completedCases: 0, truePositives: 0, falsePositives: 0, falseNegatives: 0 },
    });
    expect(
      presetPrErrorConcentrationReport({
        evaluations: evaluations.toReversed(),
        mappings: mappings.toReversed(),
      }),
    ).toEqual(report);
  });

  it('preserves preset version groups, null rates, unmapped-only groups and incomplete runs', () => {
    const clean = run(1, [result('quiet', 0, 0, 0)], '1');
    const unmapped = run(2, [result('miss', 0, 0, 1)], '2');
    const failed = run(3, [result('extra', 0, 3, 0)], '3', 'failed');

    const { groups } = presetPrErrorConcentrationReport({
      evaluations: [failed, clean, unmapped],
      mappings: [mapping(clean, 'quiet', 1)],
    });

    expect(groups).toMatchObject([
      {
        configuration: { presetVersion: '1' },
        buckets: {
          neither: { pullRequests: 1, completedCases: 1 },
        },
        metrics: { precision: null, recall: null },
      },
      {
        configuration: { presetVersion: '2' },
        unmapped: { completedCases: 1, truePositives: 0, falsePositives: 0, falseNegatives: 1 },
        metrics: { precision: null, recall: 0 },
      },
      {
        configuration: { presetVersion: '3' },
        incompleteRuns: [{ runId: failed.receipt.runId, status: 'failed' }],
        unmapped: { completedCases: 0, truePositives: 0, falsePositives: 0, falseNegatives: 0 },
        metrics: null,
      },
    ]);
    for (const group of groups.slice(1)) {
      for (const bucket of Object.values(group.buckets)) {
        expect(bucket).toEqual({
          pullRequests: 0,
          completedCases: 0,
          truePositives: 0,
          falsePositives: 0,
          falseNegatives: 0,
        });
      }
    }
  });

  it('rejects conflicting mappings, conflicting receipts and invalid inputs without mutating them', () => {
    const evaluation = run(1, [result('a', 1, 0, 0)]);
    const row = mapping(evaluation, 'a', 1);
    const conflictMapping = {
      evaluations: [evaluation],
      mappings: [row, mapping(evaluation, 'a', 2)],
    };
    const originalMappingInput = structuredClone(conflictMapping);
    expect(() => presetPrErrorConcentrationReport(conflictMapping)).toThrow(
      'Invalid evaluation case pull-request mapping',
    );
    expect(conflictMapping).toEqual(originalMappingInput);

    const differentOutcome = run(1, [result('a', 0, 1, 0)]);
    expect(() =>
      presetPrErrorConcentrationReport({
        evaluations: [evaluation, differentOutcome],
        mappings: [row],
      }),
    ).toThrow('Conflicting receipts');

    const altered = { ...evaluation.receipt, evidenceDigest: evaluationDocumentDigest('other') };
    expect(() =>
      presetPrErrorConcentrationReport({
        evaluations: [{ ...evaluation, receipt: altered }],
        mappings: [row],
      }),
    ).toThrow('Invalid receipt evidence');
  });

  it('matches the worked example in docs/evaluation/preset-pr-error-concentration.md', () => {
    const evaluation = run(1, [
      result('c1', 0, 2, 0),
      result('c2', 0, 0, 1),
      result('c3', 1, 0, 2),
      result('c4', 2, 1, 0),
      result('c5', 0, 0, 0),
      result('c6', 1, 0, 1),
    ]);
    const mappings = [
      mapping(evaluation, 'c1', 10),
      mapping(evaluation, 'c2', 10),
      mapping(evaluation, 'c3', 11),
      mapping(evaluation, 'c4', 12),
      mapping(evaluation, 'c5', 13),
    ];

    const group = presetPrErrorConcentrationReport({ evaluations: [evaluation], mappings })
      .groups[0]!;
    expect(group.buckets).toEqual({
      both: {
        pullRequests: 1,
        completedCases: 2,
        truePositives: 0,
        falsePositives: 2,
        falseNegatives: 1,
      },
      falseNegativesOnly: {
        pullRequests: 1,
        completedCases: 1,
        truePositives: 1,
        falsePositives: 0,
        falseNegatives: 2,
      },
      falsePositivesOnly: {
        pullRequests: 1,
        completedCases: 1,
        truePositives: 2,
        falsePositives: 1,
        falseNegatives: 0,
      },
      neither: {
        pullRequests: 1,
        completedCases: 1,
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
      },
    });
    expect(group.unmapped).toEqual({
      completedCases: 1,
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 1,
    });
    expect(group.metrics).toMatchObject({
      truePositives: 4,
      falsePositives: 3,
      falseNegatives: 4,
      precision: 4 / 7,
      recall: 4 / 8,
    });
  });
});
