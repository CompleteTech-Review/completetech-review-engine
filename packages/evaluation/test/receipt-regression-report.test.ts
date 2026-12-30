import { describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  type EvaluationCaseResult,
  type EvaluationReceipt,
  type EvaluationConfiguration,
} from '@ctr/db';
import { aggregateEvaluationScores } from '../src/scoring.js';
import { receiptRegressionReport } from '../src/receipt-regression-report.js';

type RecordedConfiguration = Extract<EvaluationConfiguration, { mode: 'recorded-reference-v1' }>;
const hash = (value: string) => evaluationDocumentDigest(value);
const configuration: RecordedConfiguration = {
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

function result(id: string, tp: number, fp: number, fn: number): EvaluationCaseResult {
  return {
    caseId: id,
    caseDigest: hash(id),
    headDigest: hash('head'),
    resultDigest: hash(`${id}-${tp}-${fp}-${fn}`),
    status: 'completed',
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    blockingTruePositives: tp,
    blockingFalsePositives: fp,
    expectedFindings: tp + fn,
    actualFindings: tp + fp,
    clean: tp + fn === 0,
    falseBlock: tp + fn === 0 && fp > 0,
    inlineComments: tp + fp,
    elapsedMs: 10,
    inputTokens: 2,
    outputTokens: 1,
  };
}

function receipt(
  id: string,
  rows: EvaluationCaseResult[],
  complete = true,
  config = configuration,
): EvaluationReceipt {
  const ordered = [...rows].sort((a, b) => a.caseId.localeCompare(b.caseId));
  const outcome = {
    status: complete ? ('completed' as const) : ('failed' as const),
    metrics: complete ? aggregateEvaluationScores(ordered) : null,
  };
  return {
    runId: `00000000-0000-4000-8000-${id.padStart(12, '0')}`,
    corpusDigest: hash('corpus'),
    configurationDigest: evaluationDocumentDigest(config),
    configuration: config,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/recorded-reference-v1',
      nodeVersion: 'v24',
      executableDigest: hash('runner'),
    },
    baselineRunId: null,
    epoch: '1',
    outcome,
    results: ordered,
    evidenceDigest: evaluationDocumentDigest({ outcome, results: ordered }),
    replayed: false,
  };
}

const side = (r: EvaluationReceipt, c = configuration) => ({ receipt: r, configuration: c });
const policy = { version: 1 as const, maxPrecisionDecline: 0.1 };
const pair = (identity: string, baseline: EvaluationReceipt, candidate: EvaluationReceipt) => ({
  identity,
  baseline: side(baseline),
  candidate: side(candidate),
});

