import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import {
  recordedCatalogMeasurements,
  type RecordedCatalogMeasurementsInput,
} from '../src/recorded-catalog-measurements.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const digest = (value: string) => evaluationDocumentDigest(value);
const base: Config = {
  mode: 'recorded-reference-v1',
  agent: 'PipelineGuard',
  agentVersion: '18.4',
  preset: 'balanced',
  presetVersion: '3',
  model: 'review-model',
  modelVersion: '2026-09',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};
function result(id: string, tp: number, fp: number, fn: number): EvaluationCaseResult {
  return {
    caseId: id,
    caseDigest: digest(id),
    headDigest: digest('head'),
    resultDigest: digest(`${id}-result`),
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
    inputTokens: 1,
    outputTokens: 1,
  };
}
function receipt(
  id: number,
  rs: EvaluationCaseResult[],
  config = base,
  status: 'completed' | 'failed' = 'completed',
): EvaluationReceipt {
  const outcome = {
    status,
    metrics: status === 'completed' ? aggregateEvaluationScores(rs) : null,
  };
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
    results: rs,
    evidenceDigest: evaluationDocumentDigest({
      outcome,
      results: [...rs].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
    replayed: false,
  };
}
const input = (
  evaluations: EvaluationReceipt[],
  overrides: Partial<RecordedCatalogMeasurementsInput> = {},
): RecordedCatalogMeasurementsInput => ({
  evaluations: evaluations.map((receipt) => ({
    receipt,
    configuration: receipt.configuration as Config,
  })),
  floor: {
    agentKey: 'pipeline-guard',
    floorRevision: 'floor-1',
    corpusRevision: 'golden-7',
    specialistRevision: 'specialist-18.4',
    minimumPrecision: 0.8,
    minimumRecall: 0.8,
  },
  cohort: {
    agent: 'PipelineGuard',
    agentVersion: '18.4',
    preset: 'balanced',
    presetVersion: '3',
    model: 'review-model',
    modelVersion: '2026-09',
  },
  corpusDigest: digest('corpus'),
  corpusRevision: 'golden-7',
  specialistRevision: 'specialist-18.4',
  ...overrides,
});

describe('recorded catalog measurements', () => {
  it('measures exact floor boundaries from the one selected completed group', () => {
    const report = recordedCatalogMeasurements(input([receipt(1, [result('a', 4, 1, 1)])]));
    expect(
      report.coverage.entries.find(({ agentKey }) => agentKey === 'pipeline-guard'),
    ).toMatchObject({ status: 'measured_success', precision: 0.8, recall: 0.8 });
    expect(report.evidence.status).toBe('measured');
  });

  it('measures a separately pinned TestPilot cohort', () => {
    const config: Config = {
      ...base,
      agent: 'TestPilot',
      agentVersion: '16.2',
      model: 'test-model',
      modelVersion: '2026-11',
    };
    const report = recordedCatalogMeasurements(
      input([receipt(7, [result('test-case', 3, 1, 1)], config)], {
        floor: {
          agentKey: 'test-pilot',
          floorRevision: 'floor-test-1',
          corpusRevision: 'golden-7',
          specialistRevision: 'specialist-16.2',
          minimumPrecision: 0.75,
          minimumRecall: 0.75,
        },
        cohort: {
          agent: 'TestPilot',
          agentVersion: '16.2',
          preset: 'balanced',
          presetVersion: '3',
          model: 'test-model',
          modelVersion: '2026-11',
        },
        specialistRevision: 'specialist-16.2',
      }),
    );
    expect(report.coverage.entries.find(({ agentKey }) => agentKey === 'test-pilot')).toMatchObject(
      {
        status: 'measured_success',
        precision: 0.75,
        recall: 0.75,
      },
    );
  });

  it('keeps a recall miss below floor despite good precision', () => {
    const report = recordedCatalogMeasurements(input([receipt(2, [result('a', 9, 1, 9)])]));
    expect(
      report.coverage.entries.find(({ agentKey }) => agentKey === 'pipeline-guard')?.status,
    ).toBe('below_target');
  });

  it('does not pool different model versions and exposes incomplete or absent evidence', () => {
    const otherModel = { ...base, modelVersion: '2026-10' };
    const mixed = recordedCatalogMeasurements(
      input([receipt(3, [result('a', 1, 0, 0)]), receipt(4, [result('b', 9, 0, 0)], otherModel)]),
    );
    expect(mixed.evidence.status).toBe('measured');
    expect(mixed.measurements[0]?.truePositives).toBe(1);
    const incomplete = recordedCatalogMeasurements(
      input([receipt(5, [result('c', 1, 0, 0)], base, 'failed')]),
    );
    expect(incomplete.evidence.status).toBe('incomplete');
    expect(
      incomplete.coverage.entries.find(({ agentKey }) => agentKey === 'pipeline-guard')?.status,
    ).toBe('missing_measurement');
    const absent = recordedCatalogMeasurements(input([]));
    expect(absent.evidence.status).toBe('missing');
  });

  it('retains selected evidence with a zero denominator as unusable and rejects non-independent pins', () => {
    const report = recordedCatalogMeasurements(input([receipt(6, [result('d', 0, 0, 2)])]));
    expect(report.evidence.status).toBe('unusable_denominator');
    expect(report.measurements).toEqual([]);
    expect(() => recordedCatalogMeasurements(input([], { corpusDigest: '' }))).toThrow();
  });
});
