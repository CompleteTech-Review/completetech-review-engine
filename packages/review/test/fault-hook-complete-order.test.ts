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
  tool: 'fault-hook-tests' as const,
  origin: 'action' as const,
  tier: 1 as const,
  source: 'test' as const,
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
): PositionedFaultHookObservation => ({
  ...common,
  kind,
  status,
  sequencePosition,
  evidenceRef: extras.evidenceRef ?? `${kind}-${sequencePosition}`,
  ...extras,
});

const attempt = (
  recoveryStatus: 'passed' | 'failed',
  extras: Partial<PositionedFaultHookObservation> = {},
): PositionedFaultHookObservation[] => [
  event('setup', 'passed', 1, extras),
  event('hook', 'triggered', 2, {
    hookId: 'network-timeout',
    observedOperation: 'charge',
    ...extras,
  }),
  event('recovery', recoveryStatus, 3, { hookId: 'network-timeout', ...extras }),
  event('teardown', 'verified', 4, extras),
];

const assess = (
  evidence: PositionedFaultHookObservation[],
  overrides: {
    complete?: boolean;
    finding?: typeof finding;
    scope?: typeof scope;
  } = {},
) =>
  assessFaultHookPhaseOrder({
    scope: overrides.scope ?? scope,
    finding: overrides.finding ?? finding,
    complete: overrides.complete ?? true,
    evidence,
  });

const NO_MATCHING_MESSAGE = 'No matching fault-hook evidence is available for this finding.';
const MATCHING_MESSAGE = 'Matching fault-hook evidence supports this finding.';
const INCOMPLETE_MESSAGE =
  'CI evidence availability is unknown because the snapshot is incomplete.';

