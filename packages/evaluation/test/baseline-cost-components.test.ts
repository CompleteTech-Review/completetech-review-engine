import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { baselineCostComponentsReport } from '../src/baseline-cost-components.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const configuration: Config = {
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
const result = (caseId: string): EvaluationCaseResult => ({
  caseId,
  caseDigest: hash(caseId),
  headDigest: hash('head'),
  resultDigest: hash('result'),
  status: 'completed',
  truePositives: 1,
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: 1,
  blockingFalsePositives: 0,
  expectedFindings: 1,
  actualFindings: 1,
  clean: false,
  falseBlock: false,
  inlineComments: 1,
  elapsedMs: 10,
  inputTokens: 2,
  outputTokens: 1,
});
function receipt(id: number, caseIds: string[]): EvaluationReceipt {
  const results = caseIds.map(result);
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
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
const map = (runId: string, caseId: string, pullRequestNumber = 42) => ({
  evaluationRunId: runId,
  caseId,
  repository: 'example/repo',
  pullRequestNumber,
  preset: 'standard',
});
const cost = (
  runId: string,
  caseId: string,
  reviewRunId: string,
  actualMicros: number,
  extra: object = {},
) => ({
  evaluationRunId: runId,
  caseId,
  reviewRunId,
  completedAt: '2026-01-02T03:04:05Z',
  actualMicros,
  ...extra,
});

describe('baseline cost components', () => {
  it('reports separate component totals and distinguishes explicit zero from omission across cases on one PR', () => {
    const r = receipt(1, ['a', 'b', 'c']);
    const report = baselineCostComponentsReport({
      evaluations: [{ receipt: r, configuration }],
      mappings: [map(r.runId, 'a'), map(r.runId, 'b'), map(r.runId, 'c')],
      observations: [
        cost(r.runId, 'a', 'review-a', 10, { committedMicros: 0, reservedMicros: 4 }),
        cost(r.runId, 'b', 'review-b', 20, { committedMicros: 7 }),
        cost(r.runId, 'c', 'review-c', 30, { committedMicros: 3, reservedMicros: 0 }),
      ],
    });
    const group = report.groups[0]!;
    expect(group.costPerPr).toMatchObject({ totalActualMicros: 60 });
    expect(group.committed).toEqual({
      totalMicros: 10,
      observedCases: 3,
      expectedCases: 3,
      complete: true,
    });
    expect(group.reserved).toEqual({
      totalMicros: 4,
      observedCases: 2,
      expectedCases: 3,
      complete: false,
    });
    expect(group.reviews).toEqual([
      {
        repository: 'example/repo',
        pullRequestNumber: 42,
        actualMicros: 60,
        actualCases: 3,
        committed: { totalMicros: 10, observedCases: 3, expectedCases: 3, complete: true },
        reserved: { totalMicros: 4, observedCases: 2, expectedCases: 3, complete: false },
      },
    ]);
  });

  it('keeps incomplete observations visible and produces equivalent output for reordered inputs and receipt replays', () => {
    const a = receipt(1, ['a', 'b']);
    const b = receipt(2, ['c']);
    const evaluations = [
      { receipt: a, configuration },
      { receipt: b, configuration },
      { receipt: { ...a, replayed: true }, configuration },
    ];
    const mappings = [map(a.runId, 'a'), map(a.runId, 'b'), map(b.runId, 'c')];
    const observations = [
      cost(a.runId, 'a', 'review-a', 10, { reservedMicros: 2 }),
      cost(b.runId, 'c', 'review-c', 5),
    ];
    const first = baselineCostComponentsReport({ evaluations, mappings, observations });
    const reordered = baselineCostComponentsReport({
      evaluations: [...evaluations].reverse(),
      mappings: [...mappings].reverse(),
      observations: [...observations].reverse(),
    });
    expect(reordered).toEqual(first);
    expect(first.groups[0]).toMatchObject({
      costPerPr: null,
      reserved: { totalMicros: 2, observedCases: 1, expectedCases: 3, complete: false },
    });
  });

  it('rejects conflicting review identities and component arithmetic overflow', () => {
    const r = receipt(1, ['a', 'b']);
    const base = {
      evaluations: [{ receipt: r, configuration }],
      mappings: [map(r.runId, 'a'), map(r.runId, 'b')],
      observations: [cost(r.runId, 'a', 'review-a', 1), cost(r.runId, 'b', ' review-a ', 1)],
    };
    expect(() => baselineCostComponentsReport(base)).toThrow(
      'Invalid or duplicate cost observation identity',
    );
    expect(() =>
      baselineCostComponentsReport({
        ...base,
        observations: [
          cost(r.runId, 'a', 'review-a', 1, { committedMicros: Number.MAX_SAFE_INTEGER }),
          cost(r.runId, 'b', 'review-b', 1, { committedMicros: 1 }),
        ],
      }),
    ).toThrow();
  });
});
