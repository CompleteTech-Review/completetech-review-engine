import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { baselineCostEvidenceReport } from '../src/baseline-cost-evidence.js';
import {
  reconcileBaselineRoster,
  type BaselineRosterEntry,
} from '../src/baseline-roster-reconciliation.js';

type Config = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const config = (preset: string, version = '1'): Config => ({
  mode: 'recorded-reference-v1',
  agent: 'agent',
  agentVersion: '1',
  preset,
  presetVersion: version,
  model: 'model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
});
const caseResult = (caseId: string, positives = true) => ({
  caseId,
  caseDigest: hash(caseId),
  headDigest: hash('head'),
  resultDigest: hash('result'),
  status: 'completed' as const,
  truePositives: positives ? 1 : 0,
  falsePositives: 0,
  falseNegatives: positives ? 0 : 1,
  blockingTruePositives: positives ? 1 : 0,
  blockingFalsePositives: 0,
  expectedFindings: 1,
  actualFindings: positives ? 1 : 0,
  clean: false,
  falseBlock: false,
  inlineComments: positives ? 1 : 0,
  elapsedMs: 10,
  inputTokens: 2,
  outputTokens: 1,
});
function receipt(
  id: number,
  c: Config,
  caseIds: string[],
  failed = false,
  positives = true,
): EvaluationReceipt {
  const results = caseIds.map((id) => caseResult(id, positives));
  const outcome = {
    status: failed ? ('failed' as const) : ('completed' as const),
    metrics: failed ? null : aggregateEvaluationScores(results),
  };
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
const entry = (c: Config): BaselineRosterEntry => ({
  corpusDigest: hash('corpus'),
  configuration: c,
});
const mapped = (r: EvaluationReceipt, caseId: string) => ({
  evaluationRunId: r.runId,
  caseId,
  repository: 'example/repo',
  pullRequestNumber: 3,
  preset: r.configuration.preset,
});
const observed = (r: EvaluationReceipt, caseId: string, amount = 0) => ({
  evaluationRunId: r.runId,
  caseId,
  reviewRunId: `review-${r.runId}-${caseId}`,
  completedAt: '2026-01-01T00:00:00Z',
  actualMicros: amount,
});

describe('baseline roster reconciliation', () => {
  it('separates absent preset, incomplete plus completed runs, undefined precision, missing mappings and unexpected versions', () => {
    const standard = config('standard');
    const partial = config('partial');
    const emptyPredictions = config('no-predictions');
    const otherVersion = config('unexpected', '2');
    const complete = receipt(1, partial, ['done', 'unmapped']);
    const failed = receipt(2, partial, ['failed-case'], true);
    const noPrediction = receipt(3, emptyPredictions, ['np'], false, false);
    const unrostered = receipt(4, otherVersion, ['other']);
    const report = baselineCostEvidenceReport({
      evaluations: [complete, failed, noPrediction, unrostered].map((r) => ({
        receipt: r,
        configuration: r.configuration as Config,
      })),
      mappings: [mapped(complete, 'done'), mapped(noPrediction, 'np'), mapped(unrostered, 'other')],
      observations: [observed(complete, 'done', 0), observed(unrostered, 'other', 12)],
    });
    const result = reconcileBaselineRoster(
      [entry(standard), entry(partial), entry(emptyPredictions)],
      report,
    );
    expect(result.missing.map((g) => g.configuration.preset)).toEqual(['standard']);
    expect(
      result.incomplete.map((g) => [
        g.configuration.preset,
        g.completedRuns,
        g.completedCases,
        g.incompleteRuns,
      ]),
    ).toEqual([['partial', 1, 2, 1]]);
    expect(result.undefinedPrecision[0]).toMatchObject({ precision: null, completedCases: 1 });
    expect(result.missingCostEvidence.map((g) => g.configuration.preset)).toEqual([
      'standard',
      'partial',
      'no-predictions',
    ]);
    expect(
      result.expected.find((g) => g.configuration.preset === 'partial')?.costCoverage,
    ).toMatchObject({ completedCases: 2, mappedCases: 1, observedCases: 1 });
    expect(result.unexpected.map((g) => g.configuration.presetVersion)).toEqual(['2']);
    expect(result.unexpected[0]?.costPerPr?.totalActualMicros).toBe(12);
    expect(
      result.expected.find((g) => g.configuration.preset === 'no-predictions')?.precisionStatus,
    ).toBe('undefined');
  });

  it('rejects duplicate roster keys while preserving every version distinction', () => {
    const c1 = config('same', '1');
    const c2 = config('same', '2');
    const report = baselineCostEvidenceReport({ evaluations: [], mappings: [], observations: [] });
    expect(() => reconcileBaselineRoster([entry(c1), entry(c1)], report)).toThrow(
      'Duplicate baseline roster key',
    );
    expect(reconcileBaselineRoster([entry(c1), entry(c2)], report).missing).toHaveLength(2);
  });

  it('is stable for shuffled inputs and receipt replay, retaining a measured zero', () => {
    const c = config('stable');
    const a = receipt(5, c, ['a']);
    const b = receipt(6, c, ['b']);
    const evaluations = [a, b, { ...a, replayed: true }].map((r) => ({
      receipt: r,
      configuration: c,
    }));
    const mappings = [mapped(a, 'a'), mapped(b, 'b')];
    const observations = [observed(a, 'a', 0), observed(b, 'b', 5)];
    const forward = baselineCostEvidenceReport({ evaluations, mappings, observations });
    const reversed = baselineCostEvidenceReport({
      evaluations: [...evaluations].reverse(),
      mappings: [...mappings].reverse(),
      observations: [...observations].reverse(),
    });
    expect(reconcileBaselineRoster([entry(c)], forward)).toEqual(
      reconcileBaselineRoster([entry(c)], reversed),
    );
    expect(forward.groups[0]).toMatchObject({
      completedRuns: 2,
      costPerPr: { totalActualMicros: 5, runs: 2 },
    });
    expect(reconcileBaselineRoster([entry(c)], forward).expected[0]?.costStatus).toBe('measured');
  });
});
