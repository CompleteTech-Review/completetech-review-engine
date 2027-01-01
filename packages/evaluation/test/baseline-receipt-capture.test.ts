import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { baselineCostEvidenceReport } from '../src/baseline-cost-evidence.js';
import { groupedReceiptReport } from '../src/grouped-receipt-report.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const digest = (value: string) => evaluationDocumentDigest(value);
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
function result(caseId: string): EvaluationCaseResult {
  return {
    caseId,
    caseDigest: digest(caseId),
    headDigest: digest('head'),
    resultDigest: digest('result'),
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
  };
}
function receipt(id: number, cases: string[], completed = true): EvaluationReceipt {
  const results = cases.map(result);
  const outcome = completed
    ? { status: 'completed' as const, metrics: aggregateEvaluationScores(results) }
    : { status: 'incomplete' as const, metrics: null };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: digest('corpus'),
    configurationDigest: evaluationDocumentDigest(config),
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
    evidenceDigest: evaluationDocumentDigest({
      outcome,
      results: [...results].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
    replayed: false,
  };
}
const entry = (value: EvaluationReceipt) => ({ receipt: value, configuration: config });
const mapping = (runId: string, caseId: string) => ({
  evaluationRunId: runId,
  caseId,
  repository: 'example/repo',
  pullRequestNumber: 7,
  preset: config.preset,
});
const observation = (runId: string, caseId: string, reviewRunId: string, actualMicros: number) => ({
  evaluationRunId: runId,
  caseId,
  reviewRunId,
  completedAt: '2026-01-02T03:04:05Z',
  actualMicros,
});

describe('baseline receipt capture', () => {
  it('rejects a changing evaluations property without invoking its getter', () => {
    const first = [entry(receipt(1, ['first']))];
    const second = [entry(receipt(2, ['second']))];
    let reads = 0;
    const input = {
      mappings: [mapping(first[0]!.receipt.runId, 'first')],
      observations: [observation(first[0]!.receipt.runId, 'first', 'review-first', 0)],
    } as Record<string, unknown>;
    Object.defineProperty(input, 'evaluations', {
      enumerable: true,
      get: () => (++reads === 1 ? first : second),
    });

    expect(() => baselineCostEvidenceReport(input as never)).toThrow(
      'Invalid baseline cost evidence input',
    );
    expect(reads).toBe(0);
  });

  it('rejects an evaluation array that can yield different rows on a later traversal', () => {
    const first = entry(receipt(1, ['first']));
    const second = entry(receipt(2, ['second']));
    let traversals = 0;
    const changing = new Proxy([first], {
      get(target, property, receiver) {
        if (property === Symbol.iterator) {
          traversals++;
          return (traversals === 1 ? [first] : [second])[Symbol.iterator].bind(
            traversals === 1 ? [first] : [second],
          );
        }
        return Reflect.get(target, property, receiver);
      },
    });
    expect(() =>
      baselineCostEvidenceReport({ evaluations: changing, mappings: [], observations: [] }),
    ).toThrow('Invalid baseline cost evidence rows');
    expect(traversals).toBe(0);
  });

  it('keeps precision and cost counts aligned for interleaved, replayed and incomplete runs', () => {
    const a = receipt(1, ['a1', 'a2']);
    const incomplete = receipt(2, ['ignored'], false);
    const b = receipt(3, ['b1']);
    const inputs = [
      entry(a),
      entry(incomplete),
      entry(b),
      { ...entry(a), receipt: { ...a, replayed: true } },
    ];
    const mappings = [mapping(a.runId, 'a1'), mapping(a.runId, 'a2'), mapping(b.runId, 'b1')];
    const observations = [
      observation(a.runId, 'a1', 'review-a1', 0),
      observation(a.runId, 'a2', 'review-a2', 20),
      observation(b.runId, 'b1', 'review-b1', 30),
    ];
    const report = baselineCostEvidenceReport({ evaluations: inputs, mappings, observations });
    const ordinary = groupedReceiptReport(inputs);
    const withoutCost = <
      T extends { costPerPr: unknown; costPerPrStatus: unknown; costCoverage?: unknown },
    >(
      group: T,
    ) => {
      const {
        costPerPr: _cost,
        costPerPrStatus: _status,
        costCoverage: _coverage,
        ...precision
      } = group;
      return precision;
    };
    expect(report.groups.map(withoutCost)).toEqual(ordinary.groups.map(withoutCost));
    expect(report.groups[0]).toMatchObject({
      completedRuns: 2,
      completedCases: 3,
      costCoverage: { completedCases: 3, mappedCases: 3, observedCases: 3, complete: true },
      costPerPr: { runs: 3, totalActualMicros: 50 },
      costPerPrStatus: 'measured',
    });
  });

  it('reports partial observations as incomplete while matching grouped receipt counts', () => {
    const complete = receipt(4, ['mapped', 'unmapped']);
    const incomplete = receipt(5, ['retained'], false);
    const inputs = [entry(complete), entry(incomplete)];
    const report = baselineCostEvidenceReport({
      evaluations: inputs,
      mappings: [mapping(complete.runId, 'mapped')],
      observations: [observation(complete.runId, 'mapped', 'review-mapped', 0)],
    });
    const ordinary = groupedReceiptReport(inputs);
    expect(report.groups[0]).toMatchObject({
      completedRuns: ordinary.groups[0]?.completedRuns,
      completedCases: ordinary.groups[0]?.completedCases,
      incompleteRuns: ordinary.groups[0]?.incompleteRuns,
      costCoverage: { completedCases: 2, mappedCases: 1, observedCases: 1, complete: false },
      costPerPr: null,
      costPerPrStatus: 'not_measured',
    });
  });
});
