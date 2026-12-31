import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { disciplineCostByPr, type DisciplineCostByPrInput } from '../src/discipline-cost-by-pr.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const config: Config = {
  mode: 'recorded-reference-v1',
  agent: 'agent',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '2',
  model: 'model',
  modelVersion: '3',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};
const result = (caseId: string): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(caseId),
  headDigest: hash('head'),
  resultDigest: hash(caseId),
  status: 'completed',
  truePositives: 0,
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: 0,
  blockingFalsePositives: 0,
  expectedFindings: 0,
  actualFindings: 0,
  clean: true,
  falseBlock: false,
  inlineComments: 0,
  elapsedMs: 1,
  inputTokens: 1,
  outputTokens: 1,
});
function receipt(id: number, results: EvaluationCaseResult[], failed = false): EvaluationReceipt {
  const outcome = {
    status: failed ? ('failed' as const) : ('completed' as const),
    metrics: failed ? null : aggregateEvaluationScores(results),
  };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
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
const corpus = { id: 'corpus', revision: '1', digest: hash('corpus') };
const mapping = (
  evaluationRunId: string,
  caseId: string,
  repository = 'org/repo',
  pullRequestNumber = 7,
) => ({
  evaluationRunId,
  caseId,
  repository,
  pullRequestNumber,
  preset: config.preset,
});
const observation = (
  evaluationRunId: string,
  caseId: string,
  reviewRunId: string,
  actualMicros: number,
) => ({
  evaluationRunId,
  caseId,
  reviewRunId,
  completedAt: '2026-02-03T04:05:06Z',
  actualMicros,
});
function input(
  runs: EvaluationReceipt[],
  assignments: { caseId: string; discipline: string }[],
  mappings: DisciplineCostByPrInput['mappings'],
  observations: DisciplineCostByPrInput['observations'],
): DisciplineCostByPrInput {
  return {
    corpus,
    assignments,
    runs: runs.map((receipt) => ({ receipt, configuration: config })),
    mappings,
    observations,
  };
}

describe('discipline cost by PR', () => {
  it('deduplicates repeated receipts, counts multiple reviews once per PR per discipline, and keeps repository identities distinct', () => {
    const a = receipt(1, [result('a'), result('b'), result('c'), result('d')]);
    const report = disciplineCostByPr(
      input(
        [a, { ...a, replayed: true }],
        [
          { caseId: 'a', discipline: 'api' },
          { caseId: 'b', discipline: 'api' },
          { caseId: 'c', discipline: 'web' },
          { caseId: 'd', discipline: 'api' },
        ],
        [
          mapping(a.runId, 'a', 'org/one', 7),
          mapping(a.runId, 'b', 'org/one', 7),
          mapping(a.runId, 'c', 'org/one', 7),
          mapping(a.runId, 'd', 'org/two', 7),
        ],
        [
          observation(a.runId, 'a', 'review-a', 10),
          observation(a.runId, 'b', 'review-b', 20),
          observation(a.runId, 'c', 'review-c', 30),
          observation(a.runId, 'd', 'review-d', 30),
        ],
      ),
    );
    expect(report.groups).toHaveLength(2);
    expect(report.groups.find((row) => row.discipline === 'api')).toMatchObject({
      completedRuns: 1,
      costCoverage: { completedCases: 3, mappedCases: 3, observedCases: 3, complete: true },
      costPerPr: { runs: 3, pullRequests: 2, totalActualMicros: 60, averageActualMicros: 30 },
      costPerPrStatus: 'measured',
    });
    expect(report.groups.find((row) => row.discipline === 'web')?.costPerPr).toMatchObject({
      pullRequests: 1,
      totalActualMicros: 30,
    });
  });

  it('preserves missing coverage separately from a measured zero', () => {
    const r = receipt(1, [result('zero'), result('missing')]);
    const report = disciplineCostByPr(
      input(
        [r],
        [
          { caseId: 'zero', discipline: 'api' },
          { caseId: 'missing', discipline: 'web' },
        ],
        [mapping(r.runId, 'zero'), mapping(r.runId, 'missing')],
        [observation(r.runId, 'zero', 'review-zero', 0)],
      ),
    );
    expect(report.groups.find((row) => row.discipline === 'api')).toMatchObject({
      costPerPr: { totalActualMicros: 0 },
      costPerPrStatus: 'measured',
    });
    expect(report.groups.find((row) => row.discipline === 'web')).toMatchObject({
      costCoverage: { complete: false },
      costPerPr: null,
      costPerPrStatus: 'not_measured',
    });
  });

  it('preserves incomplete runs without including them in measured coverage', () => {
    const failed = receipt(1, [result('a')], true);
    expect(
      disciplineCostByPr(input([failed], [{ caseId: 'a', discipline: 'api' }], [], [])).groups[0],
    ).toMatchObject({
      completedRuns: 0,
      incompleteRuns: [{ runId: failed.runId, status: 'failed' }],
      costCoverage: { completedCases: 0, complete: false },
      costPerPr: null,
    });
  });

  it('rejects conflicting observation identities and produces the same output for reordered input', () => {
    const a = receipt(1, [result('a'), result('b')]);
    const b = receipt(2, [result('a'), result('b')]);
    const base = input(
      [a, b],
      [
        { caseId: 'a', discipline: 'api' },
        { caseId: 'b', discipline: 'api' },
      ],
      [mapping(a.runId, 'a'), mapping(a.runId, 'b'), mapping(b.runId, 'a'), mapping(b.runId, 'b')],
      [observation(a.runId, 'a', 'same-review', 4), observation(a.runId, 'b', 'same-review', 5)],
    );
    expect(() => disciplineCostByPr(base)).toThrow(
      'Invalid or duplicate cost observation identity',
    );
    const valid = {
      ...base,
      observations: [
        observation(a.runId, 'a', 'review-a', 4),
        observation(a.runId, 'b', 'review-b', 5),
      ],
    };
    expect(disciplineCostByPr(valid)).toEqual(
      disciplineCostByPr({
        ...valid,
        runs: [...valid.runs].reverse(),
        assignments: [...valid.assignments].reverse(),
        mappings: [...valid.mappings].reverse(),
        observations: [...valid.observations].reverse(),
      }),
    );
  });

  it('rejects duplicate assignments and missing mappings are reported as uncovered', () => {
    const r = receipt(1, [result('a')]);
    expect(() =>
      disciplineCostByPr(
        input(
          [r],
          [
            { caseId: 'a', discipline: 'api' },
            { caseId: 'a', discipline: 'web' },
          ],
          [],
          [],
        ),
      ),
    ).toThrow();
    expect(
      disciplineCostByPr(input([r], [{ caseId: 'a', discipline: 'api' }], [], [])).groups[0],
    ).toMatchObject({
      costCoverage: { completedCases: 1, mappedCases: 0, observedCases: 0, complete: false },
      costPerPrStatus: 'not_measured',
    });
  });
});
