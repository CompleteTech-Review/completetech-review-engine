import { describe, expect, it } from 'vitest';
import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
import {
  evaluateManifestRegressionMatrix,
  type ManifestRegressionMatrixInput,
} from '../src/manifest-regression-matrix.js';
import { aggregateEvaluationScores } from '../src/scoring.js';

const policy = { version: 1, maxPrecisionDecline: 0.1 } as const;

function receipt(run: string, agentVersion: string) {
  const configuration = {
    mode: 'recorded-reference-v1',
    agent: 'matrix-agent',
    agentVersion,
    preset: 'default',
    presetVersion: '1.0.0',
    model: 'mock',
    modelVersion: '1.0.0',
    perCaseTimeoutMs: 1000,
    totalTimeoutMs: 5000,
  } as const;
  const results = [
    {
      caseId: 'case-1',
      caseDigest: evaluationDocumentDigest('case-1'),
      headDigest: evaluationDocumentDigest('head-1'),
      resultDigest: evaluationDocumentDigest(`result-${run}`),
      status: 'completed' as const,
      truePositives: 8,
      falsePositives: 2,
      falseNegatives: 1,
      blockingTruePositives: 8,
      blockingFalsePositives: 2,
      expectedFindings: 9,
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
    runId: `00000000-0000-4000-8000-${run.padStart(12, '0')}`,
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
  } satisfies EvaluationReceipt;
}

function matrix(count: number): ManifestRegressionMatrixInput {
  const changedKeys = Array.from({ length: count }, (_, index) => ({
    key: `matrix-${index}`,
    agentId: 'matrix-agent',
    baselineVersion: '1.0.0',
    candidateVersion: '2.0.0',
  }));
  const candidates = changedKeys.map(({ key }) => ({
    key,
    agentId: 'matrix-agent',
    version: '2.0.0',
    agentVersion: '1.0.0',
    provenanceDigest: 'c'.repeat(64),
  }));
  const evaluations = changedKeys.map(({ key }, index) => ({
    key,
    baseline: receipt(String(index * 2 + 1), '1.0.0'),
    candidate: receipt(String(index * 2 + 2), '1.0.0'),
  }));
  const bindings = evaluations.map(({ key, baseline, candidate }) => ({
    key,
    agentId: 'matrix-agent',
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
    conformance: changedKeys.map(({ key }) => ({ key, version: '2.0.0', passed: true })),
    evaluations,
    bindings,
    policy,
  };
}

describe('manifest matrix input bounds', () => {
  it.each(['changedKeys', 'candidates', 'conformance', 'evaluations', 'bindings'] as const)(
    'rejects an oversized %s collection without reading its entries',
    (collection) => {
      const input = matrix(1);
      const oversized = new Array(1001);
      Object.defineProperty(oversized, 0, {
        get() {
          throw new Error('entry must not be read');
        },
      });
      const result = evaluateManifestRegressionMatrix({ ...input, [collection]: oversized });
      expect(result).toEqual({ status: 'failed', entries: [] });
    },
  );

  it('accepts a valid matrix at the 1,000-key boundary', () => {
    const result = evaluateManifestRegressionMatrix(matrix(1000));
    expect(result.status).toBe('passed');
    expect(result.entries).toHaveLength(1000);
  });

  it('retains the final key diagnostic when its receipt pair is missing', () => {
    const input = matrix(1000);
    const result = evaluateManifestRegressionMatrix({
      ...input,
      evaluations: input.evaluations.slice(0, -1),
    });
    expect(result.status).toBe('failed');
    expect(result.entries).toHaveLength(1000);
    expect(result.entries.at(-1)).toMatchObject({ key: 'matrix-999', status: 'missing_evidence' });
  });

  it('rejects sparse collections through the failure contract', () => {
    const input = matrix(2);
    const candidates = new Array(input.candidates.length);
    candidates[0] = input.candidates[0];
    expect(evaluateManifestRegressionMatrix({ ...input, candidates })).toEqual({
      status: 'failed',
      entries: [],
    });
  });
});
