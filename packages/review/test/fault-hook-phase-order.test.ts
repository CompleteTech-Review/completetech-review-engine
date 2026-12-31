import { describe, expect, it } from 'vitest';
import {
  assessFaultHookPhaseOrder,
  type PositionedFaultHookObservation,
} from '../src/fault-hook-phase-order.js';

const scope = { tenantId: 'tenant', installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding', headSha: scope.headSha, evidenceLevel: 'static_tool' };
const common = {
  ...scope,
  findingId: finding.id,
  tool: 'fault-hook-tests',
  origin: 'action',
  tier: 1,
  source: 'test',
  testCaseId: 'case-1',
  attemptId: 'attempt-1',
  expectedOperation: 'charge',
  hookId: null,
  observedOperation: null,
};
const event = (
  kind: PositionedFaultHookObservation['kind'],
  status: string,
  sequencePosition: number,
  extras: Partial<PositionedFaultHookObservation> = {},
): PositionedFaultHookObservation =>
  ({
    ...common,
    kind,
    status,
    sequencePosition,
    evidenceRef: `${kind}-${sequencePosition}`,
    ...extras,
  }) as PositionedFaultHookObservation;
const attempt = () => [
  event('setup', 'passed', 1),
  event('hook', 'triggered', 2, { hookId: 'network-timeout', observedOperation: 'charge' }),
  event('recovery', 'failed', 3, { hookId: 'network-timeout' }),
  event('teardown', 'verified', 4),
];
const input = { scope, finding, complete: true, evidence: attempt() };

const assess = (evidence = input.evidence, overrides = {}) =>
  assessFaultHookPhaseOrder({ ...input, evidence, ...overrides });

describe('fault-hook phase order', () => {
  it('uses explicit positions regardless of array arrival order', () => {
    const result = assess([...attempt()].reverse());
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.reproducedAttempts).toHaveLength(1);
  });

  it('does not pass a recovery failure asserted before its trigger', () => {
    const result = assess([
      event('setup', 'passed', 1),
      event('recovery', 'failed', 2, { hookId: 'network-timeout' }),
      event('hook', 'triggered', 3, { hookId: 'network-timeout', observedOperation: 'charge' }),
      event('teardown', 'verified', 4),
    ]);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.reproducedAttempts).toEqual([]);
  });

  it('accepts repeated triggers only when a matching trigger precedes the recovery', () => {
    const result = assess([
      event('setup', 'passed', 1),
      event('hook', 'triggered', 2, { hookId: 'network-timeout', observedOperation: 'charge' }),
      event('hook', 'triggered', 3, { hookId: 'network-timeout', observedOperation: 'charge' }),
      event('recovery', 'failed', 4, { hookId: 'network-timeout' }),
      event('teardown', 'verified', 5),
    ]);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.reproducedAttempts).toHaveLength(1);
  });

  it('suppresses matching triggers tied with or following the failed recovery', () => {
    for (const repeatedPosition of [3, 4]) {
      const result = assess([
        event('setup', 'passed', 1),
        event('hook', 'triggered', 2, { hookId: 'network-timeout', observedOperation: 'charge' }),
        event('recovery', 'failed', 3, { hookId: 'network-timeout' }),
        event('hook', 'triggered', repeatedPosition, {
          hookId: 'network-timeout',
          observedOperation: 'charge',
        }),
        event('teardown', 'verified', 5),
      ]);
      expect(result.evidenceLevel).toBe('test_reproduced');
      expect(result.reproducedAttempts).toHaveLength(1);
    }
  });

  it('treats tied trigger and recovery positions as inconclusive', () => {
    const result = assess([
      event('setup', 'passed', 1),
      event('hook', 'triggered', 2, { hookId: 'network-timeout', observedOperation: 'charge' }),
      event('recovery', 'failed', 2, { hookId: 'network-timeout' }),
      event('teardown', 'verified', 3),
    ]);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.reproducedAttempts).toEqual([]);
  });

  it('keeps disabled hooks, another operation, and teardown failures from supporting recovery', () => {
    const disabled = attempt().map((item) =>
      item.kind === 'hook' ? { ...item, status: 'disabled' } : item,
    );
    expect(assess(disabled).reproducedAttempts).toEqual([]);
    const otherOperation = attempt().map((item) =>
      item.kind === 'hook'
        ? { ...item, expectedOperation: 'refund', observedOperation: 'refund' }
        : item,
    );
    expect(assess(otherOperation).reproducedAttempts).toEqual([]);
    const teardownFailed = attempt().map((item) =>
      item.kind === 'teardown' ? { ...item, status: 'failed' } : item,
    );
    expect(assess(teardownFailed).reproducedAttempts).toEqual([]);
  });

  it('does not infer order across teardown and recovery positions', () => {
    const result = assess([
      event('setup', 'passed', 1),
      event('hook', 'triggered', 2, { hookId: 'network-timeout', observedOperation: 'charge' }),
      event('teardown', 'verified', 3),
      event('recovery', 'failed', 4, { hookId: 'network-timeout' }),
    ]);
    expect(result.reproducedAttempts).toEqual([]);
  });

  it('treats teardown tied with either the trigger or recovery as intervening', () => {
    for (const teardownPosition of [2, 3]) {
      const result = assess([
        event('setup', 'passed', 1),
        event('hook', 'triggered', 2, { hookId: 'network-timeout', observedOperation: 'charge' }),
        event('teardown', 'verified', teardownPosition),
        event('recovery', 'failed', 3, { hookId: 'network-timeout' }),
      ]);
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.reproducedAttempts).toEqual([]);
    }
  });

  it('keeps incomplete evidence inconclusive and preserves stronger findings', () => {
    expect(assess(attempt(), { complete: false }).evidenceLevel).toBe('static_tool');
    expect(
      assess(attempt(), { finding: { ...finding, evidenceLevel: 'runtime_verified' } })
        .evidenceLevel,
    ).toBe('runtime_verified');
  });

  it('rejects stale repository and head scope, and retains explicit empty-evidence wording', () => {
    expect(() => assess(attempt(), { scope: { ...scope, repositoryId: 9 } })).toThrow(
      /scope mismatch/i,
    );
    expect(() => assess(attempt(), { scope: { ...scope, installationId: 9 } })).toThrow(
      /scope mismatch/i,
    );
    expect(() => assess(attempt(), { finding: { ...finding, headSha: 'b'.repeat(40) } })).toThrow();
    expect(() => assess(attempt().map((item) => ({ ...item, headSha: 'b'.repeat(40) })))).toThrow(
      /scope mismatch/i,
    );
    const empty = assess([]);
    expect(empty.card).toMatch(/no matching fault-hook evidence/i);
    expect(empty.summary).toBe(empty.card);
  });
});
