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

function caseResult(
  caseId: string,
  run: string,
  overrides: Partial<EvaluationCaseResult> = {},
): EvaluationCaseResult {
  const truePositives = overrides.truePositives ?? 8;
  const falsePositives = overrides.falsePositives ?? 2;
  const expectedFindings = overrides.expectedFindings ?? 10;
  const clean = overrides.clean ?? expectedFindings === 0;
  const falseNegatives = overrides.falseNegatives ?? expectedFindings - truePositives;
  const actualFindings = overrides.actualFindings ?? truePositives + falsePositives;
  return {
    caseId,
    caseDigest: evaluationDocumentDigest(`case-${caseId}`),
    headDigest: evaluationDocumentDigest(`head-${caseId}`),
    resultDigest: evaluationDocumentDigest(`result-${run}-${caseId}`),
    status: 'completed',
    truePositives,
    falsePositives,
    falseNegatives,
    blockingTruePositives: overrides.blockingTruePositives ?? truePositives,
    blockingFalsePositives: overrides.blockingFalsePositives ?? falsePositives,
    expectedFindings,
    actualFindings,
    clean,
    falseBlock: overrides.falseBlock ?? false,
    inlineComments: overrides.inlineComments ?? actualFindings,
    elapsedMs: 10,
    inputTokens: 5,
    outputTokens: 3,
    ...overrides,
  };
}

