import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationReceipt,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { evaluateManifestRegressionMatrix } from '../src/manifest-regression-matrix.js';
import { receiptRegressionReport } from '../src/receipt-regression-report.js';
import { comparePrecision, type RegressionPolicy } from '../src/regression-policy.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const configuration: RecordedConfiguration = {
  mode: 'recorded-reference-v1',
  agent: 'replay-agent',
  agentVersion: '1.0.0',
  preset: 'replay',
  presetVersion: '1.0.0',
  model: 'recorded-model',
  modelVersion: '1.0.0',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 5000,
};
const hash = (value: string) => evaluationDocumentDigest(value);

function recordedReceipt(
  run: string,
  truePositives: number,
  falsePositives: number,
  options: { runnerVersion?: string; undefinedPrecision?: boolean } = {},
): EvaluationReceipt {
  const tp = options.undefinedPrecision ? 0 : truePositives;
  const fp = options.undefinedPrecision ? 0 : falsePositives;
  const results: EvaluationCaseResult[] = [
    {
      caseId: 'stable-case',
      caseDigest: hash('stable-case'),
      headDigest: hash('stable-head'),
      resultDigest: hash(`${run}-${tp}-${fp}`),
      status: 'completed',
      truePositives: tp,
      falsePositives: fp,
      falseNegatives: 100 - tp,
      blockingTruePositives: tp,
      blockingFalsePositives: fp,
      expectedFindings: 100,
      actualFindings: tp + fp,
      clean: false,
      falseBlock: false,
      inlineComments: tp + fp,
      elapsedMs: 10,
      inputTokens: 2,
      outputTokens: 1,
    },
  ];
  const outcome = { status: 'completed' as const, metrics: aggregateEvaluationScores(results) };
  return {
    runId: `00000000-0000-4000-8000-${hash(run).slice(-12)}`,
    baselineRunId: null,
    epoch: '1',
    results,
    evidenceDigest: evaluationDocumentDigest({ outcome, results }),
    replayed: false,
    corpusDigest: hash('shared-corpus'),
    configurationDigest: evaluationDocumentDigest(configuration),
    configuration,
    runtimeProvenance: {
      runnerVersion: (options.runnerVersion ??
        'ctr-eval/recorded-reference-v1') as EvaluationReceipt['runtimeProvenance']['runnerVersion'],
      nodeVersion: 'v24',
      executableDigest: hash('recorded-runner'),
    },
    outcome,
  } satisfies EvaluationReceipt;
}

const labels = [
  { identity: 'at-tolerance', baseline: [9, 1] as const, candidate: [8, 2] as const },
  { identity: 'beyond-tolerance', baseline: [9, 1] as const, candidate: [79, 21] as const },
  { identity: 'improvement', baseline: [8, 2] as const, candidate: [19, 1] as const },
];

function replayPairs() {
  return labels.map(({ identity, baseline: [baseTp, baseFp], candidate: [nextTp, nextFp] }) => ({
    identity,
    baseline: recordedReceipt(`${identity}-baseline`, baseTp, baseFp),
    candidate: recordedReceipt(`${identity}-candidate`, nextTp, nextFp),
  }));
}

function manifestInput(
  pairs: ReturnType<typeof replayPairs>,
  policy: RegressionPolicy,
  failedIdentity?: string,
) {
  const changedKeys = pairs.map(({ identity }) => ({
    key: identity,
    agentId: 'replay-agent',
    baselineVersion: '1.0.0',
    candidateVersion: '2.0.0',
  }));
  const candidates = changedKeys.map(({ key, agentId, candidateVersion }) => ({
    key,
    agentId,
    version: candidateVersion,
    agentVersion: '1.0.0',
    provenanceDigest: hash(`manifest-${key}`),
  }));
  return {
    changedKeys,
    candidates,
    conformance: changedKeys.map(({ key, candidateVersion }) => ({
      key,
      version: candidateVersion,
      passed: key !== failedIdentity,
    })),
    evaluations: pairs.map(({ identity: key, baseline, candidate }) => ({
      key,
      baseline,
      candidate,
    })),
    bindings: pairs.map(({ identity: key, baseline, candidate }, index) => ({
      key,
      agentId: 'replay-agent',
      baselineVersion: '1.0.0',
      candidateVersion: '2.0.0',
      baselineAgentVersion: '1.0.0',
      candidateAgentVersion: candidates[index]!.agentVersion,
      baselineReceiptDigest: evaluationDocumentDigest(baseline),
      candidateReceiptDigest: evaluationDocumentDigest(candidate),
      candidateProvenanceDigest: candidates[index]!.provenanceDigest,
    })),
    policy,
  };
}

