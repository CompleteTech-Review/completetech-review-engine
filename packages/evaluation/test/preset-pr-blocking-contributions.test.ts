import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { groupedReceiptReport } from '../src/grouped-receipt-report.js';
import { presetPrFindingRatesReport } from '../src/preset-pr-finding-rates.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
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
const hash = (value: string) => evaluationDocumentDigest(value);

function result(
  caseId: string,
  tp: number,
  fp: number,
  fn: number,
  blockingTp: number,
  blockingFp: number,
): EvaluationCaseResult {
  return {
    caseId,
    caseDigest: hash(caseId),
    headDigest: hash('head'),
    resultDigest: hash(`${caseId}-${tp}-${fp}-${fn}-${blockingTp}-${blockingFp}`),
    status: 'completed',
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    blockingTruePositives: blockingTp,
    blockingFalsePositives: blockingFp,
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
  selectedConfig = config,
): EvaluationReceipt {
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
    configurationDigest: evaluationDocumentDigest(selectedConfig),
    configuration: selectedConfig,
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

describe('preset PR blocking contributions', () => {
  it('pools blocking counts for uneven PRs, separates reused numbers by run, and reconciles to grouped totals', () => {
    const first = receipt(1, [
      result('a', 3, 1, 0, 2, 0),
      result('b', 1, 4, 2, 0, 3),
      result('c', 0, 0, 2, 0, 0),
    ]);
    const second = receipt(2, [result('d', 2, 2, 1, 1, 1)]);
    const evaluations = [entry(first), entry({ ...first, replayed: true }), entry(second)];
    const report = presetPrFindingRatesReport({
      evaluations,
      mappings: [
        mapping(first, 'a', 'Org/Repo', 9),
        mapping(first, 'b', 'org/repo', 9),
        mapping(first, 'c', 'org/repo', 10),
        mapping(second, 'd', 'ORG/REPO', 9),
      ],
    });
    const group = report.groups[0]!;
    expect(group.pullRequests).toMatchObject([
      {
        runId: first.runId,
        repository: 'org/repo',
        pullRequestNumber: 9,
        completedCases: 2,
        blockingTruePositives: 2,
        blockingFalsePositives: 3,
        blockingPrecision: 2 / 5,
      },
      {
        runId: first.runId,
        repository: 'org/repo',
        pullRequestNumber: 10,
        completedCases: 1,
        blockingTruePositives: 0,
        blockingFalsePositives: 0,
        blockingPrecision: null,
      },
      {
        runId: second.runId,
        repository: 'org/repo',
        pullRequestNumber: 9,
        completedCases: 1,
        blockingTruePositives: 1,
        blockingFalsePositives: 1,
        blockingPrecision: 0.5,
      },
    ]);
    const pooled = groupedReceiptReport(evaluations).groups[0]!.metrics!;
    expect(
      group.pullRequests.reduce((sum, row) => sum + row.blockingTruePositives, 0) +
        group.unmapped.blockingTruePositives,
    ).toBe(pooled.blockingTruePositives);
    expect(
      group.pullRequests.reduce((sum, row) => sum + row.blockingFalsePositives, 0) +
        group.unmapped.blockingFalsePositives,
    ).toBe(pooled.blockingFalsePositives);
    expect(group.metrics?.falseBlocks).toBe(pooled.falseBlocks);
    expect(group.metrics?.cleanCases).toBe(pooled.cleanCases);
  });

  it('includes unmapped blocking false positives without changing false block denominators', () => {
    const r = receipt(3, [result('unmapped-clean', 0, 2, 0, 0, 2)]);
    const group = presetPrFindingRatesReport({ evaluations: [entry(r)], mappings: [] }).groups[0]!;
    expect(group.unmapped).toMatchObject({
      blockingTruePositives: 0,
      blockingFalsePositives: 2,
      blockingPrecision: 0,
    });
    expect(group.metrics).toMatchObject({
      blockingFalsePositives: 2,
      cleanCases: 1,
      falseBlocks: 1,
      falseBlockRate: 1,
    });
  });

  it('rejects conflicting mappings for one completed case', () => {
    const r = receipt(4, [result('a', 1, 0, 0, 1, 0)]);
    expect(() =>
      presetPrFindingRatesReport({
        evaluations: [entry(r)],
        mappings: [mapping(r, 'a', 'org/repo', 1), mapping(r, 'a', 'org/repo', 2)],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
  });
});
