import { describe, expect, it } from 'vitest';
import {
  assessFaultHookFinalCaseReplay,
  type FaultHookFinalCaseSelection,
} from '../src/fault-hook-final-case-replay.js';
import type { PositionedFaultHookObservation } from '../src/fault-hook-phase-order.js';

const scope = {
  tenantId: 'tenant-1',
  installationId: 10,
  repositoryId: 20,
  headSha: 'a'.repeat(40),
};
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'static_tool' };

const event = (
  kind: PositionedFaultHookObservation['kind'],
  status: string,
  sequencePosition: number,
  extras: Partial<PositionedFaultHookObservation> = {},
): PositionedFaultHookObservation => ({
  ...scope,
  findingId: finding.id,
  tool: 'fault-hook-tests',
  origin: 'action',
  tier: 1,
  source: 'test',
  testCaseId: 'case-1',
  attemptId: 'attempt-b',
  expectedOperation: 'charge',
  hookId: null,
  observedOperation: null,
  kind,
  status,
  sequencePosition,
  evidenceRef: `${extras.testCaseId ?? 'case-1'}-${extras.attemptId ?? 'attempt-b'}-${kind}-${sequencePosition}`,
  ...extras,
});

const completeAttempt = (
  overrides: Partial<PositionedFaultHookObservation> = {},
): PositionedFaultHookObservation[] => [
  event('setup', 'passed', 1, overrides),
  event('hook', 'triggered', 2, {
    hookId: 'timeout',
    observedOperation: overrides.expectedOperation ?? 'charge',
    ...overrides,
  }),
  event('recovery', 'failed', 3, { hookId: 'timeout', ...overrides }),
  event('teardown', 'verified', 4, overrides),
];

const replay = (
  evidence: PositionedFaultHookObservation[],
  finalAttempts: FaultHookFinalCaseSelection[],
  overrides: Partial<Parameters<typeof assessFaultHookFinalCaseReplay>[0]> = {},
) =>
  assessFaultHookFinalCaseReplay({
    scope,
    finding,
    complete: true,
    finalAttempts,
    evidence,
    ...overrides,
  });

