import { describe, expect, it } from 'vitest';
import { evaluationDocumentDigest, type EvaluationReceipt } from '@ctr/db';
import { comparePrecision } from '../src/regression-policy.js';

const configuration = {
  mode: 'mock-default-v1',
  agent: 'mock-reviewer',
  agentVersion: '1.0.0',
  model: 'ctr-mock/heuristic-v1',
  preset: 'default',
  perCaseTimeoutMs: 10000,
  totalTimeoutMs: 60000,
} as const;
function receipt(precision: number | null): EvaluationReceipt {
  return {
    runId: '10000000-0000-4000-8000-000000000001',
    corpusDigest: 'a'.repeat(64),
    configurationDigest: evaluationDocumentDigest(configuration),
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/mock-default-v1',
      nodeVersion: 'v24',
      executableDigest: 'b'.repeat(64),
    },
    outcome: { status: 'completed', metrics: { precision } },
  } as EvaluationReceipt;
}
const policy = { version: 1, maxPrecisionDecline: 0.05 } as const;
describe('local precision comparator', () => {
  it('preserves zero tolerance by default', () => {
    expect(comparePrecision(receipt(0.89), receipt(0.9))).toMatchObject({
      status: 'regressed',
      policy: { version: 1, maxPrecisionDecline: 0 },
    });
    expect(comparePrecision(receipt(0.9), receipt(0.9)).status).toBe('passed');
  });
  it('allows declines through the supplied threshold and rejects larger declines', () => {
    expect(comparePrecision(receipt(0.86), receipt(0.9), policy)).toMatchObject({
      status: 'passed',
      policy,
    });
    expect(comparePrecision(receipt(0.84), receipt(0.9), policy).status).toBe('regressed');
  });
  it('marks mismatched identity, incomplete runs and undefined precision incomparable', () => {
    const baseline = receipt(0.9);
    expect(
      comparePrecision({ ...receipt(0.9), corpusDigest: 'c'.repeat(64) }, baseline, policy).status,
    ).toBe('not_comparable');
    expect(
      comparePrecision({ ...receipt(0.9), configurationDigest: 'c'.repeat(64) }, baseline, policy)
        .status,
    ).toBe('not_comparable');
    expect(
      comparePrecision(
        { ...receipt(0.9), outcome: { status: 'failed', metrics: null } },
        baseline,
        policy,
      ).status,
    ).toBe('not_comparable');
    expect(comparePrecision(receipt(null), baseline, policy).status).toBe('not_comparable');
    expect(comparePrecision(receipt(0.9), receipt(null), policy).status).toBe('not_comparable');
    expect(
      comparePrecision(
        {
          ...receipt(0.9),
          runtimeProvenance: {
            ...baseline.runtimeProvenance,
            runnerVersion: 'ctr-eval/recorded-reference-v1',
          },
        },
        baseline,
        policy,
      ).status,
    ).toBe('not_comparable');
    expect(
      comparePrecision(
        receipt(0.9),
        { ...baseline, outcome: { status: 'incomplete', metrics: null } },
        policy,
      ).status,
    ).toBe('not_comparable');
  });
  it('rejects policy accessors without invoking them', () => {
    let accessed = false;
    const unsafe = {
      version: 1 as const,
      get maxPrecisionDecline() {
        accessed = true;
        return 0;
      },
    };
    expect(() => comparePrecision(receipt(0.9), receipt(0.9), unsafe)).toThrow();
    expect(accessed).toBe(false);
  });
  it.each([-1, 2, NaN, Infinity])('rejects invalid tolerance %s', (maxPrecisionDecline) => {
    expect(() =>
      comparePrecision(receipt(0.9), receipt(0.9), { version: 1, maxPrecisionDecline }),
    ).toThrow();
  });
});
