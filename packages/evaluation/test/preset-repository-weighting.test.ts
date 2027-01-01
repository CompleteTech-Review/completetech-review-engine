import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { presetRepositoryWeightingReport } from '../src/preset-repository-weighting.js';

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
  cfg: Config = config,
): EvaluationReceipt {
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
    configurationDigest: evaluationDocumentDigest(cfg),
    configuration: cfg,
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
  preset: (r.configuration as Config).preset,
});

describe('preset repository weighting report', () => {
  it('shows a high volume repository reversing pooled and equal-weight rankings', () => {
    const a = receipt(1, [result('a1', 90, 10, 10), result('a2', 0, 10, 10)]);
    const b = receipt(2, [result('b1', 3, 2, 2)], { ...config, presetVersion: '2' });
    const report = presetRepositoryWeightingReport({
      evaluations: [entry(a), entry(b)],
      mappings: [
        mapping(a, 'a1', 'ORG/Big', 1),
        mapping(a, 'a2', 'org/small', 2),
        mapping(b, 'b1', 'org/other', 1),
      ],
    });
    const [weighted, comparison] = report.groups;
    expect(weighted?.repositoryMetrics).toEqual({
      pooled: { precision: 90 / 110, recall: 90 / 110 },
      equalRepositoryMean: { precision: 0.45, recall: 0.45 },
      eligibleRepositories: { precision: 2, recall: 2 },
    });
    expect(weighted!.repositoryMetrics.pooled.precision!).toBeGreaterThan(
      comparison!.repositoryMetrics.pooled.precision!,
    );
    expect(weighted!.repositoryMetrics.equalRepositoryMean.precision!).toBeLessThan(
      comparison!.repositoryMetrics.equalRepositoryMean.precision!,
    );
    expect(weighted?.repositories.map((row) => row.repository)).toEqual(['org/big', 'org/small']);
  });

  it('keeps same PR numbers separate across repositories and pools case variants', () => {
    const r = receipt(3, [result('a', 1, 0, 0), result('b', 0, 1, 1), result('c', 1, 0, 1)]);
    const report = presetRepositoryWeightingReport({
      evaluations: [entry(r)],
      mappings: [
        mapping(r, 'a', 'Org/One', 7),
        mapping(r, 'b', 'org/one', 7),
        mapping(r, 'c', 'org/two', 7),
      ],
    });
    expect(report.groups[0]?.repositories).toMatchObject([
      {
        repository: 'org/one',
        completedCases: 2,
        truePositives: 1,
        falsePositives: 1,
        falseNegatives: 1,
      },
      {
        repository: 'org/two',
        completedCases: 1,
        truePositives: 1,
        falsePositives: 0,
        falseNegatives: 1,
      },
    ]);
  });

  it('counts eligible repositories independently and exposes undefined rates and unmapped counts', () => {
    const r = receipt(4, [
      result('none', 0, 0, 0),
      result('miss', 0, 0, 2),
      result('open', 1, 2, 0),
    ]);
    const report = presetRepositoryWeightingReport({
      evaluations: [entry(r)],
      mappings: [
        mapping(r, 'none', 'org/zero', 1),
        mapping(r, 'miss', 'org/zero', 2),
        mapping(r, 'open', 'org/predictions', 3),
      ],
    });
    const group = report.groups[0]!;
    expect(group.repositories).toMatchObject([
      { repository: 'org/predictions', precision: 1 / 3, recall: 1 },
      { repository: 'org/zero', precision: null, recall: 0 },
    ]);
    expect(group.repositoryMetrics.eligibleRepositories).toEqual({ precision: 1, recall: 2 });
    expect(group.unmapped).toEqual({
      completedCases: 0,
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
    });
    const empty = receipt(5, [result('not-mapped', 0, 0, 0)]);
    const withoutMappings = presetRepositoryWeightingReport({
      evaluations: [entry(empty)],
      mappings: [],
    }).groups[0]!;
    expect(withoutMappings.repositoryMetrics).toEqual({
      pooled: { precision: null, recall: null },
      equalRepositoryMean: { precision: null, recall: null },
      eligibleRepositories: { precision: 0, recall: 0 },
    });
    expect(withoutMappings.unmapped.completedCases).toBe(1);
  });

  it('reconciles mapped repository counts to the parent report regardless of input order', () => {
    const a = receipt(6, [result('a', 2, 1, 3), result('open', 1, 1, 0)]);
    const b = receipt(7, [result('b', 3, 0, 2)]);
    const evaluations = [entry(a), entry(b)];
    const mappings = [mapping(a, 'a', 'Org/Repo', 1), mapping(b, 'b', 'org/repo', 1)];
    const report = presetRepositoryWeightingReport({ evaluations, mappings });
    const permuted = presetRepositoryWeightingReport({
      evaluations: [...evaluations].reverse(),
      mappings: [...mappings].reverse(),
    });
    expect(permuted).toEqual(report);
    const group = report.groups[0]!;
    expect(group.repositories[0]).toMatchObject({
      completedCases: 2,
      truePositives: 5,
      falsePositives: 1,
      falseNegatives: 5,
    });
    expect(
      group.repositories.reduce((sum, row) => sum + row.truePositives, 0) +
        group.unmapped.truePositives,
    ).toBe(group.metrics?.truePositives);
    expect(
      group.repositories.reduce((sum, row) => sum + row.falsePositives, 0) +
        group.unmapped.falsePositives,
    ).toBe(group.metrics?.falsePositives);
    expect(
      group.repositories.reduce((sum, row) => sum + row.falseNegatives, 0) +
        group.unmapped.falseNegatives,
    ).toBe(group.metrics?.falseNegatives);
  });
});
