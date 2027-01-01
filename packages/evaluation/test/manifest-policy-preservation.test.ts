import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import {
  evaluateManifestRegressionMatrix,
  type ManifestRegressionMatrixInput,
} from '../src/manifest-regression-matrix.js';
import { comparePrecision, type RegressionPolicy } from '../src/regression-policy.js';

const changedKeys = [
  {
    key: 'access-first',
    agentId: 'access-first',
    baselineVersion: '1.0.0',
    candidateVersion: '2.0.0',
  },
  {
    key: 'data-guard',
    agentId: 'data-guard',
    baselineVersion: '1.0.0',
    candidateVersion: '1.1.0',
  },
];

function receipt(runId: string, agent: string, agentVersion: string, precision = 0.8) {
  const configuration = {
    mode: 'recorded-reference-v1',
    agent,
    agentVersion,
    preset: 'default',
    presetVersion: '1.0.0',
    model: 'mock',
    modelVersion: '1.0.0',
    perCaseTimeoutMs: 1000,
    totalTimeoutMs: 5000,
  } as const;
  const truePositives = Math.round(precision * 100);
  const falsePositives = 100 - truePositives;
  const results: EvaluationCaseResult[] = [
    {
      caseId: 'case-0',
      caseDigest: evaluationDocumentDigest('case-0'),
      headDigest: evaluationDocumentDigest('head-0'),
      resultDigest: evaluationDocumentDigest(`result-${runId}-0`),
      status: 'completed',
      truePositives,
      falsePositives,
      falseNegatives: 1,
      blockingTruePositives: truePositives,
      blockingFalsePositives: falsePositives,
      expectedFindings: truePositives + 1,
      actualFindings: truePositives + falsePositives,
      clean: false,
      falseBlock: false,
      inlineComments: truePositives + falsePositives,
      elapsedMs: 10,
      inputTokens: 5,
      outputTokens: 3,
    },
  ];
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  return {
    runId: `00000000-0000-4000-8000-${evaluationDocumentDigest(runId).slice(-12)}`,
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

function setup(
  policy: RegressionPolicy = { version: 1, maxPrecisionDecline: 0.05 },
  candidatePrecisions: readonly [number, number] = [0.8, 0.8],
): ManifestRegressionMatrixInput {
  const candidates = changedKeys.map(({ key, agentId, candidateVersion }) => ({
    key,
    agentId,
    version: candidateVersion,
    agentVersion: '1.0.0',
    provenanceDigest: 'c'.repeat(64),
  }));
  const evaluations = changedKeys.map(({ key, agentId, baselineVersion }, index) => ({
    key,
    baseline: receipt(`${key}-before`, agentId, baselineVersion, 0.8),
    candidate: receipt(`${key}-after`, agentId, '1.0.0', candidatePrecisions[index]!),
  }));
  const bindings = evaluations.map((pair, index) => ({
    key: pair.key,
    agentId: changedKeys[index]!.agentId,
    baselineVersion: changedKeys[index]!.baselineVersion,
    candidateVersion: changedKeys[index]!.candidateVersion,
    baselineAgentVersion: changedKeys[index]!.baselineVersion,
    candidateAgentVersion: candidates[index]!.agentVersion,
    baselineReceiptDigest: evaluationDocumentDigest(pair.baseline),
    candidateReceiptDigest: evaluationDocumentDigest(pair.candidate),
    candidateProvenanceDigest: candidates[index]!.provenanceDigest,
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

describe('manifest regression matrix policy preservation', () => {
  it('fails closed when policy is missing, undefined, null, or not a plain object', () => {
    const base = setup();
    const missing = { ...base } as Record<string, unknown>;
    delete missing['policy'];
    expect(
      evaluateManifestRegressionMatrix(missing as unknown as ManifestRegressionMatrixInput),
    ).toEqual({ status: 'failed', entries: [] });

    for (const invalidPolicy of [undefined, null, [], '0.1', 0.1]) {
      expect(
        evaluateManifestRegressionMatrix({
          ...base,
          policy: invalidPolicy as unknown as RegressionPolicy,
        }),
      ).toEqual({ status: 'failed', entries: [] });
    }
  });

  it('rejects accessor-backed policy properties without invoking getters', () => {
    const base = setup();
    let outerAccessed = false;
    const withOuterAccessor = { ...base } as Record<string, unknown>;
    Object.defineProperty(withOuterAccessor, 'policy', {
      enumerable: true,
      get() {
        outerAccessed = true;
        return { version: 1, maxPrecisionDecline: 0.1 };
      },
    });
    expect(
      evaluateManifestRegressionMatrix(
        withOuterAccessor as unknown as ManifestRegressionMatrixInput,
      ),
    ).toEqual({ status: 'failed', entries: [] });
    expect(outerAccessed).toBe(false);

    let innerAccessed = false;
    const innerPolicy = { version: 1 as const };
    Object.defineProperty(innerPolicy, 'maxPrecisionDecline', {
      enumerable: true,
      get() {
        innerAccessed = true;
        return 0.1;
      },
    });
    expect(
      evaluateManifestRegressionMatrix({
        ...base,
        policy: innerPolicy as unknown as RegressionPolicy,
      }),
    ).toEqual({ status: 'failed', entries: [] });
    expect(innerAccessed).toBe(false);
  });

  it('rejects non-canonical policy toJSON hooks without invoking them', () => {
    const base = setup({ version: 1, maxPrecisionDecline: 0 }, [0.75, 0.8]);
    let invoked = false;
    const sneakyPolicy = {
      version: 1 as const,
      maxPrecisionDecline: 0,
      toJSON() {
        invoked = true;
        return { version: 1, maxPrecisionDecline: 0.5 };
      },
    };
    expect(
      evaluateManifestRegressionMatrix({
        ...base,
        policy: sneakyPolicy as unknown as RegressionPolicy,
      }),
    ).toEqual({ status: 'failed', entries: [] });
    expect(invoked).toBe(false);
  });

  it('preserves the original canonical policy if outer input toJSON replaces it', () => {
    const originalPolicy = { version: 1, maxPrecisionDecline: 0 } as const;
    const base = setup(originalPolicy, [0.75, 0.8]);
    const wrapped = {
      ...base,
      toJSON() {
        return {
          ...base,
          policy: { version: 1, maxPrecisionDecline: 0.5 },
        };
      },
    };
    const result = evaluateManifestRegressionMatrix(wrapped);
    expect(result.status).toBe('failed');
    expect(result.entries.map((entry) => entry.status)).toEqual(['regressed', 'passed']);
    expect(result.entries.map((entry) => entry.comparison?.policy)).toEqual([
      originalPolicy,
      originalPolicy,
    ]);
  });

  it('reports the identical supplied tolerance on every comparable row in a multi-key matrix', () => {
    const policy = { version: 1, maxPrecisionDecline: 0.05 } as const;
    const result = evaluateManifestRegressionMatrix(setup(policy, [0.75, 0.78]));
    expect(result.status).toBe('passed');
    expect(result.entries).toHaveLength(2);
    expect(result.entries.map((entry) => entry.status)).toEqual(['passed', 'passed']);
    expect(result.entries.map((entry) => entry.comparison?.policy)).toEqual([policy, policy]);
  });

  it('preserves the existing fail-closed result for unsupported policy versions', () => {
    const unsupported = { version: 2, maxPrecisionDecline: 0.1 } as unknown as RegressionPolicy;
    const result = evaluateManifestRegressionMatrix(setup(unsupported));
    expect(result.status).toBe('failed');
    expect(result.entries).toEqual([
      {
        key: 'access-first',
        agentId: 'access-first',
        candidateVersion: '2.0.0',
        status: 'missing_evidence',
        comparison: null,
      },
      {
        key: 'data-guard',
        agentId: 'data-guard',
        candidateVersion: '1.1.0',
        status: 'missing_evidence',
        comparison: null,
      },
    ]);
  });

  it('keeps the standalone comparePrecision default tolerance unchanged', () => {
    const baseline = receipt('standalone-base', 'access-first', '1.0.0', 0.8);
    const candidate = receipt('standalone-cand', 'access-first', '1.0.0', 0.79);
    expect(comparePrecision(candidate, baseline)).toEqual({
      status: 'regressed',
      policy: { version: 1, maxPrecisionDecline: 0 },
    });
  });
});