describe('receipt regression report', () => {
  it('treats an empty roster as missing evidence and still validates its policy', () => {
    expect(receiptRegressionReport([], policy)).toEqual({
      version: 1,
      policy,
      status: 'not_comparable',
      comparisons: [],
    });
    expect(() =>
      receiptRegressionReport([], { version: 1, maxPrecisionDecline: Number.NaN }),
    ).toThrow();
  });

  it('returns stable roster order and compares individual pairs at the inclusive tolerance', () => {
    const baseline = receipt('1', [result('a', 9, 1, 0)]);
    const atTolerance = receipt('2', [result('a', 8, 2, 1)]);
    const beyondTolerance = receipt('3', [result('a', 7, 3, 2)]);
    const report = receiptRegressionReport(
      [pair('z-case', baseline, beyondTolerance), pair('a-case', baseline, atTolerance)],
      policy,
    );
    expect(report.comparisons.map(({ identity, status }) => [identity, status])).toEqual([
      ['a-case', 'passed'],
      ['z-case', 'regressed'],
    ]);
  });

  it('keeps a regression visible when another pair improves', () => {
    const baseline = receipt('1', [result('a', 8, 2, 1)]);
    const report = receiptRegressionReport(
      [
        pair('improved', baseline, receipt('2', [result('a', 9, 1, 0)])),
        pair('declined', baseline, receipt('3', [result('a', 5, 5, 4)])),
      ],
      policy,
    );
    expect(report.comparisons.map((item) => item.status)).toEqual(['regressed', 'passed']);
    expect(report.status).toBe('regressed');
  });

  it('gives regression precedence over incomparable pairs in either input order', () => {
    const baseline = receipt('1', [result('a', 9, 1, 0)]);
    const regressed = pair('declined', baseline, receipt('2', [result('a', 5, 5, 4)]));
    const missing = { identity: 'missing', baseline: side(baseline) };
    for (const roster of [
      [regressed, missing],
      [missing, regressed],
    ]) {
      expect(receiptRegressionReport(roster, policy).status).toBe('regressed');
    }
  });

  it('marks undefined precision as not comparable while preserving a measured pass', () => {
    const baseline = receipt('1', [result('a', 9, 1, 0)]);
    const measuredPass = pair('measured', baseline, receipt('2', [result('a', 9, 1, 0)]));
    const undefinedPrecision = pair(
      'undefined',
      receipt('3', [result('empty', 0, 0, 0)]),
      receipt('4', [result('empty', 0, 0, 0)]),
    );
    const report = receiptRegressionReport([measuredPass, undefinedPrecision], policy);
    expect(report.comparisons.map((item) => [item.identity, item.status])).toEqual([
      ['measured', 'passed'],
      ['undefined', 'not_comparable'],
    ]);
    expect(receiptRegressionReport([measuredPass], policy).status).toBe('passed');
  });

  it('marks missing and incomplete sides not comparable and accepts reordered inputs', () => {
    const baseline = receipt('1', [result('a', 9, 1, 0)]);
    const incomplete = receipt('2', [result('a', 9, 1, 0)], false);
    const rows = [
      { identity: 'missing', baseline: side(baseline) },
      { identity: 'incomplete', baseline: side(baseline), candidate: side(incomplete) },
    ];
    const forward = receiptRegressionReport(rows, policy);
    const reverse = receiptRegressionReport([...rows].reverse(), policy);
    expect(forward).toEqual(reverse);
    expect(forward.comparisons.map((item) => item.status)).toEqual([
      'not_comparable',
      'not_comparable',
    ]);
    expect(forward.status).toBe('not_comparable');
  });

  it('requires different run identities and matching completed case rosters and expectations', () => {
    const baseline = receipt('1', [result('a', 8, 2, 1), result('b', 0, 0, 0)]);
    const replay = pair('replay', baseline, baseline);
    const substituted = pair(
      'substituted',
      baseline,
      receipt('2', [result('a', 8, 2, 1), result('c', 0, 0, 0)]),
    );
    const omitted = pair('omitted', baseline, receipt('3', [result('a', 8, 2, 1)]));
    const changedExpectation = pair(
      'expectation',
      baseline,
      receipt('4', [result('a', 8, 2, 2), result('b', 0, 0, 0)]),
    );
    const reordered = pair(
      'reordered',
      baseline,
      receipt('5', [result('b', 0, 0, 0), result('a', 8, 2, 1)]),
    );
    const report = receiptRegressionReport(
      [replay, substituted, omitted, changedExpectation, reordered],
      policy,
    );
    expect(report.comparisons.map(({ identity, status }) => [identity, status])).toEqual([
      ['expectation', 'not_comparable'],
      ['omitted', 'not_comparable'],
      ['reordered', 'passed'],
      ['replay', 'not_comparable'],
      ['substituted', 'not_comparable'],
    ]);
    expect(report.status).toBe('not_comparable');
  });

  it('requires matching clean classifications and keeps baseline reuse in mixed rosters', () => {
    const baseline = receipt('1', [result('a', 8, 2, 1), result('clean', 0, 0, 0)]);
    const mixed = receipt('2', [result('a', 8, 2, 1), result('clean', 0, 0, 1)]);
    const valid = receipt('3', [result('a', 8, 2, 1), result('clean', 0, 0, 0)]);
    const report = receiptRegressionReport(
      [pair('valid', baseline, valid), pair('clean-drift', baseline, mixed)],
      policy,
    );
    expect(report.comparisons.map(({ identity, status }) => [identity, status])).toEqual([
      ['clean-drift', 'not_comparable'],
      ['valid', 'passed'],
    ]);
    expect(report.status).toBe('not_comparable');
  });

  it('rejects duplicate roster identities and conflicting receipts', () => {
    const baseline = receipt('1', [result('a', 9, 1, 0)]);
    expect(() =>
      receiptRegressionReport(
        [pair('duplicate', baseline, baseline), pair('duplicate', baseline, baseline)],
        policy,
      ),
    ).toThrow();
    expect(() =>
      receiptRegressionReport(
        [
          pair('one', baseline, receipt('2', [result('a', 9, 1, 0)])),
          pair('two', baseline, receipt('2', [result('a', 8, 2, 1)])),
        ],
        policy,
      ),
    ).toThrow();
  });

  it('retains exact configuration checks and rejects tampered metric counts', () => {
    const baseline = receipt('1', [result('a', 9, 1, 0)]);
    const drifted = { ...configuration, presetVersion: '2' };
    expect(
      receiptRegressionReport(
        [
          {
            identity: 'drift',
            baseline: side(baseline),
            candidate: side(receipt('2', [result('a', 9, 1, 0)], true, drifted), drifted),
          },
        ],
        policy,
      ).comparisons[0]?.status,
    ).toBe('not_comparable');
    const tampered = {
      ...baseline,
      outcome: {
        ...baseline.outcome,
        metrics: { ...baseline.outcome.metrics!, truePositives: 8 },
      },
    };
    expect(() =>
      receiptRegressionReport([{ identity: 'tampered', baseline: side(tampered) }], policy),
    ).toThrow();
  });

  it('requires matching valid caseDigest and headDigest by case ID while allowing resultDigest to vary', () => {
    const baseline = receipt('1', [result('a', 8, 2, 1), result('b', 0, 0, 0)]);
    const caseDrift = receipt('2', [
      { ...result('a', 8, 2, 1), caseDigest: hash('a-other') },
      result('b', 0, 0, 0),
    ]);
    const headDrift = receipt('3', [
      result('a', 8, 2, 1),
      { ...result('b', 0, 0, 0), headDigest: hash('head-other') },
    ]);
    const resultDrift = receipt('4', [
      { ...result('b', 0, 0, 0), resultDigest: hash('b-alt-output') },
      { ...result('a', 8, 2, 1), resultDigest: hash('a-alt-output') },
    ]);
    const reorderedHeadDrift = receipt('5', [
      { ...result('b', 0, 0, 0), headDigest: hash('head-reordered') },
      result('a', 8, 2, 1),
    ]);
    const report = receiptRegressionReport(
      [
        pair('case-drift', baseline, caseDrift),
        pair('head-drift', baseline, headDrift),
        pair('result-drift', baseline, resultDrift),
        pair('reordered-head-drift', baseline, reorderedHeadDrift),
      ],
      policy,
    );
    expect(report.comparisons.map(({ identity, status }) => [identity, status])).toEqual([
      ['case-drift', 'not_comparable'],
      ['head-drift', 'not_comparable'],
      ['reordered-head-drift', 'not_comparable'],
      ['result-drift', 'passed'],
    ]);
    expect(report.status).toBe('not_comparable');
  });

  it('marks missing or invalid digest pins as not comparable without throwing', () => {
    const withoutKey = (row: EvaluationCaseResult, key: 'caseDigest' | 'headDigest') => {
      const copy = { ...row } as Record<string, unknown>;
      delete copy[key];
      return copy as unknown as EvaluationCaseResult;
    };
    const baseline = receipt('1', [result('a', 8, 2, 1)]);
    const missingCase = receipt('2', [withoutKey(result('a', 8, 2, 1), 'caseDigest')]);
    const missingHead = receipt('3', [withoutKey(result('a', 8, 2, 1), 'headDigest')]);
    const badCase = receipt('4', [{ ...result('a', 8, 2, 1), caseDigest: 'A'.repeat(64) }]);
    const badHead = receipt('5', [{ ...result('a', 8, 2, 1), headDigest: 'not-a-digest' }]);
    const nullHead = receipt('6', [
      { ...result('a', 8, 2, 1), headDigest: null as unknown as string },
    ]);
    const missingBaseline = receipt('7', [withoutKey(result('a', 8, 2, 1), 'caseDigest')]);
    const report = receiptRegressionReport(
      [
        pair('missing-case', baseline, missingCase),
        pair('missing-head', baseline, missingHead),
        pair('bad-case', baseline, badCase),
        pair('bad-head', baseline, badHead),
        pair('null-head', baseline, nullHead),
        pair('missing-baseline-case', missingBaseline, receipt('8', [result('a', 8, 2, 1)])),
      ],
      policy,
    );
    expect(report.comparisons.map(({ identity, status }) => [identity, status])).toEqual([
      ['bad-case', 'not_comparable'],
      ['bad-head', 'not_comparable'],
      ['missing-baseline-case', 'not_comparable'],
      ['missing-case', 'not_comparable'],
      ['missing-head', 'not_comparable'],
      ['null-head', 'not_comparable'],
    ]);
    expect(report.status).toBe('not_comparable');
  });

  it('keeps a separate genuine regression dominant over snapshot mismatches in a mixed roster', () => {
    const baseline = receipt('1', [result('a', 9, 1, 0), result('b', 0, 0, 0)]);
    const snapshotDrift = pair(
      'snapshot-drift',
      baseline,
      receipt('2', [
        { ...result('a', 9, 1, 0), caseDigest: hash('a-different') },
        result('b', 0, 0, 0),
      ]),
    );
    const validPass = pair(
      'valid-pass',
      baseline,
      receipt('3', [
        { ...result('b', 0, 0, 0), resultDigest: hash('b-output-2') },
        { ...result('a', 9, 1, 0), resultDigest: hash('a-output-2') },
      ]),
    );
    const regressed = pair(
      'regressed',
      baseline,
      receipt('4', [result('a', 5, 5, 4), result('b', 0, 0, 0)]),
    );
    for (const roster of [
      [snapshotDrift, validPass, regressed],
      [regressed, snapshotDrift, validPass],
    ]) {
      const report = receiptRegressionReport(roster, policy);
      expect(report.comparisons.map(({ identity, status }) => [identity, status])).toEqual([
        ['regressed', 'regressed'],
        ['snapshot-drift', 'not_comparable'],
        ['valid-pass', 'passed'],
      ]);
      expect(report.status).toBe('regressed');
    }
  });
});
