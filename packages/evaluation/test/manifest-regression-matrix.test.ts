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

const policy = { version: 1, maxPrecisionDecline: 0.1 } as const;
const changedKeys = [
  {
    key: 'access-first',
    agentId: 'access-first',
    baselineVersion: '1.0.0',
    candidateVersion: '2.0.0',
  },
  { key: 'data-guard', agentId: 'data-guard', baselineVersion: '1.0.0', candidateVersion: '1.1.0' },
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
  const caseCount = 1;
  const tp = Math.round(precision * 100);
  const results: EvaluationCaseResult[] = Array.from({ length: caseCount }, (_, index) => {
    const truePositives = index === 0 ? tp : 0;
    const falsePositives = index === 0 ? 100 - tp : 0;
    return {
      caseId: `case-${index}`,
      caseDigest: evaluationDocumentDigest(`case-${index}`),
      headDigest: evaluationDocumentDigest(`head-${index}`),
      resultDigest: evaluationDocumentDigest(`result-${runId}-${index}`),
      status: 'completed',
      truePositives,
      falsePositives,
      falseNegatives: index === 0 ? 100 - truePositives : 0,
      blockingTruePositives: truePositives,
      blockingFalsePositives: falsePositives,
      expectedFindings: index === 0 ? 100 : 0,
      actualFindings: truePositives + falsePositives,
      clean: index !== 0 && truePositives === 0,
      falseBlock: index !== 0 && truePositives === 0,
      inlineComments: truePositives + falsePositives,
      elapsedMs: 10,
      inputTokens: 5,
      outputTokens: 3,
    };
  });
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  return {
    runId: `00000000-0000-4000-8000-${evaluationDocumentDigest(runId).slice(-12)}`,
    baselineRunId: null,
    epoch: '1',
    results,
    evidenceDigest: evaluationDocumentDigest({
      outcome,
      results: [...results].sort((a, b) => a.caseId.localeCompare(b.caseId)),
    }),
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
function setup(): ManifestRegressionMatrixInput {
  const candidates = changedKeys.map(({ key, agentId, candidateVersion }) => ({
    key,
    agentId,
    version: candidateVersion,
    agentVersion: '1.0.0',
    provenanceDigest: 'c'.repeat(64),
  }));
  const evaluations = changedKeys.map(({ key, agentId, baselineVersion }) => ({
    key,
    baseline: receipt(`${key}-before`, agentId, baselineVersion),
    candidate: receipt(`${key}-after`, agentId, '1.0.0'),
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
function withEvaluations(
  input: ManifestRegressionMatrixInput,
  evaluations: ManifestRegressionMatrixInput['evaluations'],
): ManifestRegressionMatrixInput {
  return {
    ...input,
    evaluations,
    bindings: input.bindings.map((binding) => {
      const pair = evaluations.find(({ key }) => key === binding.key)!;
      return {
        ...binding,
        baselineReceiptDigest: evaluationDocumentDigest(pair.baseline),
        candidateReceiptDigest: evaluationDocumentDigest(pair.candidate),
      };
    }),
  };
}

describe('manifest regression matrix', () => {
  it('passes a changed manifest revision when both receipts use the same configuration', () => {
    const result = evaluateManifestRegressionMatrix(setup());
    expect(result.status).toBe('passed');
    expect(result.entries.map((entry) => entry.status)).toEqual(['passed', 'passed']);
  });

  it('accepts matrices larger than the single-document digest limit', () => {
    const source = setup();
    const manyKeys = Array.from({ length: 100 }, (_, index) => {
      const key = `matrix-${index}`;
      const baselineVersion = '1.0.0';
      const candidateVersion = '2.0.0';
      const agentId = `agent-${index}`;
      const baseline = receipt(`${key}-before`, agentId, baselineVersion);
      const candidate = receipt(`${key}-after`, agentId, '1.0.0');
      return {
        changed: { key, agentId, baselineVersion, candidateVersion },
        candidateManifest: {
          key,
          agentId,
          version: candidateVersion,
          agentVersion: '1.0.0',
          provenanceDigest: 'c'.repeat(64),
        },
        conformanceOutcome: { key, version: candidateVersion, passed: true },
        pair: { key, baseline, candidate },
        binding: {
          key,
          agentId,
          baselineVersion,
          candidateVersion,
          baselineAgentVersion: baselineVersion,
          candidateAgentVersion: '1.0.0',
          baselineReceiptDigest: evaluationDocumentDigest(baseline),
          candidateReceiptDigest: evaluationDocumentDigest(candidate),
          candidateProvenanceDigest: 'c'.repeat(64),
        },
      };
    });
    const matrixInput = {
      changedKeys: manyKeys.map(({ changed }) => changed),
      candidates: manyKeys.map(({ candidateManifest }) => candidateManifest),
      conformance: manyKeys.map(({ conformanceOutcome }) => conformanceOutcome),
      evaluations: manyKeys.map(({ pair }) => pair),
      bindings: manyKeys.map(({ binding }) => binding),
      policy: source.policy,
    } satisfies ManifestRegressionMatrixInput;
    expect(Buffer.byteLength(JSON.stringify(matrixInput))).toBeGreaterThan(131_072);
    const result = evaluateManifestRegressionMatrix(matrixInput);
    expect(result.status).toBe('passed');
    expect(result.entries).toHaveLength(100);
  });

  it('reports mixed passed and regressed outcomes, including equality at the policy boundary', () => {
    const input = setup();
    const evaluations = input.evaluations.map((pair, index) =>
      index === 0
        ? { ...pair, candidate: receipt('access-after', 'access-first', '1.0.0', 0.7) }
        : { ...pair, candidate: receipt('data-after', 'data-guard', '1.0.0', 0.69) },
    );
    const bindings = input.bindings.map((binding, index) => ({
      ...binding,
      candidateReceiptDigest: evaluationDocumentDigest(evaluations[index]!.candidate),
    }));
    const result = evaluateManifestRegressionMatrix({
      ...input,
      evaluations,
      bindings,
    });
    expect(result.status).toBe('failed');
    expect(result.entries.map((entry) => entry.comparison?.status)).toEqual([
      'passed',
      'regressed',
    ]);
  });

  it('does not pass on missing, duplicated or failed coverage', () => {
    const input = setup();
    expect(
      evaluateManifestRegressionMatrix({ ...input, conformance: input.conformance.slice(1) })
        .status,
    ).toBe('failed');
    expect(
      evaluateManifestRegressionMatrix({ ...input, evaluations: input.evaluations.slice(1) })
        .status,
    ).toBe('failed');
    expect(
      evaluateManifestRegressionMatrix({
        ...input,
        bindings: [...input.bindings, input.bindings[0]!],
      }).status,
    ).toBe('failed');
    expect(
      evaluateManifestRegressionMatrix({
        ...input,
        conformance: input.conformance.map((x, i) => (i ? x : { ...x, passed: false })),
      }).entries[0]?.status,
    ).toBe('conformance_failed');
  });

  it('rejects wrong agent attribution, provenance and incompatible configuration', () => {
    const input = setup();
    const wrongAgent = input.evaluations.map((pair, index) =>
      index ? pair : { ...pair, candidate: receipt('wrong', 'other-agent', '2.0.0') },
    );
    expect(
      evaluateManifestRegressionMatrix({ ...input, evaluations: wrongAgent }).entries[0]?.status,
    ).toBe('missing_evidence');
    const wrongProvenance = input.bindings.map((item, index) =>
      index ? item : { ...item, candidateProvenanceDigest: 'f'.repeat(64) },
    );
    expect(
      evaluateManifestRegressionMatrix({ ...input, bindings: wrongProvenance }).entries[0]?.status,
    ).toBe('missing_evidence');
    const candidate = input.evaluations[0]!.candidate;
    const configuration = { ...candidate.configuration, model: 'different' };
    const differentConfiguration = {
      ...candidate,
      configuration,
      configurationDigest: evaluationDocumentDigest(configuration),
    } as EvaluationReceipt;
    const incompatible = input.evaluations.map((pair, index) =>
      index ? pair : { ...pair, candidate: differentConfiguration },
    );
    const incompatibleBindings = input.bindings.map((item, index) =>
      index
        ? item
        : { ...item, candidateReceiptDigest: evaluationDocumentDigest(differentConfiguration) },
    );
    expect(
      evaluateManifestRegressionMatrix({
        ...input,
        evaluations: incompatible,
        bindings: incompatibleBindings,
      }).entries[0]?.status,
    ).toBe('not_comparable');
  });

  it('rejects empty results even when both outer receipt bindings are recomputed', () => {
    const input = setup();
    const evaluations = input.evaluations.map((pair, index) =>
      index ? pair : { ...pair, candidate: { ...pair.candidate, results: [] } },
    );
    expect(evaluateManifestRegressionMatrix(withEvaluations(input, evaluations)).status).toBe(
      'failed',
    );
  });

  it('rejects corrupt inner evidence and inconsistent aggregates with valid outer bindings', () => {
    const input = setup();
    const original = input.evaluations[0]!.candidate;
    const corruptCases = input.evaluations.map((pair, index) =>
      index
        ? pair
        : {
            ...pair,
            candidate: {
              ...original,
              results: original.results.map((item, itemIndex) =>
                itemIndex ? item : { ...item, resultDigest: '0'.repeat(64) },
              ),
            },
          },
    );
    expect(evaluateManifestRegressionMatrix(withEvaluations(input, corruptCases)).status).toBe(
      'failed',
    );

    const inconsistentTotals = input.evaluations.map((pair, index) =>
      index
        ? pair
        : {
            ...pair,
            candidate: {
              ...original,
              outcome: {
                ...original.outcome,
                metrics: { ...original.outcome.metrics!, truePositives: 99 },
              },
              evidenceDigest: evaluationDocumentDigest({
                outcome: {
                  ...original.outcome,
                  metrics: { ...original.outcome.metrics!, truePositives: 99 },
                },
                results: original.results,
              }),
            },
          },
    );
    expect(
      evaluateManifestRegressionMatrix(withEvaluations(input, inconsistentTotals)).status,
    ).toBe('failed');
  });

  it('rejects conflicting reuse and identical shared runs within a pair', () => {
    const input = setup();
    const reused = input.evaluations.map((pair, index) =>
      index
        ? { ...pair, candidate: { ...pair.candidate, runId: input.evaluations[0]!.baseline.runId } }
        : pair,
    );
    expect(evaluateManifestRegressionMatrix(withEvaluations(input, reused)).status).toBe('failed');

    const single = setup();
    const only = single.evaluations[0]!.baseline;
    const changedKeys = [changedKeysFixture()];
    const candidate = {
      key: changedKeys[0]!.key,
      agentId: changedKeys[0]!.agentId,
      version: changedKeys[0]!.candidateVersion,
      agentVersion: changedKeys[0]!.baselineVersion,
      provenanceDigest: 'c'.repeat(64),
    };
    const shared: ManifestRegressionMatrixInput = {
      changedKeys,
      candidates: [candidate],
      conformance: [{ key: candidate.key, version: candidate.version, passed: true }],
      evaluations: [{ key: candidate.key, baseline: only, candidate: only }],
      bindings: [
        {
          key: candidate.key,
          agentId: candidate.agentId,
          baselineVersion: changedKeys[0]!.baselineVersion,
          candidateVersion: candidate.version,
          baselineAgentVersion: changedKeys[0]!.baselineVersion,
          candidateAgentVersion: candidate.agentVersion,
          baselineReceiptDigest: evaluationDocumentDigest(only),
          candidateReceiptDigest: evaluationDocumentDigest(only),
          candidateProvenanceDigest: candidate.provenanceDigest,
        },
      ],
      policy,
    };
    const result = evaluateManifestRegressionMatrix(shared);
    expect(result.status).toBe('failed');
    expect(result.entries[0]?.status).toBe('missing_evidence');
  });

  it('accepts reordered valid cases after recomputing their evidence binding', () => {
    const input = setup();
    const evaluations = input.evaluations.map((pair, index) => {
      if (index) return pair;
      const results = [...pair.candidate.results].reverse();
      return {
        ...pair,
        candidate: {
          ...pair.candidate,
          results,
          evidenceDigest: evaluationDocumentDigest({
            outcome: pair.candidate.outcome,
            results: [...results].sort((a, b) => a.caseId.localeCompare(b.caseId)),
          }),
        },
      };
    });
    expect(evaluateManifestRegressionMatrix(withEvaluations(input, evaluations)).status).toBe(
      'passed',
    );
  });
});

function changedKeysFixture() {
  return {
    key: 'shared-key',
    agentId: 'access-first',
    baselineVersion: '1.0.0',
    candidateVersion: '2.0.0',
  };
}