describe('fault-hook final-case replay', () => {
  it('supports a genuine final reproduction and follows only the selected snapshot', () => {
    const earlier = completeAttempt({ attemptId: 'attempt-z' });
    const final = completeAttempt({ attemptId: 'attempt-a' });
    const result = replay(
      [...final, ...earlier],
      [{ testCaseId: 'case-1', expectedOperation: 'charge', finalAttemptId: 'attempt-a' }],
    );

    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.reproducedAttempts).toEqual([
      { testCaseId: 'case-1', attemptId: 'attempt-a', hookId: 'timeout' },
    ]);
    expect(result.evidenceRefs).toEqual([
      'case-1-attempt-a-hook-2',
      'case-1-attempt-a-recovery-3',
      'case-1-attempt-a-setup-1',
      'case-1-attempt-a-teardown-4',
    ]);
    expect(result.supersededEvidenceRefs).toEqual([
      'case-1-attempt-z-hook-2',
      'case-1-attempt-z-recovery-3',
      'case-1-attempt-z-setup-1',
      'case-1-attempt-z-teardown-4',
    ]);
    expect(result.excludedEvidenceRefs).toEqual(result.supersededEvidenceRefs);
    expect(result.card).toBe('Matching fault-hook evidence supports this finding.');
    expect(result.summary).toBe(result.card);
  });

  it('does not choose attempts by input position or numeric ID comparison', () => {
    // Opaque IDs "10" vs "2": "2" is numerically smaller, "10" is lexicographically smaller.
    // Neither input position nor numeric comparison may override the caller-confirmed selection.
    const attempt10 = completeAttempt({ attemptId: '10' });
    const attempt2 = [
      event('setup', 'passed', 1, { attemptId: '2' }),
      event('hook', 'not-triggered', 2, {
        attemptId: '2',
        hookId: 'timeout',
        observedOperation: 'charge',
      }),
      event('teardown', 'verified', 3, { attemptId: '2' }),
    ];

    const selected2 = replay(
      [...attempt10, ...attempt2],
      [{ testCaseId: 'case-1', expectedOperation: 'charge', finalAttemptId: '2' }],
    );
    expect(selected2.evidenceLevel).toBe('static_tool');
    expect(selected2.reproducedAttempts).toEqual([]);
    expect(selected2.evidenceRefs).toEqual([]);
    expect(selected2.card).toMatch(/no matching fault-hook evidence/i);

    const selected10 = replay(
      [...attempt2, ...attempt10],
      [{ testCaseId: 'case-1', expectedOperation: 'charge', finalAttemptId: '10' }],
    );
    expect(selected10.evidenceLevel).toBe('test_reproduced');
    expect(selected10.reproducedAttempts).toEqual([
      { testCaseId: 'case-1', attemptId: '10', hookId: 'timeout' },
    ]);
  });

  it('keeps a superseded failure from promoting a finding after a selected retry with no recovery observation', () => {
    const earlierFailure = completeAttempt({ attemptId: 'attempt-1' });
    const selectedRetryWithoutRecovery = [
      event('setup', 'passed', 1, { attemptId: 'attempt-2' }),
      event('hook', 'triggered', 2, {
        attemptId: 'attempt-2',
        hookId: 'timeout',
        observedOperation: 'charge',
      }),
      event('teardown', 'verified', 3, { attemptId: 'attempt-2' }),
    ];

    const result = replay(
      [...earlierFailure, ...selectedRetryWithoutRecovery],
      [{ testCaseId: 'case-1', expectedOperation: 'charge', finalAttemptId: 'attempt-2' }],
    );

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.reproducedAttempts).toEqual([]);
    expect(result.attemptResults).toEqual([
      {
        testCaseId: 'case-1',
        attemptId: 'attempt-2',
        hookId: 'timeout',
        state: 'recovery_not_evaluated',
      },
    ]);
    expect(result.evidenceRefs).toEqual([]);
    expect(result.supersededEvidenceRefs).toHaveLength(4);
    expect(result.card).toBe('No matching fault-hook evidence is available for this finding.');
    expect(result.summary).toBe(result.card);
  });

  it('handles two interleaved cases reusing attempt IDs without cross-contamination', () => {
    const caseAAttempt1 = completeAttempt({
      testCaseId: 'case-a',
      attemptId: 'attempt-1',
      expectedOperation: 'charge',
    });
    const caseAAttempt2 = [
      event('setup', 'passed', 10, {
        testCaseId: 'case-a',
        attemptId: 'attempt-2',
        expectedOperation: 'charge',
      }),
      event('hook', 'not-triggered', 11, {
        testCaseId: 'case-a',
        attemptId: 'attempt-2',
        expectedOperation: 'charge',
        hookId: 'timeout',
        observedOperation: 'charge',
      }),
      event('teardown', 'verified', 12, {
        testCaseId: 'case-a',
        attemptId: 'attempt-2',
        expectedOperation: 'charge',
      }),
    ];
    const caseBAttempt1 = completeAttempt({
      testCaseId: 'case-b',
      attemptId: 'attempt-1',
      expectedOperation: 'refund',
      source: 'runtime',
      tier: 2,
      origin: 'alert',
    });
    const caseBAttempt2 = [
      event('setup', 'passed', 20, {
        testCaseId: 'case-b',
        attemptId: 'attempt-2',
        expectedOperation: 'refund',
        source: 'runtime',
        tier: 2,
        origin: 'alert',
      }),
    ];

    const interleaved = [
      caseAAttempt1[0]!,
      caseBAttempt2[0]!,
      caseAAttempt2[0]!,
      caseBAttempt1[0]!,
      caseAAttempt1[1]!,
      caseBAttempt1[1]!,
      caseAAttempt2[1]!,
      caseBAttempt1[2]!,
      caseAAttempt1[2]!,
      caseAAttempt2[2]!,
      caseBAttempt1[3]!,
      caseAAttempt1[3]!,
    ];

    const result = replay(interleaved, [
      { testCaseId: 'case-a', expectedOperation: 'charge', finalAttemptId: 'attempt-2' },
      { testCaseId: 'case-b', expectedOperation: 'refund', finalAttemptId: 'attempt-1' },
    ]);

    expect(result.evidenceLevel).toBe('runtime_verified');
    expect(result.reproducedAttempts).toEqual([
      { testCaseId: 'case-b', attemptId: 'attempt-1', hookId: 'timeout' },
    ]);
    expect(result.evidenceRefs).toEqual([
      'case-b-attempt-1-hook-2',
      'case-b-attempt-1-recovery-3',
      'case-b-attempt-1-setup-1',
      'case-b-attempt-1-teardown-4',
    ]);
    expect(result.supersededEvidenceRefs).toContain('case-a-attempt-1-recovery-3');
    expect(result.supersededEvidenceRefs).toContain('case-b-attempt-2-setup-20');
    expect(result.selectedAttempts).toEqual([
      {
        testCaseId: 'case-a',
        expectedOperation: 'charge',
        finalAttemptId: 'attempt-2',
        observationCount: 3,
      },
      {
        testCaseId: 'case-b',
        expectedOperation: 'refund',
        finalAttemptId: 'attempt-1',
        observationCount: 4,
      },
    ]);
  });

  it('rejects reproduction when setup and teardown are split across attempts', () => {
    const splitEvidence = [
      event('setup', 'passed', 1, { attemptId: 'attempt-1' }),
      event('hook', 'triggered', 2, {
        attemptId: 'attempt-2',
        hookId: 'timeout',
        observedOperation: 'charge',
      }),
      event('recovery', 'failed', 3, { attemptId: 'attempt-2', hookId: 'timeout' }),
      event('teardown', 'verified', 4, { attemptId: 'attempt-1' }),
    ];

    const result = replay(splitEvidence, [
      { testCaseId: 'case-1', expectedOperation: 'charge', finalAttemptId: 'attempt-2' },
    ]);

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.reproducedAttempts).toEqual([]);
    expect(result.attemptResults).toEqual([
      { testCaseId: 'case-1', attemptId: 'attempt-2', hookId: 'timeout', state: 'setup_failed' },
    ]);
    expect(result.evidenceRefs).toEqual([]);
    expect(result.supersededEvidenceRefs).toEqual([
      'case-1-attempt-1-setup-1',
      'case-1-attempt-1-teardown-4',
    ]);
  });

  it('rejects stale scope evidence even when it lives in an earlier unselected attempt', () => {
    const staleEarlier = completeAttempt({ attemptId: 'attempt-1', headSha: 'b'.repeat(40) });
    const currentFinal = completeAttempt({ attemptId: 'attempt-2' });

    expect(() =>
      replay(
        [...staleEarlier, ...currentFinal],
        [{ testCaseId: 'case-1', expectedOperation: 'charge', finalAttemptId: 'attempt-2' }],
      ),
    ).toThrow(/scope mismatch/i);
  });

  it('preserves tenant, installation, repository, head, and finding checks', () => {
    const final = completeAttempt({ attemptId: 'attempt-1' });
    const selection = [
      { testCaseId: 'case-1', expectedOperation: 'charge', finalAttemptId: 'attempt-1' },
    ];

    expect(() => replay(final, selection, { scope: { ...scope, tenantId: 'other' } })).toThrow(
      /scope mismatch/i,
    );
    expect(() => replay(final, selection, { scope: { ...scope, installationId: 99 } })).toThrow(
      /scope mismatch/i,
    );
    expect(() => replay(final, selection, { scope: { ...scope, repositoryId: 99 } })).toThrow(
      /scope mismatch/i,
    );
    expect(() =>
      replay(final, selection, { finding: { ...finding, headSha: 'c'.repeat(40) } }),
    ).toThrow(/scope mismatch/i);

    const otherFinding = completeAttempt({ attemptId: 'attempt-1', findingId: 'other-finding' });
    const unmatched = replay(otherFinding, selection);
    expect(unmatched.evidenceLevel).toBe('static_tool');
    expect(unmatched.reproducedAttempts).toEqual([]);
    expect(unmatched.card).toMatch(/no matching fault-hook evidence/i);
  });

  it('rejects conflicting and duplicate final attempt selections', () => {
    const final = completeAttempt({ attemptId: 'attempt-1' });

    expect(() =>
      replay(final, [
        { testCaseId: 'case-1', expectedOperation: 'charge', finalAttemptId: 'attempt-1' },
        { testCaseId: 'case-1', expectedOperation: 'charge', finalAttemptId: 'attempt-2' },
      ]),
    ).toThrow(/conflicting final fault-hook attempt selection/i);

    expect(() =>
      replay(final, [
        { testCaseId: 'case-1', expectedOperation: 'charge', finalAttemptId: 'attempt-1' },
        { testCaseId: 'case-1', expectedOperation: 'charge', finalAttemptId: 'attempt-1' },
      ]),
    ).toThrow(/duplicate final fault-hook attempt selection/i);
  });

  it('reports incomplete snapshots as unknown availability without promoting evidence', () => {
    const final = completeAttempt({ attemptId: 'attempt-1' });
    const result = replay(
      final,
      [{ testCaseId: 'case-1', expectedOperation: 'charge', finalAttemptId: 'attempt-1' }],
      { complete: false },
    );

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.reproducedAttempts).toEqual([]);
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toBe(
      'CI evidence availability is unknown because the snapshot is incomplete.',
    );
    expect(result.summary).toBe(result.card);
  });

  it('keeps stronger existing evidence levels unchanged and excludes unselected cases', () => {
    const final = completeAttempt({ attemptId: 'attempt-1' });
    const unselectedCase = completeAttempt({
      testCaseId: 'case-2',
      attemptId: 'attempt-9',
      source: 'runtime',
      tier: 2,
    });

    const result = replay(
      [...final, ...unselectedCase],
      [{ testCaseId: 'case-1', expectedOperation: 'charge', finalAttemptId: 'attempt-1' }],
    );
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.excludedEvidenceRefs).toHaveLength(4);
    expect(result.supersededEvidenceRefs).toEqual([]);

    const stronger = replay(
      final,
      [{ testCaseId: 'case-1', expectedOperation: 'charge', finalAttemptId: 'attempt-1' }],
      { finding: { ...finding, evidenceLevel: 'runtime_verified' } },
    );
    expect(stronger.evidenceLevel).toBe('runtime_verified');
  });

  it('rejects out-of-range sequence positions deterministically', () => {
    const invalid = [event('setup', 'passed', -1, { attemptId: 'attempt-1' })];
    expect(() =>
      replay(invalid, [
        { testCaseId: 'case-1', expectedOperation: 'charge', finalAttemptId: 'attempt-1' },
      ]),
    ).toThrow();
  });
});
