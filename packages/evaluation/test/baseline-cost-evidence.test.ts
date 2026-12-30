import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
  type EvaluationConfiguration,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { baselineCostEvidenceReport } from '../src/baseline-cost-evidence.js';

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
const caseResult = (caseId: string): EvaluationCaseResult => ({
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
function receipt(
  id: number,
  results: EvaluationCaseResult[],
  presetConfig = configuration,
  failed = false,
): EvaluationReceipt {
  const outcome = {
    status: failed ? ('failed' as const) : ('completed' as const),
    metrics: failed ? null : aggregateEvaluationScores(results),
  };
  return {
    runId: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
    configurationDigest: evaluationDocumentDigest(presetConfig),
    configuration: presetConfig,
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
const evaluation = (r: EvaluationReceipt, c = configuration) => ({ receipt: r, configuration: c });
const mapping = (runId: string, caseId: string, preset = configuration.preset) => ({
  evaluationRunId: runId,
  caseId,
  repository: 'example/repo',
  pullRequestNumber: 42,
  preset,
});
const observation = (runId: string, caseId: string, reviewRunId: string, actualMicros: number) => ({
  evaluationRunId: runId,
  caseId,
  reviewRunId,
  completedAt: '2026-01-02T03:04:05Z',
  actualMicros,
});

describe('baseline cost evidence', () => {
  it('reports exact-preset costs across multiple runs of the same PR and separate configurations', () => {
    const deep = { ...configuration, preset: 'deep', presetVersion: '2' };
    const a = receipt(1, [caseResult('a'), caseResult('b')]);
    const b = receipt(2, [caseResult('c')]);
    const c = receipt(3, [caseResult('d')], deep);
    const report = baselineCostEvidenceReport({
      evaluations: [evaluation(a), evaluation(b), evaluation(c, deep)],
      mappings: [
        mapping(a.runId, 'a'),
        mapping(a.runId, 'b'),
        mapping(b.runId, 'c'),
        mapping(c.runId, 'd', 'deep'),
      ],
      observations: [
        observation(a.runId, 'a', 'review-a', 10),
        observation(a.runId, 'b', 'review-b', 20),
        observation(b.runId, 'c', 'review-c', 30),
        observation(c.runId, 'd', 'review-d', 0),
      ],
    });
    expect(report.groups).toHaveLength(2);
    expect(report.groups.find((group) => group.configuration.preset === 'standard')).toMatchObject({
      costCoverage: { completedCases: 3, mappedCases: 3, observedCases: 3, complete: true },
      costPerPr: {
        preset: 'standard',
        pullRequests: 1,
        runs: 3,
        totalActualMicros: 60,
        averageActualMicros: 60,
      },
      costPerPrStatus: 'measured',
    });
    expect(
      report.groups.find((group) => group.configuration.preset === 'deep')?.costPerPr,
    ).toMatchObject({
      preset: 'deep',
      totalActualMicros: 0,
      averageActualMicros: 0,
    });
  });

  it('keeps costs unmeasured when a completed case lacks its mapping or observation', () => {
    const r = receipt(1, [caseResult('a'), caseResult('b')]);
    const report = baselineCostEvidenceReport({
      evaluations: [evaluation(r)],
      mappings: [mapping(r.runId, 'a')],
      observations: [observation(r.runId, 'a', 'review-a', 10)],
    });
    expect(report.groups[0]).toMatchObject({
      costCoverage: { completedCases: 2, mappedCases: 1, observedCases: 1, complete: false },
      costPerPr: null,
      costPerPrStatus: 'not_measured',
    });
  });

  it('rejects duplicate and conflicting mapping or observation identities and preset mismatches', () => {
    const r = receipt(1, [caseResult('a')]);
    const map = mapping(r.runId, 'a');
    const cost = observation(r.runId, 'a', 'review-a', 10);
    const base = { evaluations: [evaluation(r)], mappings: [map], observations: [cost] };
    expect(() => baselineCostEvidenceReport({ ...base, mappings: [map, map] })).toThrow();
    expect(() =>
      baselineCostEvidenceReport({
        ...base,
        mappings: [map, { ...map, pullRequestNumber: 43 }],
      }),
    ).toThrow();
    expect(() =>
      baselineCostEvidenceReport({ ...base, mappings: [{ ...map, preset: 'deep' }] }),
    ).toThrow();
    expect(() =>
      baselineCostEvidenceReport({
        ...base,
        observations: [cost, { ...cost, reviewRunId: 'review-b' }],
      }),
    ).toThrow();
    expect(() =>
      baselineCostEvidenceReport({
        ...base,
        observations: [cost, { ...cost, evaluationRunId: 'missing' }],
      }),
    ).toThrow();
  });

  it('rejects review-run IDs that duplicate after trimming across preset groups', () => {
    const deep = { ...configuration, preset: 'deep', presetVersion: '2' };
    const standardReceipt = receipt(1, [caseResult('standard-case')]);
    const deepReceipt = receipt(2, [caseResult('deep-case')], deep);
    expect(() =>
      baselineCostEvidenceReport({
        evaluations: [evaluation(standardReceipt), evaluation(deepReceipt, deep)],
        mappings: [
          mapping(standardReceipt.runId, 'standard-case'),
          mapping(deepReceipt.runId, 'deep-case', 'deep'),
        ],
        observations: [
          observation(standardReceipt.runId, 'standard-case', 'review-1', 10),
          observation(deepReceipt.runId, 'deep-case', ' review-1 ', 10),
        ],
      }),
    ).toThrow('Invalid or duplicate cost observation identity');
  });

  it('refuses mappings and observations for failed runs', () => {
    const failed = receipt(1, [caseResult('a')], configuration, true);
    expect(() =>
      baselineCostEvidenceReport({
        evaluations: [evaluation(failed)],
        mappings: [mapping(failed.runId, 'a')],
        observations: [],
      }),
    ).toThrow();
  });
});
