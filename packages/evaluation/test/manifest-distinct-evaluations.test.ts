import { describe, expect, it } from 'vitest';
import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import {
  evaluateManifestRegressionMatrix,
  type ManifestRegressionMatrixInput,
} from '../src/manifest-regression-matrix.js';

const policy = { version: 1, maxPrecisionDecline: 0.1 } as const;

function receipt(run: string, agent: string): EvaluationReceipt {
  const configuration = {
    mode: 'recorded-reference-v1' as const,
    agent,
    agentVersion: '1.0.0',
    preset: 'default',
    presetVersion: '1.0.0',
    model: 'mock',
    modelVersion: '1.0.0',
    perCaseTimeoutMs: 1000,
    totalTimeoutMs: 5000,
  };
  const results = [
    {
      caseId: 'case-1',
      caseDigest: evaluationDocumentDigest('case-1'),
      headDigest: evaluationDocumentDigest('head-1'),
      resultDigest: evaluationDocumentDigest(`result-${run}`),
      status: 'completed' as const,
      truePositives: 8,
      falsePositives: 2,
      falseNegatives: 2,
      blockingTruePositives: 8,
      blockingFalsePositives: 2,
      expectedFindings: 10,
      actualFindings: 10,
      clean: false,
      falseBlock: false,
      inlineComments: 10,
      elapsedMs: 10,
      inputTokens: 5,
      outputTokens: 3,
    },
  ];
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  return {
    runId: `00000000-0000-4000-8000-${evaluationDocumentDigest(run).slice(-12)}`,
    baselineRunId: null,
    epoch: '1',
    results,
    evidenceDigest: evaluationDocumentDigest({ outcome, results }),
    replayed: false,
    corpusDigest: 'a'.repeat(64),
    configurationDigest: evaluationDocumentDigest(configuration),
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: 'b'.repeat(64),
    },
    outcome,
  };
}

function setup(): ManifestRegressionMatrixInput {
  const changedKeys = ['alpha', 'zeta'].map((key) => ({
    key,
    agentId: key,
    baselineVersion: '1.0.0',
    candidateVersion: '2.0.0',
  }));
  const candidates = changedKeys.map(({ key, agentId, candidateVersion }) => ({
    key,
    agentId,
    version: candidateVersion,
    agentVersion: '1.0.0',
    provenanceDigest: 'c'.repeat(64),
  }));
  const evaluations = changedKeys.map(({ key, agentId }) => ({
    key,
    baseline: receipt(`${key}-baseline`, agentId),
    candidate: receipt(`${key}-candidate`, agentId),
  }));
  const bindings = evaluations.map(({ key, baseline, candidate }) => ({
    key,
    agentId: key,
    baselineVersion: '1.0.0',
    candidateVersion: '2.0.0',
    baselineAgentVersion: '1.0.0',
    candidateAgentVersion: '1.0.0',
    baselineReceiptDigest: evaluationDocumentDigest(baseline),
    candidateReceiptDigest: evaluationDocumentDigest(candidate),
    candidateProvenanceDigest: 'c'.repeat(64),
  }));
  return {
    changedKeys,
    candidates,
    conformance: candidates.map(({ key, version }) => ({ key, version, passed: true })),
    evaluations,
    bindings,
    policy,
  };
}

function bindPair(input: ManifestRegressionMatrixInput, key: string, candidate: EvaluationReceipt) {
  return {
    ...input,
    evaluations: input.evaluations.map((pair) =>
      pair.key === key ? { ...pair, candidate } : pair,
    ),
    bindings: input.bindings.map((binding) =>
      binding.key === key
        ? { ...binding, candidateReceiptDigest: evaluationDocumentDigest(candidate) }
        : binding,
    ),
  };
}

describe('manifest matrix distinct evaluations', () => {
  it('passes a valid pair with distinct run IDs', () => {
    const result = evaluateManifestRegressionMatrix(setup());
    expect(result.status).toBe('passed');
    expect(result.entries.map(({ key, status }) => [key, status])).toEqual([
      ['alpha', 'passed'],
      ['zeta', 'passed'],
    ]);
  });

  it('rejects self comparisons when replay or evidence differs and digests are rebound', () => {
    const input = setup();
    const baseline = input.evaluations[0]!.baseline;
    const selfResult = evaluateManifestRegressionMatrix(bindPair(input, 'alpha', baseline));
    expect(selfResult.entries.map(({ key, status }) => [key, status])).toEqual([
      ['alpha', 'missing_evidence'],
      ['zeta', 'passed'],
    ]);

    const replayCopy = { ...baseline, replayed: true };
    const replayResult = evaluateManifestRegressionMatrix(bindPair(input, 'alpha', replayCopy));
    expect(replayResult.status).toBe('failed');
    expect(replayResult.entries.map(({ key, status }) => [key, status])).toEqual([
      ['alpha', 'missing_evidence'],
      ['zeta', 'passed'],
    ]);

    const alteredResults = baseline.results.map((result) => ({
      ...result,
      resultDigest: evaluationDocumentDigest('different recorded result'),
    }));
    const evidenceCopy = {
      ...baseline,
      results: alteredResults,
      evidenceDigest: evaluationDocumentDigest({
        outcome: baseline.outcome,
        results: alteredResults,
      }),
    };
    const evidenceResult = evaluateManifestRegressionMatrix(bindPair(input, 'alpha', evidenceCopy));
    expect(evidenceResult.status).toBe('failed');
    expect(evidenceResult.entries.map(({ key, status }) => [key, status])).toEqual([
      ['alpha', 'missing_evidence'],
      ['zeta', 'passed'],
    ]);
  });

  it('fails the whole matrix when a distinct-run receipt has invalid evidence', () => {
    const input = setup();
    const pair = input.evaluations.find(({ key }) => key === 'alpha')!;
    const candidate = { ...pair.candidate, evidenceDigest: 'd'.repeat(64) };
    const result = evaluateManifestRegressionMatrix(bindPair(input, 'alpha', candidate));

    expect(result).toEqual({ status: 'failed', entries: [] });
  });
});
