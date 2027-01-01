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

const baselineVersion = '1.0.0';
const candidateVersion = '2.0.0';
const keys = [
  'access-first',
  'data-guard',
  'locale-guard',
  'release-guard',
  'threat-sentinel',
] as const;
const changes = keys.map((key) => ({
  key,
  agentId: key,
  baselineVersion,
  candidateVersion,
}));
const normalPolicy: RegressionPolicy = { version: 1, maxPrecisionDecline: 0.1 };

function recordedReceipt(
  run: string,
  agent: string,
  agentVersion: string,
  precision = 0.8,
  model = 'mock',
): EvaluationReceipt {
  const configuration = {
    mode: 'recorded-reference-v1',
    agent,
    agentVersion,
    preset: 'default',
    presetVersion: '1.0.0',
    model,
    modelVersion: '1.0.0',
    perCaseTimeoutMs: 1000,
    totalTimeoutMs: 5000,
  } as const;
  const truePositives = Math.round(precision * 100);
  const falsePositives = 100 - truePositives;
  const results: EvaluationCaseResult[] = [
    {
      caseId: 'recorded-gate-case',
      caseDigest: evaluationDocumentDigest('recorded-gate-case'),
      headDigest: evaluationDocumentDigest('recorded-gate-head'),
      resultDigest: evaluationDocumentDigest(`result-${run}`),
      status: 'completed',
      truePositives,
      falsePositives,
      falseNegatives: 20,
      blockingTruePositives: truePositives,
      blockingFalsePositives: falsePositives,
      expectedFindings: truePositives + 20,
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

function fixture(): ManifestRegressionMatrixInput {
  const candidates = changes.map(({ key }) => ({
    key,
    agentId: key,
    version: candidateVersion,
    agentVersion: '1.0.0',
    provenanceDigest: evaluationDocumentDigest(`provenance-${key}`),
  }));
  const evaluations = changes.map(({ key }) => ({
    key,
    baseline: recordedReceipt(`${key}-baseline`, key, baselineVersion),
    candidate: recordedReceipt(`${key}-candidate`, key, '1.0.0'),
  }));
  const bindings = evaluations.map((pair) => {
    const candidate = candidates.find(({ key }) => key === pair.key)!;
    return {
      key: pair.key,
      agentId: pair.key,
      baselineVersion,
      candidateVersion,
      baselineAgentVersion: baselineVersion,
      candidateAgentVersion: candidate.agentVersion,
      baselineReceiptDigest: evaluationDocumentDigest(pair.baseline),
      candidateReceiptDigest: evaluationDocumentDigest(pair.candidate),
      candidateProvenanceDigest: candidate.provenanceDigest,
    };
  });
  return {
    changedKeys: changes,
    candidates,
    conformance: changes.map(({ key }) => ({ key, version: candidateVersion, passed: true })),
    evaluations,
    bindings,
    policy: normalPolicy,
  };
}

function replacePair(
  input: ManifestRegressionMatrixInput,
  key: string,
  update: (
    pair: ManifestRegressionMatrixInput['evaluations'][number],
  ) => ManifestRegressionMatrixInput['evaluations'][number],
): ManifestRegressionMatrixInput {
  const evaluations = input.evaluations.map((pair) => (pair.key === key ? update(pair) : pair));
  return {
    ...input,
    evaluations,
    bindings: input.bindings.map((binding) => {
      const pair = evaluations.find(({ key: pairKey }) => pairKey === binding.key)!;
      if (!pair) return binding;
      return {
        ...binding,
        baselineReceiptDigest: evaluationDocumentDigest(pair.baseline),
        candidateReceiptDigest: evaluationDocumentDigest(pair.candidate),
      };
    }),
  };
}

function withStates(): ManifestRegressionMatrixInput {
  let input = fixture();
  input = replacePair(input, 'data-guard', (pair) => ({
    ...pair,
    candidate: recordedReceipt('data-guard-regressed', 'data-guard', '1.0.0', 0.6),
  }));
  input = {
    ...input,
    evaluations: input.evaluations.filter(({ key }) => key !== 'locale-guard'),
    conformance: input.conformance.map((item) =>
      item.key === 'release-guard' ? { ...item, passed: false } : item,
    ),
  };
  return replacePair(input, 'threat-sentinel', (pair) => {
    const candidate = recordedReceipt(
      'threat-sentinel-not-comparable',
      'threat-sentinel',
      '1.0.0',
      0.8,
      'different-model',
    );
    return { ...pair, candidate };
  });
}

function repairMissing(input: ManifestRegressionMatrixInput): ManifestRegressionMatrixInput {
  const pair = fixture().evaluations.find(({ key }) => key === 'locale-guard')!;
  const evaluations = [...input.evaluations, pair];
  return { ...input, evaluations };
}

describe('manifest-mixed-gate-replay', () => {
  it('matches per-key verdicts, stays closed through sequential repairs, replays order and tolerance, and keeps bindings local', () => {
    const mixed = withStates();
    const initial = evaluateManifestRegressionMatrix(mixed);
    expect(initial.status).toBe('failed');
    expect(initial.entries.map(({ key, status }) => [key, status])).toEqual([
      ['access-first', 'passed'],
      ['data-guard', 'regressed'],
      ['locale-guard', 'missing_evidence'],
      ['release-guard', 'conformance_failed'],
      ['threat-sentinel', 'not_comparable'],
    ]);

    for (const entry of initial.entries) {
      const change = mixed.changedKeys.find(({ key }) => key === entry.key)!;
      const singleKey = {
        ...mixed,
        changedKeys: [change],
        candidates: mixed.candidates.filter(({ key }) => key === entry.key),
        conformance: mixed.conformance.filter(({ key }) => key === entry.key),
        evaluations: mixed.evaluations.filter(({ key }) => key === entry.key),
        bindings: mixed.bindings.filter(({ key }) => key === entry.key),
      };
      const single = evaluateManifestRegressionMatrix(singleKey);
      expect(single.entries[0]?.status, entry.key).toBe(entry.status);
    }
    const passPair = mixed.evaluations.find(({ key }) => key === 'access-first')!;
    expect(comparePrecision(passPair.candidate, passPair.baseline, normalPolicy).status).toBe(
      initial.entries[0]?.status,
    );
    const regression = mixed.evaluations.find(({ key }) => key === 'data-guard')!;
    expect(comparePrecision(regression.candidate, regression.baseline, normalPolicy).status).toBe(
      initial.entries[1]?.status,
    );

    const tolerated = evaluateManifestRegressionMatrix({
      ...mixed,
      policy: { version: 1, maxPrecisionDecline: 0.21 },
    });
    expect(tolerated.entries.find(({ key }) => key === 'data-guard')?.status).toBe('passed');
    expect(tolerated.status).toBe('failed');
    const strict = evaluateManifestRegressionMatrix({
      ...mixed,
      policy: { version: 1, maxPrecisionDecline: 0.19 },
    });
    expect(strict.entries.find(({ key }) => key === 'data-guard')?.status).toBe('regressed');

    let repaired = replacePair(mixed, 'data-guard', (pair) => ({
      ...pair,
      candidate: recordedReceipt('data-guard-repaired', 'data-guard', '1.0.0', 0.8),
    }));
    expect(evaluateManifestRegressionMatrix(repaired).status).toBe('failed');
    repaired = repairMissing(repaired);
    expect(evaluateManifestRegressionMatrix(repaired).status).toBe('failed');
    repaired = {
      ...repaired,
      conformance: repaired.conformance.map((item) =>
        item.key === 'release-guard' ? { ...item, passed: true } : item,
      ),
    };
    expect(evaluateManifestRegressionMatrix(repaired).status).toBe('failed');
    repaired = replacePair(repaired, 'threat-sentinel', (pair) => ({
      ...pair,
      candidate: recordedReceipt('threat-sentinel-repaired', 'threat-sentinel', '1.0.0'),
    }));
    expect(evaluateManifestRegressionMatrix(repaired).status).toBe('passed');

    const reversed = evaluateManifestRegressionMatrix({
      ...repaired,
      changedKeys: [...repaired.changedKeys].reverse(),
      candidates: [...repaired.candidates].reverse(),
      conformance: [...repaired.conformance].reverse(),
      evaluations: [...repaired.evaluations].reverse(),
      bindings: [...repaired.bindings].reverse(),
    });
    expect(reversed).toEqual(evaluateManifestRegressionMatrix(repaired));

    const crossWiredBindings = repaired.bindings.map((binding) =>
      binding.key === 'access-first'
        ? { ...repaired.bindings.find(({ key }) => key === 'data-guard')!, key: binding.key }
        : binding,
    );
    const crossWired = evaluateManifestRegressionMatrix({
      ...repaired,
      bindings: crossWiredBindings,
    });
    expect(crossWired.status).toBe('failed');
    expect(crossWired.entries.find(({ key }) => key === 'access-first')?.status).toBe(
      'missing_evidence',
    );
    expect(crossWired.entries.find(({ key }) => key === 'data-guard')?.status).toBe('passed');
  });
});
