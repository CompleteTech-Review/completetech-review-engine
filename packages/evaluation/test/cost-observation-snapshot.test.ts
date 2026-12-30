import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { baselineCostEvidenceReport } from '../src/baseline-cost-evidence.js';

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
const result: EvaluationCaseResult = {
  caseId: 'case-a',
  caseDigest: hash('case-a'),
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
};
const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores([result]) };
const receipt: EvaluationReceipt = {
  runId: '00000000-0000-4000-8000-000000000001',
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
  results: [result],
  evidenceDigest: evaluationDocumentDigest({ outcome, results: [result] }),
  replayed: false,
};
const mapping = {
  evaluationRunId: receipt.runId,
  caseId: result.caseId,
  repository: 'example/repo',
  pullRequestNumber: 42,
  preset: config.preset,
};
const observation = {
  evaluationRunId: receipt.runId,
  caseId: result.caseId,
  reviewRunId: 'review-a',
  completedAt: '2026-01-02T03:04:05Z',
  actualMicros: 0,
};
const report = (
  mappings: readonly unknown[] = [mapping],
  observations: readonly unknown[] = [observation],
) =>
  baselineCostEvidenceReport({
    evaluations: [{ receipt, configuration: config }],
    mappings: mappings as never,
    observations: observations as never,
  });

describe('cost observation snapshots', () => {
  it('rejects accessors and serialization hooks without invoking them', () => {
    let mappingAccessorCalled = false;
    const accessorMapping = { ...mapping };
    Object.defineProperty(accessorMapping, 'repository', {
      enumerable: true,
      get() {
        mappingAccessorCalled = true;
        return 'unrelated/repo';
      },
    });
    expect(() => report([accessorMapping])).toThrow();
    expect(mappingAccessorCalled).toBe(false);

    let observationHookCalled = false;
    const hookedObservation = {
      ...observation,
      toJSON() {
        observationHookCalled = true;
        return { ...observation, actualMicros: 999 };
      },
    };
    expect(() => report([mapping], [hookedObservation])).toThrow();
    expect(observationHookCalled).toBe(false);
  });

  it('rejects sparse rows and non finite optional or actual amounts before serialization', () => {
    const sparse: unknown[] = [];
    sparse.length = 1;
    expect(() => report(sparse)).toThrow();
    expect(() =>
      report([mapping], [{ ...observation, actualMicros: Number.POSITIVE_INFINITY }]),
    ).toThrow();
    expect(() => report([mapping], [{ ...observation, committedMicros: Number.NaN }])).toThrow();
    expect(() =>
      report([mapping], [{ ...observation, reservedMicros: Number.NEGATIVE_INFINITY }]),
    ).toThrow();
  });

  it('preserves a valid observed zero as measured cost', () => {
    expect(report().groups[0]).toMatchObject({
      costCoverage: { completedCases: 1, mappedCases: 1, observedCases: 1, complete: true },
      costPerPr: { runs: 1, totalActualMicros: 0, averageActualMicros: 0 },
      costPerPrStatus: 'measured',
    });
  });

  it('validates large mapping and observation collections row by row', () => {
    const evaluations = Array.from({ length: 128 }, (_, runIndex) => {
      const results = Array.from({ length: 8 }, (_, caseIndex) => ({
        ...result,
        caseId: `case-${caseIndex}`,
      }));
      const largeOutcome = {
        status: 'completed' as const,
        metrics: aggregateEvaluationScores(results),
      };
      const runId = `00000000-0000-4000-8000-${String(runIndex + 1).padStart(12, '0')}`;
      const largeReceipt: EvaluationReceipt = {
        ...receipt,
        runId,
        outcome: largeOutcome,
        results,
        evidenceDigest: evaluationDocumentDigest({ outcome: largeOutcome, results }),
      };
      return { receipt: largeReceipt, configuration: config };
    });
    const mappings = evaluations.flatMap(({ receipt: rowReceipt }) =>
      rowReceipt.results.map((row, index) => ({
        evaluationRunId: rowReceipt.runId,
        caseId: row.caseId,
        repository: 'example/repo',
        pullRequestNumber: index + 1,
        preset: config.preset,
      })),
    );
    const observations = evaluations.flatMap(({ receipt: rowReceipt }) =>
      rowReceipt.results.map((row) => ({
        evaluationRunId: rowReceipt.runId,
        caseId: row.caseId,
        reviewRunId: `review-${rowReceipt.runId}-${row.caseId}`,
        completedAt: '2026-01-02T03:04:05Z',
        actualMicros: 0,
      })),
    );

    const largeReport = baselineCostEvidenceReport({
      evaluations,
      mappings,
      observations,
    });

    expect(largeReport.groups[0]).toMatchObject({
      costCoverage: {
        completedCases: 1024,
        mappedCases: 1024,
        observedCases: 1024,
        complete: true,
      },
      costPerPr: { runs: 1024, totalActualMicros: 0 },
      costPerPrStatus: 'measured',
    });
  });
});
