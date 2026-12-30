import { describe, expect, it } from 'vitest';
import { assessResilienceGuardFaultHookResults } from '../src/resilience-fault-hook-results.js';

const scope = { tenantId: 'tenant', installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const common = {
  ...scope,
  findingId: 'finding',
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
const attempt = (overrides: Record<string, unknown> = {}) => {
  const { kind: onlyKind, status: onlyStatus, ...values } = overrides;
  return [
    { ...common, kind: 'setup', status: 'passed', evidenceRef: 'setup-ref', ...values },
    {
      ...common,
      kind: 'hook',
      status: 'triggered',
      observedOperation: 'charge',
      hookId: 'network-timeout',
      evidenceRef: 'hook-ref',
      ...values,
    },
    {
      ...common,
      kind: 'recovery',
      status: 'passed',
      hookId: 'network-timeout',
      evidenceRef: 'recovery-ref',
      ...values,
    },
    { ...common, kind: 'teardown', status: 'verified', evidenceRef: 'teardown-ref', ...values },
  ].map((record) =>
    record.kind === onlyKind
      ? {
          ...record,
          ...values,
          ...(onlyStatus === undefined ? {} : { status: onlyStatus }),
          ...overrides,
        }
      : record,
  );
};
const input = { scope, finding, complete: true, evidence: attempt() };

describe('ResilienceGuard fault-hook CI results', () => {
  it('requires intended hook and operation plus associated evaluated recovery and verified teardown', () => {
    const result = assessResilienceGuardFaultHookResults(input);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['hook-ref', 'recovery-ref', 'setup-ref', 'teardown-ref']);
    expect(result.reproducedAttempts).toEqual([
      { testCaseId: 'case-1', attemptId: 'attempt-1', hookId: 'network-timeout' },
    ]);
  });

  it('assesses several hooks in one case independently and preserves tier and source', () => {
    const first = attempt();
    const second = attempt({
      attemptId: 'attempt-2',
      expectedOperation: 'refund',
      hookId: 'dependency-reset',
      observedOperation: 'refund',
      evidenceRef: 'second-ref',
      tier: 2,
      source: 'runtime',
    });
    const result = assessResilienceGuardFaultHookResults({
      ...input,
      evidence: [...first, ...second],
    });
    expect(result.evidenceLevel).toBe('runtime_verified');
    expect(result.evidenceRefs).toContain('second-ref');
    expect(result.reproducedAttempts).toHaveLength(2);
  });

  it('only uses setup and teardown for the same hook or the whole attempt', () => {
    for (const kind of ['setup', 'teardown']) {
      const evidence = attempt().map((item) =>
        item.kind === kind ? { ...item, hookId: 'other-hook' } : item,
      );
      const result = assessResilienceGuardFaultHookResults({ ...input, evidence });
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.reproducedAttempts).toEqual([]);
    }
    const evidence = attempt().map((item) =>
      item.kind === 'setup' || item.kind === 'teardown'
        ? { ...item, hookId: 'network-timeout' }
        : item,
    );
    expect(assessResilienceGuardFaultHookResults({ ...input, evidence }).evidenceLevel).toBe(
      'test_reproduced',
    );
  });

  it('does not join repeated attempts with mismatched identities or operations', () => {
    const records = [
      ...attempt({ attemptId: 'attempt-a', kind: 'setup', status: 'passed' }),
      {
        ...common,
        attemptId: 'attempt-a',
        kind: 'hook',
        status: 'triggered',
        observedOperation: 'charge',
        hookId: 'network-timeout',
        evidenceRef: 'hook-a',
      },
      {
        ...common,
        attemptId: 'attempt-b',
        kind: 'recovery',
        status: 'passed',
        hookId: 'network-timeout',
        evidenceRef: 'recovery-b',
      },
      {
        ...common,
        attemptId: 'attempt-a',
        kind: 'recovery',
        status: 'passed',
        hookId: 'different-hook',
        evidenceRef: 'wrong-hook-recovery',
      },
      {
        ...common,
        attemptId: 'attempt-a',
        kind: 'recovery',
        expectedOperation: 'refund',
        status: 'passed',
        hookId: 'network-timeout',
        evidenceRef: 'wrong-operation-recovery',
      },
      {
        ...common,
        attemptId: 'attempt-a',
        kind: 'teardown',
        status: 'verified',
        evidenceRef: 'teardown-a',
      },
    ];
    const result = assessResilienceGuardFaultHookResults({ ...input, evidence: records });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.reproducedAttempts).toEqual([]);
  });

  it.each([
    ['setup failure', { kind: 'setup', status: 'failed' }, 'setup_failed'],
    ['disabled hook', { kind: 'hook', status: 'disabled' }, 'hook_disabled'],
    ['untriggered hook', { kind: 'hook', status: 'not-triggered' }, 'hook_not_triggered'],
    ['unrelated operation', { kind: 'hook', observedOperation: 'refund' }, 'operation_mismatch'],
    [
      'unrelated assertion failure',
      { kind: 'recovery', status: 'not-evaluated' },
      'recovery_not_evaluated',
    ],
    ['missing teardown evidence', { kind: 'teardown', status: 'missing' }, 'teardown_missing'],
    ['failed teardown evidence', { kind: 'teardown', status: 'failed' }, 'teardown_failed'],
  ] as const)('keeps %s distinct from reproduced behavior', (_label, change, state) => {
    const result = assessResilienceGuardFaultHookResults({ ...input, evidence: attempt(change) });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.reproducedAttempts).toEqual([]);
    expect(result.attemptResults.map((item) => item.state)).toContain(state);
  });

  it('counts an evaluated recovery assertion for both successful recovery and verified failure', () => {
    for (const status of ['passed', 'failed']) {
      const result = assessResilienceGuardFaultHookResults({
        ...input,
        evidence: attempt({ kind: 'recovery', status }),
      });
      expect(result.evidenceLevel).toBe('test_reproduced');
      expect(result.reproducedAttempts).toHaveLength(1);
    }
  });

  it('retains existing stronger evidence and explains empty evidence on the card and summary', () => {
    const stronger = assessResilienceGuardFaultHookResults({
      ...input,
      finding: { ...finding, evidenceLevel: 'runtime_verified' },
    });
    expect(stronger.evidenceLevel).toBe('runtime_verified');
    for (const evidence of [[], attempt({ kind: 'hook', status: 'not-triggered' })]) {
      const empty = assessResilienceGuardFaultHookResults({ ...input, evidence });
      expect(empty.card).toMatch(/no matching fault-hook evidence/i);
      expect(empty.summary).toBe(empty.card);
    }
  });

  it('rejects stale heads, wrong repositories and malformed bounded evidence without mutation', () => {
    for (const bad of [
      { ...input, scope: { ...scope, headSha: 'b'.repeat(40) } },
      { ...input, evidence: attempt({ repositoryId: 3 }) },
      { ...input, finding: { ...finding, headSha: 'b'.repeat(40) } },
      { ...input, evidence: attempt({ tier: 3 }) },
    ]) {
      const before = structuredClone(bad);
      expect(() => assessResilienceGuardFaultHookResults(bad)).toThrow();
      expect(bad).toEqual(before);
    }
  });
});
