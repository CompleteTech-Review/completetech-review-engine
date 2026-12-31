import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { combinedPresetMetricsReport } from '../src/combined-preset-metrics.js';
import { mappedInlineCommentsReport } from '../src/mapped-inline-comments.js';
import { presetPrInlineIntegrationReport } from '../src/preset-pr-inline-integration.js';
import type { GroupedReceiptInput } from '../src/grouped-receipt-report.js';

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
const result = (caseId: string, inlineComments: number): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(`case:${caseId}`),
  headDigest: hash(`head:${caseId}`),
  resultDigest: hash(`result:${caseId}`),
  status: 'completed',
  truePositives: Math.max(1, inlineComments),
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: Math.max(1, inlineComments),
  blockingFalsePositives: 0,
  expectedFindings: Math.max(1, inlineComments),
  actualFindings: Math.max(1, inlineComments),
  clean: false,
  falseBlock: false,
  inlineComments,
  elapsedMs: 50,
  inputTokens: 2,
  outputTokens: 1,
});
function receipt(id: number, results: EvaluationCaseResult[], c = config): EvaluationReceipt {
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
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
const entry = (r: EvaluationReceipt, c = r.configuration as Config): GroupedReceiptInput => ({
  receipt: r,
  configuration: c,
});
const mapping = (r: EvaluationReceipt, caseId: string) => ({
  evaluationRunId: r.runId,
  caseId,
  repository: 'example/repo',
  pullRequestNumber: 42,
  preset: config.preset,
});

describe('preset PR inline integration', () => {
  it('joins both reports by exact identity and preserves independent coverage under reordered inputs', () => {
    const first = receipt(1, [result('a', 2), result('b', 4)]);
    const second = receipt(2, [result('c', 6)]);
    const modelV10 = { ...config, modelVersion: '10' };
    const modelV2 = { ...config, modelVersion: '2' };
    const third = receipt(3, [result('d', 8)], modelV10);
    const fourth = receipt(4, [result('e', 10)], modelV2);
    const failedBase = receipt(5, [result('unfinished', 12)]);
    const failed = { ...failedBase, outcome: { status: 'failed' as const, metrics: null } };
    failed.evidenceDigest = evaluationDocumentDigest({
      outcome: failed.outcome,
      results: failed.results,
    });
    const evaluations = [
      entry(first),
      entry(second),
      entry(third, modelV10),
      entry(fourth, modelV2),
      entry(failed),
    ];
    const mappings = [
      mapping(first, 'a'),
      mapping(first, 'b'),
      mapping(second, 'c'),
      mapping(third, 'd'),
    ];
    const base = {
      evaluations: [...evaluations, entry({ ...first, replayed: true })],
      mappings,
      observations: [],
      admissions: [],
      publications: [],
      asOfMs: 500,
      deadlineMs: 100,
    };
    const report = presetPrInlineIntegrationReport(base);
    const reordered = presetPrInlineIntegrationReport({
      ...base,
      evaluations: [...base.evaluations].reverse(),
      mappings: [...mappings].reverse(),
    });
    expect(reordered).toEqual(report);
    expect(report.groups.map((group) => group.configuration.modelVersion)).toEqual([
      '1',
      '10',
      '2',
    ]);

    const existingCombined = combinedPresetMetricsReport(base);
    const existingMapped = mappedInlineCommentsReport({ evaluations: base.evaluations, mappings });
    expect(report.groups).toHaveLength(existingCombined.groups.length);
    for (const group of report.groups) {
      const combinedGroup = existingCombined.groups.find(
        (item) => item.configuration.modelVersion === group.configuration.modelVersion,
      )!;
      const mappedGroup = existingMapped.groups.find(
        (item) => item.configuration.modelVersion === group.configuration.modelVersion,
      )!;
      expect(group).toMatchObject(combinedGroup);
      expect(group.inlineCommentCoverage).toEqual(mappedGroup.inlineCommentCoverage);
      expect(group.totalInlineComments).toBe(mappedGroup.totalInlineComments);
      expect(group.inlineCommentsPerMappedPr).toBe(mappedGroup.inlineCommentsPerMappedPr);
      expect(group.configurationDigests).toEqual(mappedGroup.configurationDigests);
    }

    const defaultGroup = report.groups.find((group) => group.configuration.modelVersion === '1')!;
    expect(defaultGroup.metrics?.inlineCommentsPerPr).toBe(4);
    expect(defaultGroup).toMatchObject({
      inlineCommentCoverage: {
        completedCases: 3,
        mappedCases: 3,
        unmappedCases: 0,
        distinctPullRequests: 2,
        complete: true,
      },
      totalInlineComments: 12,
      inlineCommentsPerMappedPr: 6,
      inlineCommentsPerMappedPrStatus: 'measured',
      incompleteRuns: [{ runId: failed.runId, status: 'failed' }],
    });
  });

  it('keeps measured zero and incomplete mappings independently unavailable', () => {
    const r = receipt(6, [result('mapped-zero', 0), result('unmapped', 9)]);
    const report = presetPrInlineIntegrationReport({
      evaluations: [entry(r)],
      mappings: [mapping(r, 'mapped-zero')],
      observations: [],
      admissions: [],
      publications: [],
      asOfMs: 500,
      deadlineMs: 100,
    });
    expect(report.groups[0]).toMatchObject({
      inlineCommentCoverage: {
        completedCases: 2,
        mappedCases: 1,
        unmappedCases: 1,
        complete: false,
      },
      totalInlineComments: 9,
      inlineCommentsPerMappedPr: null,
      inlineCommentsPerMappedPrStatus: 'not_measured',
      costPerPr: null,
      costPerPrStatus: 'not_measured',
    });
  });

  it('rejects duplicate mapping receipts through the existing mapping validation', () => {
    const r = receipt(7, [result('a', 1)]);
    expect(() =>
      presetPrInlineIntegrationReport({
        evaluations: [entry(r)],
        mappings: [mapping(r, 'a'), mapping(r, 'a')],
        observations: [],
        admissions: [],
        publications: [],
        asOfMs: 500,
        deadlineMs: 100,
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
  });
});