describe('fault-hook complete phase order', () => {
  it.each(['passed', 'failed'] as const)(
    'accepts strictly ordered setup < trigger < recovery (%s) < teardown regardless of arrival order',
    (recoveryStatus) => {
      const result = assess([...attempt(recoveryStatus)].reverse());
      expect(result.evidenceLevel).toBe('test_reproduced');
      expect(result.reproducedAttempts).toEqual([
        { testCaseId: 'case-1', attemptId: 'attempt-1', hookId: 'network-timeout' },
      ]);
      expect(result.evidenceRefs).toEqual(['hook-2', 'recovery-3', 'setup-1', 'teardown-4']);
      expect(result.card).toBe(MATCHING_MESSAGE);
      expect(result.summary).toBe(result.card);
    },
  );

  it.each(['passed', 'failed'] as const)(
    'rejects %s recovery when trigger is tied with or follows recovery',
    (recoveryStatus) => {
      for (const recoveryPos of [1, 2]) {
        const result = assess([
          event('setup', 'passed', 0),
          event('hook', 'triggered', 2, { hookId: 'network-timeout', observedOperation: 'charge' }),
          event('recovery', recoveryStatus, recoveryPos, { hookId: 'network-timeout' }),
          event('teardown', 'verified', 4),
        ]);
        expect(result.evidenceLevel).toBe('static_tool');
        expect(result.reproducedAttempts).toEqual([]);
        expect(result.evidenceRefs).toEqual([]);
        expect(result.card).toBe(NO_MATCHING_MESSAGE);
        expect(result.summary).toBe(result.card);
      }
    },
  );

  it.each(['passed', 'failed'] as const)(
    'rejects tied and reversed setup positions for %s recovery',
    (recoveryStatus) => {
      for (const setupPos of [2, 3, 4, 5]) {
        const result = assess([
          event('setup', 'passed', setupPos),
          event('hook', 'triggered', 2, { hookId: 'network-timeout', observedOperation: 'charge' }),
          event('recovery', recoveryStatus, 3, { hookId: 'network-timeout' }),
          event('teardown', 'verified', 4),
        ]);
        expect(result.evidenceLevel).toBe('static_tool');
        expect(result.reproducedAttempts).toEqual([]);
        expect(result.evidenceRefs).toEqual([]);
        expect(result.card).toBe(NO_MATCHING_MESSAGE);
        expect(result.summary).toBe(result.card);
      }
    },
  );

  it.each(['passed', 'failed'] as const)(
    'rejects tied and reversed teardown positions for %s recovery',
    (recoveryStatus) => {
      for (const teardownPos of [0, 1, 2, 3]) {
        const result = assess([
          event('setup', 'passed', 1),
          event('hook', 'triggered', 2, { hookId: 'network-timeout', observedOperation: 'charge' }),
          event('recovery', recoveryStatus, 3, { hookId: 'network-timeout' }),
          event('teardown', 'verified', teardownPos),
        ]);
        expect(result.evidenceLevel).toBe('static_tool');
        expect(result.reproducedAttempts).toEqual([]);
        expect(result.evidenceRefs).toEqual([]);
        expect(result.card).toBe(NO_MATCHING_MESSAGE);
        expect(result.summary).toBe(result.card);
      }
    },
  );

  it.each(['passed', 'failed'] as const)(
    'selects the latest matching trigger between setup and %s recovery and excludes repeated triggers from refs',
    (recoveryStatus) => {
      const result = assess([
        event('setup', 'passed', 2),
        event('hook', 'triggered', 1, {
          hookId: 'network-timeout',
          observedOperation: 'charge',
          evidenceRef: 'hook-before-setup',
        }),
        event('hook', 'triggered', 3, {
          hookId: 'network-timeout',
          observedOperation: 'charge',
          evidenceRef: 'hook-early',
        }),
        event('hook', 'triggered', 4, {
          hookId: 'network-timeout',
          observedOperation: 'charge',
          evidenceRef: 'hook-selected',
        }),
        event('recovery', recoveryStatus, 5, { hookId: 'network-timeout' }),
        event('hook', 'triggered', 5, {
          hookId: 'network-timeout',
          observedOperation: 'charge',
          evidenceRef: 'hook-tied-recovery',
        }),
        event('hook', 'triggered', 6, {
          hookId: 'network-timeout',
          observedOperation: 'charge',
          evidenceRef: 'hook-after-recovery',
        }),
        event('teardown', 'verified', 7),
      ]);
      expect(result.evidenceLevel).toBe('test_reproduced');
      expect(result.reproducedAttempts).toEqual([
        { testCaseId: 'case-1', attemptId: 'attempt-1', hookId: 'network-timeout' },
      ]);
      expect(result.evidenceRefs).toEqual(['hook-selected', 'recovery-5', 'setup-2', 'teardown-7']);
      expect(result.card).toBe(MATCHING_MESSAGE);
      expect(result.summary).toBe(result.card);
    },
  );

  it('supports shared setup and teardown across multiple hooks in the same attempt', () => {
    const result = assess([
      event('setup', 'passed', 1, { hookId: null, evidenceRef: 'shared-setup' }),
      event('hook', 'triggered', 2, {
        hookId: 'hook-a',
        observedOperation: 'charge',
        evidenceRef: 'hook-a-trigger',
      }),
      event('recovery', 'passed', 3, { hookId: 'hook-a', evidenceRef: 'hook-a-recovery' }),
      event('hook', 'triggered', 4, {
        hookId: 'hook-b',
        observedOperation: 'charge',
        evidenceRef: 'hook-b-trigger',
      }),
      event('recovery', 'failed', 5, { hookId: 'hook-b', evidenceRef: 'hook-b-recovery' }),
      event('teardown', 'verified', 6, { hookId: null, evidenceRef: 'shared-teardown' }),
    ]);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.reproducedAttempts).toEqual([
      { testCaseId: 'case-1', attemptId: 'attempt-1', hookId: 'hook-a' },
      { testCaseId: 'case-1', attemptId: 'attempt-1', hookId: 'hook-b' },
    ]);
    expect(result.evidenceRefs).toEqual([
      'hook-a-recovery',
      'hook-a-trigger',
      'hook-b-recovery',
      'hook-b-trigger',
      'shared-setup',
      'shared-teardown',
    ]);
    expect(result.card).toBe(MATCHING_MESSAGE);
    expect(result.summary).toBe(result.card);
  });

  it('keeps qualifying hook intact when a second hook sharing setup and teardown falls outside bounds', () => {
    const result = assess([
      event('setup', 'passed', 1, { hookId: null, evidenceRef: 'shared-setup' }),
      event('hook', 'triggered', 2, {
        hookId: 'hook-a',
        observedOperation: 'charge',
        evidenceRef: 'hook-a-trigger',
      }),
      event('recovery', 'passed', 3, { hookId: 'hook-a', evidenceRef: 'hook-a-recovery' }),
      event('teardown', 'verified', 4, { hookId: null, evidenceRef: 'shared-teardown' }),
      event('hook', 'triggered', 5, {
        hookId: 'hook-b',
        observedOperation: 'charge',
        evidenceRef: 'hook-b-trigger',
      }),
      event('recovery', 'failed', 6, { hookId: 'hook-b', evidenceRef: 'hook-b-recovery' }),
    ]);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.reproducedAttempts).toEqual([
      { testCaseId: 'case-1', attemptId: 'attempt-1', hookId: 'hook-a' },
    ]);
    expect(result.evidenceRefs).toEqual([
      'hook-a-recovery',
      'hook-a-trigger',
      'shared-setup',
      'shared-teardown',
    ]);
    expect(result.card).toBe(MATCHING_MESSAGE);
    expect(result.summary).toBe(result.card);
  });

  it('ignores hook-specific teardown belonging to a different hook', () => {
    const result = assess([
      event('setup', 'passed', 1, { hookId: null, evidenceRef: 'shared-setup' }),
      event('hook', 'triggered', 2, {
        hookId: 'hook-a',
        observedOperation: 'charge',
        evidenceRef: 'hook-a-trigger',
      }),
      event('teardown', 'verified', 3, { hookId: 'hook-b', evidenceRef: 'hook-b-teardown' }),
      event('recovery', 'passed', 4, { hookId: 'hook-a', evidenceRef: 'hook-a-recovery' }),
      event('teardown', 'verified', 5, { hookId: 'hook-a', evidenceRef: 'hook-a-teardown' }),
    ]);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.reproducedAttempts).toEqual([
      { testCaseId: 'case-1', attemptId: 'attempt-1', hookId: 'hook-a' },
    ]);
    expect(result.evidenceRefs).toEqual([
      'hook-a-recovery',
      'hook-a-teardown',
      'hook-a-trigger',
      'shared-setup',
    ]);
  });

  it('promotes level and collects refs only from qualifying interleaved attempts', () => {
    const result = assess([
      // Interleaved runtime attempt with reversed setup and trigger -> must NOT promote to runtime_verified
      event('hook', 'triggered', 1, {
        attemptId: 'attempt-runtime',
        source: 'runtime',
        hookId: 'runtime-hook',
        observedOperation: 'charge',
        evidenceRef: 'rt-hook',
      }),
      event('setup', 'passed', 2, {
        attemptId: 'attempt-runtime',
        source: 'runtime',
        evidenceRef: 'rt-setup',
      }),
      event('setup', 'passed', 3, {
        attemptId: 'attempt-test',
        source: 'test',
        evidenceRef: 'test-setup',
      }),
      event('recovery', 'passed', 4, {
        attemptId: 'attempt-runtime',
        source: 'runtime',
        hookId: 'runtime-hook',
        evidenceRef: 'rt-recovery',
      }),
      event('hook', 'triggered', 5, {
        attemptId: 'attempt-test',
        source: 'test',
        hookId: 'test-hook',
        observedOperation: 'charge',
        evidenceRef: 'test-hook',
      }),
      event('teardown', 'verified', 6, {
        attemptId: 'attempt-runtime',
        source: 'runtime',
        evidenceRef: 'rt-teardown',
      }),
      event('recovery', 'passed', 7, {
        attemptId: 'attempt-test',
        source: 'test',
        hookId: 'test-hook',
        evidenceRef: 'test-recovery',
      }),
      event('teardown', 'verified', 8, {
        attemptId: 'attempt-test',
        source: 'test',
        evidenceRef: 'test-teardown',
      }),
    ]);

    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.reproducedAttempts).toEqual([
      { testCaseId: 'case-1', attemptId: 'attempt-test', hookId: 'test-hook' },
    ]);
    expect(result.evidenceRefs).toEqual([
      'test-hook',
      'test-recovery',
      'test-setup',
      'test-teardown',
    ]);
    expect(result.card).toBe(MATCHING_MESSAGE);
    expect(result.summary).toBe(result.card);
  });

  it('keeps incomplete collection inconclusive with matching card and summary', () => {
    const result = assess(attempt('passed'), { complete: false });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.reproducedAttempts).toEqual([]);
    expect(result.evidenceRefs).toEqual([]);
    expect(result.attemptResults).toEqual([
      {
        testCaseId: 'case-1',
        attemptId: 'attempt-1',
        hookId: 'network-timeout',
        state: 'incomplete',
      },
    ]);
    expect(result.card).toBe(INCOMPLETE_MESSAGE);
    expect(result.summary).toBe(result.card);
  });
});