describe('versioned regression policy replay across report contracts', () => {
  it('makes the same individual precision decisions under each supplied policy', () => {
    const pairs = replayPairs();
    const tolerances = [0.1, 0.12] as const;
    const expected = [
      ['passed', 'regressed', 'passed'],
      ['passed', 'passed', 'passed'],
    ];

    tolerances.forEach((maxPrecisionDecline, index) => {
      const policy = { version: 1, maxPrecisionDecline } as const;
      const report = receiptRegressionReport(
        pairs.map(({ identity, baseline, candidate }) => ({
          identity,
          baseline: { receipt: baseline, configuration },
          candidate: { receipt: candidate, configuration },
        })),
        policy,
      );
      const matrix = evaluateManifestRegressionMatrix(manifestInput(pairs, policy));
      expect(report.comparisons.map(({ status }) => status)).toEqual(expected[index]);
      expect(matrix.entries.map(({ status }) => status)).toEqual(expected[index]);
      expect(matrix.entries.map(({ comparison }) => comparison?.policy)).toEqual(
        pairs.map(() => policy),
      );
      expect(report.status).toBe(index === 0 ? 'regressed' : 'passed');
      expect(matrix.status).toBe(index === 0 ? 'failed' : 'passed');
    });
  });

  it('keeps conformance failure separate from an otherwise passing precision comparison', () => {
    const pairs = replayPairs();
    const policy = { version: 1, maxPrecisionDecline: 0.12 } as const;
    const result = evaluateManifestRegressionMatrix(manifestInput(pairs, policy, 'at-tolerance'));
    expect(result.entries.map(({ status, comparison }) => [status, comparison?.status])).toEqual([
      ['conformance_failed', undefined],
      ['passed', 'passed'],
      ['passed', 'passed'],
    ]);
    expect(result.status).toBe('failed');
  });

  it('withholds a pass for undefined precision and incompatible runner versions', () => {
    const undefinedPair = {
      identity: 'undefined-precision',
      baseline: recordedReceipt('undefined-baseline', 0, 0, { undefinedPrecision: true }),
      candidate: recordedReceipt('undefined-candidate', 0, 0, { undefinedPrecision: true }),
    };
    const pairs = [undefinedPair];
    const policy = { version: 1, maxPrecisionDecline: 0.12 } as const;
    const report = receiptRegressionReport(
      pairs.map(({ identity, baseline, candidate }) => ({
        identity,
        baseline: { receipt: baseline, configuration },
        candidate: { receipt: candidate, configuration },
      })),
      policy,
    );
    const matrix = evaluateManifestRegressionMatrix(manifestInput(pairs, policy));
    expect(report.comparisons.map(({ status }) => status)).toEqual(['not_comparable']);
    expect(matrix.entries.map(({ status }) => status)).toEqual(['not_comparable']);
    expect(report.status).toBe('not_comparable');
    expect(matrix.status).toBe('failed');

    const baseline = recordedReceipt('runner-baseline', 90, 10);
    const incompatible = recordedReceipt('runner-candidate', 90, 10, {
      runnerVersion: 'ctr-eval/other',
    });
    expect(comparePrecision(incompatible, baseline, policy).status).toBe('not_comparable');
    expect(
      evaluateManifestRegressionMatrix(
        manifestInput([{ identity: 'runner-mismatch', baseline, candidate: incompatible }], policy),
      ),
    ).toEqual({ status: 'failed', entries: [] });
  });
});
