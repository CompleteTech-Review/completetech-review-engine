import { describe, expect, it } from 'vitest';
import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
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
  return {
    runId,
    baselineRunId: null,
    epoch: '1',
    results: [],
    evidenceDigest: 'd'.repeat(64),
    replayed: false,
    corpusDigest: 'a'.repeat(64),
    configurationDigest: evaluationDocumentDigest(configuration),
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: 'b'.repeat(64),
    },
    outcome: {
      status: 'completed',
      metrics: { precision, truePositives: precision * 100, falsePositives: 100 - precision * 100 },
    },
  } as unknown as EvaluationReceipt;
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
});
