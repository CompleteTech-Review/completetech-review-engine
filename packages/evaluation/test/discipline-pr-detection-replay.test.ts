import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { disciplinePrDetectionReplay } from '../src/discipline-pr-detection-replay.js';
import type { DisciplineReceiptsInput } from '../src/discipline-receipts.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const digest = (value: unknown) => evaluationDocumentDigest(value);
const corpus = { id: 'synthetic-corpus', revision: 'v1', digest: digest('synthetic') };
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
    caseDigest: digest(caseId),
    headDigest: digest('head'),
    resultDigest: digest([caseId, tp, fp, fn]),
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
    elapsedMs: 1,
    inputTokens: 0,
    outputTokens: 0,
  };
}
function receipt(
  id: number,
  results: EvaluationCaseResult[],
  status: 'completed' | 'failed' = 'completed',
): EvaluationReceipt {
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(results) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: corpus.digest,
    configurationDigest: digest(config),
    configuration: config,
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
      results: [...results].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
    replayed: false,
  };
}
const batch = (
  runs: EvaluationReceipt[],
  assignments: { caseId: string; discipline: string }[] = [
    { caseId: 'a', discipline: 'api' },
    { caseId: 'b', discipline: 'web' },
  ],
): DisciplineReceiptsInput => ({
  corpus,
  assignments,
  runs: runs.map((receipt) => ({ receipt, configuration: config })),
});
const mapping = (
  r: EvaluationReceipt,
  caseId: string,
  repository: string,
  pullRequestNumber: number,
) => ({ evaluationRunId: r.runId, caseId, repository, pullRequestNumber, preset: config.preset });

describe('discipline PR detection replay', () => {
  it('reconciles per-discipline totals across PRs and unmapped cases, including mixed disciplines and zero denominators', () => {
    const first = receipt(1, [result('a', 2, 1, 0), result('b', 0, 0, 0)]);
    const second = receipt(2, [result('a', 0, 2, 3), result('b', 0, 0, 0)]);
    const report = disciplinePrDetectionReplay({
      evaluations: [batch([first, second])],
      mappings: [
        mapping(first, 'a', 'Org/Repo', 7),
        mapping(first, 'b', 'org/repo', 7),
        mapping(second, 'a', 'org/other', 7),
      ],
    });
    const api = report.groups[0]!.disciplines.find((row) => row.discipline === 'api')!;
    expect(api.totals).toMatchObject({
      completedCases: 2,
      truePositives: 2,
      falsePositives: 3,
      falseNegatives: 3,
      precision: 2 / 5,
      recall: 2 / 5,
    });
    expect(api.pullRequests).toHaveLength(2);
    expect(api.pullRequests.map((row) => row.repository)).toEqual(['org/repo', 'org/other']);
    for (const field of [
      'completedCases',
      'truePositives',
      'falsePositives',
      'falseNegatives',
    ] as const) {
      expect(api.pullRequests.reduce((sum, row) => sum + row[field], 0) + api.unmapped[field]).toBe(
        api.totals[field],
      );
    }
    expect(api.pullRequests[0]).toMatchObject({
      repository: 'org/repo',
      pullRequestNumber: 7,
      completedCases: 1,
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 0,
    });
    expect(api.unmapped).toMatchObject({
      completedCases: 0,
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
    });
    const web = report.groups[0]!.disciplines.find((row) => row.discipline === 'web')!;
    expect(web.totals).toMatchObject({ completedCases: 2, precision: null, recall: null });
    expect(web.unmapped.completedCases).toBe(1);
    expect(web.pullRequests[0]).toMatchObject({ repository: 'org/repo', pullRequestNumber: 7 });
  });

  it('keeps incomplete runs out of counts and is stable when inputs are shuffled', () => {
    const done = receipt(3, [result('a', 1, 0, 0)]);
    const failed = receipt(4, [result('a', 0, 9, 9)], 'failed');
    const input = {
      evaluations: [batch([done, failed], [{ caseId: 'a', discipline: 'api' }])],
      mappings: [mapping(done, 'a', 'org/repo', 9)],
    };
    const normal = disciplinePrDetectionReplay(input);
    const shuffled = disciplinePrDetectionReplay({
      evaluations: [batch([failed, done], [{ caseId: 'a', discipline: 'api' }])],
      mappings: [...input.mappings].reverse(),
    });
    expect(shuffled).toEqual(normal);
    expect(normal.groups[0]).toMatchObject({
      completedRuns: 1,
      incompleteRuns: [{ runId: failed.runId, status: 'failed' }],
    });
    expect(normal.groups[0]?.disciplines[0]?.totals).toMatchObject({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
    });
  });

  it('rejects repeated PR mappings for one run and case', () => {
    const done = receipt(5, [result('a', 1, 0, 0)]);
    expect(() =>
      disciplinePrDetectionReplay({
        evaluations: [batch([done], [{ caseId: 'a', discipline: 'api' }])],
        mappings: [mapping(done, 'a', 'org/a', 1), mapping(done, 'a', 'org/b', 1)],
      }),
    ).toThrow('Invalid evaluation case pull-request mapping');
  });

  it('rejects conflicting assignments for a corpus identity', () => {
    const one = receipt(6, [result('a', 1, 0, 0)]);
    const two = receipt(7, [result('a', 1, 0, 0)]);
    expect(() =>
      disciplinePrDetectionReplay({
        evaluations: [
          batch([one], [{ caseId: 'a', discipline: 'api' }]),
          batch([two], [{ caseId: 'a', discipline: 'web' }]),
        ],
        mappings: [],
      }),
    ).toThrow('Conflicting assignments for corpus');
  });
});