function makeReceipt(
  run: string,
  agent: string,
  results: EvaluationCaseResult[],
  recomputeOutcome = true,
): EvaluationReceipt {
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
  const outcome = {
    status: 'completed' as const,
    metrics: recomputeOutcome ? aggregateEvaluationScores(results) : null,
  };
  const ordered = [...results].sort((a, b) =>
    a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
  );
  return {
    runId: `00000000-0000-4000-8000-${evaluationDocumentDigest(run).slice(-12)}`,
    baselineRunId: null,
    epoch: '1',
    results,
    evidenceDigest: evaluationDocumentDigest({ outcome, results: ordered }),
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

function setup(
  alphaBaselineResults: EvaluationCaseResult[] = [
    caseResult('case-a', 'alpha-before'),
    caseResult('case-b', 'alpha-before', {
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      expectedFindings: 0,
      actualFindings: 0,
      clean: true,
    }),
  ],
  alphaCandidateResults: EvaluationCaseResult[] = [
    caseResult('case-a', 'alpha-after'),
    caseResult('case-b', 'alpha-after', {
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
      expectedFindings: 0,
      actualFindings: 0,
      clean: true,
    }),
  ],
): ManifestRegressionMatrixInput {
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
  const evaluations = changedKeys.map(({ key, agentId }) =>
    key === 'alpha'
      ? {
          key,
          baseline: makeReceipt(`${key}-baseline`, agentId, alphaBaselineResults),
          candidate: makeReceipt(`${key}-candidate`, agentId, alphaCandidateResults),
        }
      : {
          key,
          baseline: makeReceipt(`${key}-baseline`, agentId, [
            caseResult('case-a', `${key}-before`),
            caseResult('case-b', `${key}-before`),
          ]),
          candidate: makeReceipt(`${key}-candidate`, agentId, [
            caseResult('case-a', `${key}-after`),
            caseResult('case-b', `${key}-after`),
          ]),
        },
  );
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

function rebindCandidate(
  input: ManifestRegressionMatrixInput,
  key: string,
  candidate: EvaluationReceipt,
): ManifestRegressionMatrixInput {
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

function rebuildWithResults(
  receipt: EvaluationReceipt,
  results: EvaluationCaseResult[],
  outcome: EvaluationReceipt['outcome'] = {
    status: 'completed',
    metrics: aggregateEvaluationScores(results),
  },
): EvaluationReceipt {
  const ordered = [...results].sort((a, b) =>
    a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
  );
  return {
    ...receipt,
    results,
    outcome,
    evidenceDigest: evaluationDocumentDigest({ outcome, results: ordered }),
  };
}

describe('manifest case snapshot parity', () => {
  it('accepts reordered intact results with at least two cases', () => {
    const baseResults = [
      caseResult('case-a', 'alpha-before', { truePositives: 8, falsePositives: 2 }),
      caseResult('case-b', 'alpha-before', { truePositives: 9, falsePositives: 1 }),
    ];
    const reorderedCandidate = [
      caseResult('case-b', 'alpha-after', { truePositives: 8, falsePositives: 2 }),
      caseResult('case-a', 'alpha-after', { truePositives: 8, falsePositives: 2 }),
    ];
    expect(reorderedCandidate.map((r) => r.caseId)).toEqual(['case-b', 'case-a']);
    const result = evaluateManifestRegressionMatrix(setup(baseResults, reorderedCandidate));
    expect(result.status).toBe('passed');
    expect(result.entries.map(({ key, status }) => [key, status])).toEqual([
      ['alpha', 'passed'],
      ['zeta', 'passed'],
    ]);
  });

  it('does not treat changed predictions or resultDigest as changed input', () => {
    const baseResults = [
      caseResult('case-a', 'alpha-before', {
        truePositives: 8,
        falsePositives: 2,
        falseNegatives: 2,
        expectedFindings: 10,
      }),
      caseResult('case-b', 'alpha-before', {
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        expectedFindings: 0,
        actualFindings: 0,
        clean: true,
      }),
    ];
    const candidateResults = [
      caseResult('case-a', 'alpha-after', {
        resultDigest: '9'.repeat(64),
        truePositives: 7,
        falsePositives: 3,
        falseNegatives: 3,
        expectedFindings: 10,
        elapsedMs: 42,
        inputTokens: 99,
        outputTokens: 17,
      }),
      caseResult('case-b', 'alpha-after', {
        resultDigest: '8'.repeat(64),
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        expectedFindings: 0,
        actualFindings: 0,
        clean: true,
      }),
    ];
    const result = evaluateManifestRegressionMatrix(setup(baseResults, candidateResults));
    expect(result.status).toBe('passed');
    expect(result.entries.map(({ key, status }) => [key, status])).toEqual([
      ['alpha', 'passed'],
      ['zeta', 'passed'],
    ]);
  });

  it('rejects a changed caseDigest with valid recomputed outer bindings and isolates the bad pair', () => {
    const input = setup();
    const alpha = input.evaluations.find(({ key }) => key === 'alpha')!;
    const mutated = alpha.candidate.results.map((item) =>
      item.caseId === 'case-a' ? { ...item, caseDigest: '1'.repeat(64) } : item,
    );
    const candidate = rebuildWithResults(alpha.candidate, mutated);
    const result = evaluateManifestRegressionMatrix(rebindCandidate(input, 'alpha', candidate));

    expect(result.status).toBe('failed');
    expect(result.entries).toEqual([
      {
        key: 'alpha',
        agentId: 'alpha',
        candidateVersion: '2.0.0',
        status: 'not_comparable',
        comparison: null,
      },
      expect.objectContaining({
        key: 'zeta',
        status: 'passed',
        comparison: { status: 'passed', policy },
      }),
    ]);
  });

  it('rejects a changed headDigest with valid recomputed outer bindings and isolates the bad pair', () => {
    const input = setup();
    const alpha = input.evaluations.find(({ key }) => key === 'alpha')!;
    const mutated = alpha.candidate.results.map((item) =>
      item.caseId === 'case-a' ? { ...item, headDigest: '2'.repeat(64) } : item,
    );
    const candidate = rebuildWithResults(alpha.candidate, mutated);
    const result = evaluateManifestRegressionMatrix(rebindCandidate(input, 'alpha', candidate));

    expect(result.status).toBe('failed');
    expect(result.entries.find(({ key }) => key === 'alpha')).toMatchObject({
      status: 'not_comparable',
      comparison: null,
    });
    expect(result.entries.find(({ key }) => key === 'zeta')).toMatchObject({
      status: 'passed',
    });
  });

  it('rejects a changed expectedFindings with valid recomputed outer bindings and isolates the bad pair', () => {
    const input = setup();
    const alpha = input.evaluations.find(({ key }) => key === 'alpha')!;
    const mutated = alpha.candidate.results.map((item) =>
      item.caseId === 'case-a' ? { ...item, expectedFindings: 11, falseNegatives: 3 } : item,
    );
    const candidate = rebuildWithResults(alpha.candidate, mutated);
    const result = evaluateManifestRegressionMatrix(rebindCandidate(input, 'alpha', candidate));

    expect(result.status).toBe('failed');
    expect(result.entries.find(({ key }) => key === 'alpha')).toMatchObject({
      status: 'not_comparable',
      comparison: null,
    });
    expect(result.entries.find(({ key }) => key === 'zeta')).toMatchObject({
      status: 'passed',
    });
  });

  it('rejects a changed clean classification with valid recomputed outer bindings', () => {
    const input = setup();
    const alpha = input.evaluations.find(({ key }) => key === 'alpha')!;
    const consistentCleanFlip = alpha.candidate.results.map((item) =>
      item.caseId === 'case-b'
        ? {
            ...item,
            clean: false,
            expectedFindings: 1,
            truePositives: 1,
            falsePositives: 0,
            falseNegatives: 0,
            blockingTruePositives: 1,
            blockingFalsePositives: 0,
            actualFindings: 1,
            inlineComments: 1,
          }
        : item,
    );
    const candidate = rebuildWithResults(alpha.candidate, consistentCleanFlip);
    const result = evaluateManifestRegressionMatrix(rebindCandidate(input, 'alpha', candidate));

    expect(result.status).toBe('failed');
    expect(result.entries.find(({ key }) => key === 'alpha')).toMatchObject({
      status: 'not_comparable',
      comparison: null,
    });
    expect(result.entries.find(({ key }) => key === 'zeta')).toMatchObject({
      status: 'passed',
    });

    const bareCleanFlip = alpha.candidate.results.map((item) =>
      item.caseId === 'case-b' ? { ...item, clean: false } : item,
    );
    const bareCandidate = rebuildWithResults(
      alpha.candidate,
      bareCleanFlip,
      alpha.candidate.outcome,
    );
    expect(
      evaluateManifestRegressionMatrix(rebindCandidate(input, 'alpha', bareCandidate)),
    ).toEqual({
      status: 'failed',
      entries: [],
    });
  });

  it('rejects missing, extra, substituted and duplicate cases', () => {
    const input = setup();
    const alpha = input.evaluations.find(({ key }) => key === 'alpha')!;

    // Missing case
    const missing = rebuildWithResults(alpha.candidate, [alpha.candidate.results[0]!]);
    const missingResult = evaluateManifestRegressionMatrix(
      rebindCandidate(input, 'alpha', missing),
    );
    expect(missingResult.status).toBe('failed');
    expect(missingResult.entries.find(({ key }) => key === 'alpha')).toMatchObject({
      status: 'not_comparable',
      comparison: null,
    });
    expect(missingResult.entries.find(({ key }) => key === 'zeta')).toMatchObject({
      status: 'passed',
    });

    // Extra case
    const extra = rebuildWithResults(alpha.candidate, [
      ...alpha.candidate.results,
      caseResult('case-c', 'alpha-after'),
    ]);
    const extraResult = evaluateManifestRegressionMatrix(rebindCandidate(input, 'alpha', extra));
    expect(extraResult.status).toBe('failed');
    expect(extraResult.entries.find(({ key }) => key === 'alpha')).toMatchObject({
      status: 'not_comparable',
      comparison: null,
    });
    expect(extraResult.entries.find(({ key }) => key === 'zeta')).toMatchObject({
      status: 'passed',
    });

    // Substituted case ID
    const substituted = rebuildWithResults(alpha.candidate, [
      alpha.candidate.results[0]!,
      { ...alpha.candidate.results[1]!, caseId: 'case-c' },
    ]);
    const substitutedResult = evaluateManifestRegressionMatrix(
      rebindCandidate(input, 'alpha', substituted),
    );
    expect(substitutedResult.status).toBe('failed');
    expect(substitutedResult.entries.find(({ key }) => key === 'alpha')).toMatchObject({
      status: 'not_comparable',
      comparison: null,
    });
    expect(substitutedResult.entries.find(({ key }) => key === 'zeta')).toMatchObject({
      status: 'passed',
    });

    // Duplicate case ID
    const dupResults = [alpha.candidate.results[0]!, alpha.candidate.results[0]!];
    const dupCandidate: EvaluationReceipt = {
      ...alpha.candidate,
      results: dupResults,
      evidenceDigest: evaluationDocumentDigest({
        outcome: alpha.candidate.outcome,
        results: dupResults,
      }),
    };
    expect(evaluateManifestRegressionMatrix(rebindCandidate(input, 'alpha', dupCandidate))).toEqual(
      {
        status: 'failed',
        entries: [],
      },
    );
  });

  it('rejects invalid case and head digests even when outer bindings are recomputed', () => {
    const input = setup();
    const alpha = input.evaluations.find(({ key }) => key === 'alpha')!;
    for (const override of [{ caseDigest: 'not-a-digest' }, { headDigest: 'g'.repeat(64) }]) {
      const mutated = alpha.candidate.results.map((item) =>
        item.caseId === 'case-a' ? { ...item, ...override } : item,
      );
      const candidate = rebuildWithResults(alpha.candidate, mutated);
      const result = evaluateManifestRegressionMatrix(rebindCandidate(input, 'alpha', candidate));
      expect(result.status).toBe('failed');
      expect(result.entries.find(({ key }) => key === 'alpha')).toMatchObject({
        status: 'not_comparable',
        comparison: null,
      });
      expect(result.entries.find(({ key }) => key === 'zeta')).toMatchObject({
        status: 'passed',
      });
    }
  });

  it('preserves independent run ID check and regression policy tolerance', () => {
    const input = setup();
    const alpha = input.evaluations.find(({ key }) => key === 'alpha')!;
    const selfResult = evaluateManifestRegressionMatrix(
      rebindCandidate(input, 'alpha', alpha.baseline),
    );
    expect(selfResult.status).toBe('failed');
    expect(selfResult.entries.find(({ key }) => key === 'alpha')).toMatchObject({
      status: 'missing_evidence',
      comparison: null,
    });
    expect(selfResult.entries.find(({ key }) => key === 'zeta')).toMatchObject({
      status: 'passed',
    });

    const regressedResults = alpha.candidate.results.map((item) =>
      item.caseId === 'case-a'
        ? {
            ...item,
            truePositives: 6,
            falsePositives: 4,
            falseNegatives: 4,
            blockingTruePositives: 6,
            blockingFalsePositives: 4,
            expectedFindings: 10,
            actualFindings: 10,
            inlineComments: 10,
          }
        : item,
    );
    const regressedCandidate = rebuildWithResults(alpha.candidate, regressedResults);
    const regressedResult = evaluateManifestRegressionMatrix(
      rebindCandidate(input, 'alpha', regressedCandidate),
    );
    expect(regressedResult.status).toBe('failed');
    expect(regressedResult.entries.find(({ key }) => key === 'alpha')).toMatchObject({
      status: 'regressed',
      comparison: { status: 'regressed', policy },
    });
    expect(regressedResult.entries.find(({ key }) => key === 'zeta')).toMatchObject({
      status: 'passed',
    });
  });
});
