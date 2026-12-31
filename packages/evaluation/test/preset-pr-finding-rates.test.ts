import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { presetPrFindingRatesReport } from '../src/preset-pr-finding-rates.js';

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
  options: { config?: Config; status?: 'completed' | 'failed'; corpus?: string } = {},
): EvaluationReceipt {
  const configuration = options.config ?? config;
  const status = options.status ?? 'completed';
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(results) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash(options.corpus ?? 'corpus'),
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

describe('preset PR finding rates report', () => {
  it('reports a clean PR with false positives and null recall', () => {
    const r = receipt(1, [result('clean', 0, 2, 0)]);
    expect(
      presetPrFindingRatesReport({
        evaluations: [entry(r)],
        mappings: [mapping(r, 'clean', 'org/repo', 8)],
      }).groups[0]?.pullRequests[0],
    ).toMatchObject({
      completedCases: 1,
      truePositives: 0,
      falsePositives: 2,
      falseNegatives: 0,
      precision: 0,
      recall: null,
    });
  });

  it('pools unequally sized cases on a PR before calculating ratios', () => {
    const r = receipt(1, [
      result('small', 1, 0, 0),
      result('large-a', 0, 4, 2),
      result('large-b', 2, 1, 1),
    ]);
    const report = presetPrFindingRatesReport({
      evaluations: [entry(r)],
      mappings: [
        mapping(r, 'small', 'org/repo', 8),
        mapping(r, 'large-a', 'ORG/REPO', 8),
        mapping(r, 'large-b', 'org/repo', 8),
      ],
    });
    expect(report.groups[0]?.pullRequests).toMatchObject([
      {
        completedCases: 3,
        truePositives: 3,
        falsePositives: 5,
        falseNegatives: 3,
        precision: 3 / 8,
        recall: 0.5,
      },
    ]);
    expect(report.groups[0]?.metrics).toMatchObject({
      truePositives: 3,
      falsePositives: 5,
      falseNegatives: 3,
    });
  });

  it('reconciles complete PR counts with grouped pooled finding counts', () => {
    const r = receipt(1, [result('a', 1, 2, 0), result('b', 3, 0, 4)]);
    const report = presetPrFindingRatesReport({
      evaluations: [entry(r)],
      mappings: [mapping(r, 'a', 'org/repo', 7), mapping(r, 'b', 'org/repo', 8)],
    });
    const group = report.groups[0]!;
    expect(group.unmapped.completedCases).toBe(0);
    expect(group.pullRequests.reduce((sum, pr) => sum + pr.truePositives, 0)).toBe(
      group.metrics?.truePositives,
    );
    expect(group.pullRequests.reduce((sum, pr) => sum + pr.falsePositives, 0)).toBe(
      group.metrics?.falsePositives,
    );
    expect(group.pullRequests.reduce((sum, pr) => sum + pr.falseNegatives, 0)).toBe(
      group.metrics?.falseNegatives,
    );
  });

  it('separates same-number PRs in different repositories and distinct runs', () => {
    const r = receipt(1, [result('a', 1, 0, 0), result('b', 0, 1, 1)]);
    const report = presetPrFindingRatesReport({
      evaluations: [entry(r)],
      mappings: [mapping(r, 'a', 'org/one', 7), mapping(r, 'b', 'org/two', 7)],
    });
    expect(report.groups[0]?.pullRequests).toHaveLength(2);
  });

  it('deduplicates exact replay and keeps failed runs out of PR and unmapped counts', () => {
    const done = receipt(1, [result('a', 1, 0, 0)]);
    const failed = receipt(2, [result('b', 0, 3, 2)], { status: 'failed' });
    const report = presetPrFindingRatesReport({
      evaluations: [entry(done), entry({ ...done, replayed: true }), entry(failed)],
      mappings: [mapping(done, 'a', 'org/repo', 4)],
    });
    expect(report.groups[0]).toMatchObject({
      completedRuns: 1,
      completedCases: 1,
      incompleteRuns: [{ runId: failed.runId, status: 'failed' }],
      unmapped: { completedCases: 0, truePositives: 0, falsePositives: 0, falseNegatives: 0 },
    });
    expect(report.groups[0]?.pullRequests).toHaveLength(1);
  });

  it('accounts for missing mapping counts separately', () => {
    const r = receipt(1, [result('mapped', 1, 1, 0), result('open', 2, 3, 4)]);
    const report = presetPrFindingRatesReport({
      evaluations: [entry(r)],
      mappings: [mapping(r, 'mapped', 'org/repo', 4)],
    });
    expect(report.groups[0]?.unmapped).toEqual({
      completedCases: 1,
      truePositives: 2,
      falsePositives: 3,
      falseNegatives: 4,
      blockingTruePositives: 2,
      blockingFalsePositives: 3,
      blockingPrecision: 0.4,
    });
  });

  it('keeps same-name preset versions in distinct groups', () => {
    const one = receipt(1, [result('a', 1, 0, 0)]);
    const two = receipt(2, [result('b', 0, 1, 0)], { config: { ...config, presetVersion: '2' } });
    const report = presetPrFindingRatesReport({
      evaluations: [entry(one), entry(two)],
      mappings: [mapping(one, 'a', 'org/repo', 1), mapping(two, 'b', 'org/repo', 1)],
    });
    expect(report.groups).toHaveLength(2);
    expect(report.groups.map((group) => group.configuration.presetVersion).sort()).toEqual([
      '1',
      '2',
    ]);
  });

  it('rejects a mapping to an incomplete run', () => {
    const r = receipt(1, [result('a', 1, 0, 0)], { status: 'failed' });
    expect(() =>
      presetPrFindingRatesReport({
        evaluations: [entry(r)],
        mappings: [mapping(r, 'a', 'org/repo', 1)],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
  });
});
