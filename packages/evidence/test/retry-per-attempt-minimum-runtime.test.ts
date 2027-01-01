import { describe, expect, it } from 'vitest';
import {
  RETRY_PER_ATTEMPT_MINIMUM_RUNTIME_VERSION,
  assessRetryPerAttemptMinimumRuntime,
  compareRetryPerAttemptMinimumRuntime,
  type RetryPerAttemptRuntimeSchedule,
  type RetryPerAttemptRuntimeSnapshot,
} from '../src/retry-per-attempt-minimum-runtime.js';

const source = (revision = 'head1', patch: Record<string, unknown> = {}) => ({
  repository: 'acme.payments',
  revision,
  path: 'src/retry-client.ts',
  line: 24,
  ...patch,
});

const schedule = (
  revision = 'head1',
  patch: Record<string, unknown> = {},
): RetryPerAttemptRuntimeSchedule =>
  ({
    operationId: 'charge',
    source: source(revision),
    deadlineMs: 1_000,
    minimumUsefulExecutionMs: 200,
    mandatoryCleanupMs: 50,
    attempts: [
      { attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: 400 },
      { attemptNumber: 2, startOffsetMs: 450, attemptTimeoutMs: 400 },
    ],
    ...patch,
  }) as RetryPerAttemptRuntimeSchedule;

const snapshots = (
  beforePatch: Record<string, unknown> = {},
  afterPatch: Record<string, unknown> = {},
): { before: RetryPerAttemptRuntimeSnapshot; after: RetryPerAttemptRuntimeSnapshot } => ({
  before: {
    repository: 'acme.payments',
    revision: 'base1',
    complete: true,
    schedules: [schedule('base1', beforePatch)],
  },
  after: {
    repository: 'acme.payments',
    revision: 'head1',
    complete: true,
    schedules: [schedule('head1', afterPatch)],
  },
});

describe('retry per-attempt minimum runtime', () => {
  describe('single-schedule assessment', () => {
    it('classifies an exact fit with zero shortfall and zero margin', () => {
      const result = assessRetryPerAttemptMinimumRuntime([
        schedule('head1', {
          deadlineMs: 1_000,
          minimumUsefulExecutionMs: 300,
          mandatoryCleanupMs: 100,
          attempts: [
            // Exact fit bounded by attempt timeout (400 < 1000)
            { attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: 400 },
            // Exact fit bounded by both attempt timeout and remaining deadline (400 === 400)
            { attemptNumber: 2, startOffsetMs: 600, attemptTimeoutMs: 400 },
            // Exact fit bounded by remaining deadline (400 < 500)
            { attemptNumber: 3, startOffsetMs: 600, attemptTimeoutMs: 500 },
          ],
        }),
      ]);

      expect(result.validatorVersion).toBe(RETRY_PER_ATTEMPT_MINIMUM_RUNTIME_VERSION);
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.checks).toHaveLength(1);
      expect(result.checks[0]).toMatchObject({
        operationId: 'charge',
        status: 'fits',
        insufficientAttempts: [],
        unknownAttemptNumbers: [],
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_PER_ATTEMPT_MINIMUM_RUNTIME_VERSION,
      });
      expect(result.checks[0]?.attempts).toEqual([
        {
          attemptNumber: 1,
          status: 'exact-fit',
          startsBeforeExpiry: true,
          startOffsetMs: 0,
          attemptTimeoutMs: 400,
          deadlineMs: 1_000,
          remainingDeadlineMs: 1_000,
          effectiveWindowMs: 400,
          mandatoryCleanupMs: 100,
          usableExecutionMs: 300,
          minimumUsefulExecutionMs: 300,
          requiredWindowMs: 400,
          limitingBound: 'attempt-timeout',
          shortfallMs: 0,
          marginMs: 0,
          source: source('head1'),
        },
        {
          attemptNumber: 2,
          status: 'exact-fit',
          startsBeforeExpiry: true,
          startOffsetMs: 600,
          attemptTimeoutMs: 400,
          deadlineMs: 1_000,
          remainingDeadlineMs: 400,
          effectiveWindowMs: 400,
          mandatoryCleanupMs: 100,
          usableExecutionMs: 300,
          minimumUsefulExecutionMs: 300,
          requiredWindowMs: 400,
          limitingBound: 'attempt-timeout-and-deadline',
          shortfallMs: 0,
          marginMs: 0,
          source: source('head1'),
        },
        {
          attemptNumber: 3,
          status: 'exact-fit',
          startsBeforeExpiry: true,
          startOffsetMs: 600,
          attemptTimeoutMs: 500,
          deadlineMs: 1_000,
          remainingDeadlineMs: 400,
          effectiveWindowMs: 400,
          mandatoryCleanupMs: 100,
          usableExecutionMs: 300,
          minimumUsefulExecutionMs: 300,
          requiredWindowMs: 400,
          limitingBound: 'deadline',
          shortfallMs: 0,
          marginMs: 0,
          source: source('head1'),
        },
      ]);
    });

    it('identifies a late retry starting before expiry as insufficient and separates expired starts', () => {
      const result = assessRetryPerAttemptMinimumRuntime([
        schedule('head1', {
          deadlineMs: 1_000,
          minimumUsefulExecutionMs: 200,
          mandatoryCleanupMs: 50,
          attempts: [
            { attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: 400 },
            // Starts before expiry (820 < 1000) but remaining deadline is 180 < 250
            { attemptNumber: 2, startOffsetMs: 820, attemptTimeoutMs: 400 },
            // Starts exactly at expiry (1000 >= 1000) -> does not start before expiry
            { attemptNumber: 3, startOffsetMs: 1_000, attemptTimeoutMs: 400 },
            // Starts after expiry (1150 >= 1000) -> does not start before expiry
            { attemptNumber: 4, startOffsetMs: 1_150, attemptTimeoutMs: 400 },
          ],
        }),
      ]);

      const check = result.checks[0]!;
      expect(check.status).toBe('insufficient');
      expect(check.attempts[0]).toMatchObject({
        attemptNumber: 1,
        status: 'fits',
        usableExecutionMs: 350,
        marginMs: 150,
        shortfallMs: 0,
        limitingBound: 'attempt-timeout',
      });
      expect(check.insufficientAttempts).toEqual([
        {
          attemptNumber: 2,
          status: 'insufficient',
          startsBeforeExpiry: true,
          startOffsetMs: 820,
          attemptTimeoutMs: 400,
          deadlineMs: 1_000,
          remainingDeadlineMs: 180,
          effectiveWindowMs: 180,
          mandatoryCleanupMs: 50,
          usableExecutionMs: 130,
          minimumUsefulExecutionMs: 200,
          requiredWindowMs: 250,
          limitingBound: 'deadline',
          shortfallMs: 70,
          marginMs: 0,
          source: source('head1'),
        },
      ]);
      expect(check.attempts[2]).toMatchObject({
        attemptNumber: 3,
        status: 'expired-before-start',
        startsBeforeExpiry: false,
        remainingDeadlineMs: 0,
      });
      expect(check.attempts[3]).toMatchObject({
        attemptNumber: 4,
        status: 'expired-before-start',
        startsBeforeExpiry: false,
        remainingDeadlineMs: 0,
      });
    });

    it('supports zero mandatory cleanup for exact fits and shortfalls', () => {
      const result = assessRetryPerAttemptMinimumRuntime([
        schedule('head1', {
          deadlineMs: 500,
          minimumUsefulExecutionMs: 200,
          mandatoryCleanupMs: 0,
          attempts: [
            { attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: 200 },
            { attemptNumber: 2, startOffsetMs: 350, attemptTimeoutMs: 200 },
          ],
        }),
      ]);

      const check = result.checks[0]!;
      expect(check.status).toBe('insufficient');
      expect(check.attempts[0]).toMatchObject({
        attemptNumber: 1,
        status: 'exact-fit',
        mandatoryCleanupMs: 0,
        usableExecutionMs: 200,
        shortfallMs: 0,
        marginMs: 0,
        limitingBound: 'attempt-timeout',
      });
      expect(check.insufficientAttempts).toMatchObject([
        {
          attemptNumber: 2,
          status: 'insufficient',
          mandatoryCleanupMs: 0,
          effectiveWindowMs: 150,
          usableExecutionMs: 150,
          requiredWindowMs: 200,
          shortfallMs: 50,
          limitingBound: 'deadline',
        },
      ]);
    });

    it('reports attempt-timeout as the limiting bound when a tightened timeout causes shortfall', () => {
      const result = assessRetryPerAttemptMinimumRuntime([
        schedule('head1', {
          deadlineMs: 2_000,
          minimumUsefulExecutionMs: 200,
          mandatoryCleanupMs: 50,
          attempts: [
            { attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: 300 },
            { attemptNumber: 2, startOffsetMs: 400, attemptTimeoutMs: 180 },
          ],
        }),
      ]);

      expect(result.checks[0]?.insufficientAttempts).toMatchObject([
        {
          attemptNumber: 2,
          status: 'insufficient',
          remainingDeadlineMs: 1_600,
          effectiveWindowMs: 180,
          usableExecutionMs: 130,
          requiredWindowMs: 250,
          limitingBound: 'attempt-timeout',
          shortfallMs: 70,
        },
      ]);
    });

    it('clamps usable execution to zero and computes total shortfall when reserved cleanup exceeds window', () => {
      const result = assessRetryPerAttemptMinimumRuntime([
        schedule('head1', {
          deadlineMs: 1_000,
          minimumUsefulExecutionMs: 100,
          mandatoryCleanupMs: 150,
          attempts: [{ attemptNumber: 2, startOffsetMs: 900, attemptTimeoutMs: 500 }],
        }),
      ]);

      expect(result.checks[0]?.insufficientAttempts[0]).toMatchObject({
        attemptNumber: 2,
        status: 'insufficient',
        effectiveWindowMs: 100,
        mandatoryCleanupMs: 150,
        usableExecutionMs: 0,
        requiredWindowMs: 250,
        limitingBound: 'deadline',
        shortfallMs: 150,
      });
    });

    it('treats explicit null attemptTimeoutMs as no per-attempt timeout while preserving omitted as unknown', () => {
      const result = assessRetryPerAttemptMinimumRuntime([
        schedule('head1', {
          deadlineMs: 500,
          minimumUsefulExecutionMs: 200,
          mandatoryCleanupMs: 50,
          attempts: [
            { attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: null },
            { attemptNumber: 2, startOffsetMs: 300, attemptTimeoutMs: null },
            { attemptNumber: 3, startOffsetMs: 300, attemptTimeoutMs: undefined },
          ],
        }),
      ]);

      const check = result.checks[0]!;
      expect(check.status).toBe('insufficient');
      expect(check.attempts[0]).toMatchObject({
        attemptNumber: 1,
        status: 'fits',
        attemptTimeoutMs: null,
        effectiveWindowMs: 500,
        usableExecutionMs: 450,
        limitingBound: 'deadline',
      });
      expect(check.attempts[1]).toMatchObject({
        attemptNumber: 2,
        status: 'insufficient',
        attemptTimeoutMs: null,
        effectiveWindowMs: 200,
        usableExecutionMs: 150,
        shortfallMs: 50,
        limitingBound: 'deadline',
      });
      expect(check.attempts[2]).toMatchObject({
        attemptNumber: 3,
        status: 'unknown',
        reason: 'missing-evidence',
      });
      expect(check.unknownAttemptNumbers).toEqual([3]);
    });

    it('preserves unknowns for incomplete timing guarantees, missing sources, mismatched identities and unsafe arithmetic', () => {
      const missingFields = assessRetryPerAttemptMinimumRuntime([
        schedule('head1', { operationId: 'no-source', source: undefined }),
        schedule('head1', { operationId: 'no-deadline', deadlineMs: undefined }),
        schedule('head1', { operationId: 'no-cleanup', mandatoryCleanupMs: undefined }),
        schedule('head1', { operationId: 'no-min-work', minimumUsefulExecutionMs: undefined }),
        schedule('head1', { operationId: 'no-attempts', attempts: undefined }),
        schedule('head1', {
          operationId: 'no-start',
          attempts: [{ attemptNumber: 1, attemptTimeoutMs: 400 }],
        }),
        schedule('head1', {
          operationId: 'mismatched-attempt-source',
          attempts: [
            {
              attemptNumber: 1,
              startOffsetMs: 0,
              attemptTimeoutMs: 400,
              source: source('other-rev'),
            },
          ],
        }),
        schedule('head1', {
          operationId: 'overflow',
          minimumUsefulExecutionMs: Number.MAX_SAFE_INTEGER,
          mandatoryCleanupMs: 1,
        }),
      ]);

      const byId = new Map(missingFields.checks.map((check) => [check.operationId, check]));
      expect(byId.get('no-source')).toMatchObject({
        status: 'unknown',
        reason: 'missing-evidence',
      });
      expect(byId.get('no-deadline')).toMatchObject({
        status: 'unknown',
        reason: 'missing-evidence',
      });
      expect(byId.get('no-cleanup')).toMatchObject({
        status: 'unknown',
        reason: 'missing-evidence',
      });
      expect(byId.get('no-min-work')).toMatchObject({
        status: 'unknown',
        reason: 'missing-evidence',
      });
      expect(byId.get('no-attempts')).toMatchObject({
        status: 'unknown',
        reason: 'missing-evidence',
      });
      expect(byId.get('no-start')).toMatchObject({
        status: 'unknown',
        reason: 'missing-evidence',
        unknownAttemptNumbers: [1],
      });
      expect(byId.get('mismatched-attempt-source')).toMatchObject({
        status: 'unknown',
        reason: 'mismatched-identity',
        unknownAttemptNumbers: [1],
      });
      expect(byId.get('overflow')).toMatchObject({
        status: 'unknown',
        reason: 'unsafe-arithmetic',
      });
    });

    it('sorts operations and attempts deterministically regardless of input order and does not mutate inputs', () => {
      const inputs = [
        schedule('head1', {
          operationId: 'refund',
          attempts: [
            { attemptNumber: 3, startOffsetMs: 850, attemptTimeoutMs: 300 },
            { attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: 300 },
          ],
        }),
        schedule('head1', { operationId: 'charge' }),
      ];
      const original = structuredClone(inputs);
      const forward = assessRetryPerAttemptMinimumRuntime(inputs);
      const reversed = assessRetryPerAttemptMinimumRuntime(inputs.slice().reverse());

      expect(forward).toEqual(reversed);
      expect(forward.checks.map((check) => check.operationId)).toEqual(['charge', 'refund']);
      expect(forward.checks[1]?.attempts.map((attempt) => attempt.attemptNumber)).toEqual([1, 3]);
      expect(inputs).toEqual(original);
    });

    it('handles zero attempt timeout, safe integer exact-fit boundary and per-attempt source coordinates', () => {
      const attemptSource = source('head1', { path: 'src/override.ts', line: 99 });
      const result = assessRetryPerAttemptMinimumRuntime([
        schedule('head1', {
          operationId: 'zero-timeout',
          deadlineMs: 500,
          minimumUsefulExecutionMs: 100,
          mandatoryCleanupMs: 25,
          attempts: [
            { attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: 0, source: attemptSource },
          ],
        }),
        schedule('head1', {
          operationId: 'max-safe-fit',
          deadlineMs: Number.MAX_SAFE_INTEGER,
          minimumUsefulExecutionMs: Number.MAX_SAFE_INTEGER - 10,
          mandatoryCleanupMs: 10,
          attempts: [{ attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: null }],
        }),
      ]);

      const byId = new Map(result.checks.map((check) => [check.operationId, check]));
      expect(byId.get('zero-timeout')?.insufficientAttempts[0]).toMatchObject({
        status: 'insufficient',
        effectiveWindowMs: 0,
        usableExecutionMs: 0,
        shortfallMs: 125,
        limitingBound: 'attempt-timeout',
        source: attemptSource,
      });
      expect(byId.get('max-safe-fit')?.attempts[0]).toMatchObject({
        status: 'exact-fit',
        effectiveWindowMs: Number.MAX_SAFE_INTEGER,
        requiredWindowMs: Number.MAX_SAFE_INTEGER,
        usableExecutionMs: Number.MAX_SAFE_INTEGER - 10,
        shortfallMs: 0,
        marginMs: 0,
        limitingBound: 'deadline',
      });
    });
  });

  describe('revision comparison', () => {
    it('flags a newly scheduled late retry that starts before expiry without fitting minimum work plus cleanup', () => {
      const result = compareRetryPerAttemptMinimumRuntime(
        snapshots(
          {
            attempts: [{ attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: 400 }],
          },
          {
            attempts: [
              { attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: 400 },
              { attemptNumber: 2, startOffsetMs: 840, attemptTimeoutMs: 400 },
            ],
          },
        ),
      );

      expect(result).toMatchObject({
        validatorVersion: RETRY_PER_ATTEMPT_MINIMUM_RUNTIME_VERSION,
        status: 'complete',
        evidenceLevel: 'static_tool',
        existingInsufficient: [],
        unassessable: [],
        newlyInsufficient: [
          {
            operationId: 'charge',
            attemptNumber: 2,
            beforeStatus: 'absent',
            after: {
              attemptNumber: 2,
              status: 'insufficient',
              startsBeforeExpiry: true,
              remainingDeadlineMs: 160,
              effectiveWindowMs: 160,
              usableExecutionMs: 110,
              requiredWindowMs: 250,
              limitingBound: 'deadline',
              shortfallMs: 90,
            },
          },
        ],
      });
    });

    it('flags an attempt broken by a tightened per-attempt timeout', () => {
      const result = compareRetryPerAttemptMinimumRuntime(
        snapshots(
          {
            attempts: [
              { attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: 400 },
              { attemptNumber: 2, startOffsetMs: 450, attemptTimeoutMs: 300 },
            ],
          },
          {
            attempts: [
              { attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: 400 },
              { attemptNumber: 2, startOffsetMs: 450, attemptTimeoutMs: 200 },
            ],
          },
        ),
      );

      expect(result.status).toBe('complete');
      expect(result.newlyInsufficient).toMatchObject([
        {
          operationId: 'charge',
          attemptNumber: 2,
          beforeStatus: 'fits',
          after: {
            status: 'insufficient',
            limitingBound: 'attempt-timeout',
            effectiveWindowMs: 200,
            usableExecutionMs: 150,
            shortfallMs: 50,
          },
        },
      ]);
    });

    it('flags attempts broken by larger reserved mandatory cleanup', () => {
      const result = compareRetryPerAttemptMinimumRuntime(
        snapshots(
          {
            deadlineMs: 1_000,
            minimumUsefulExecutionMs: 200,
            mandatoryCleanupMs: 50,
            attempts: [
              { attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: 300 },
              { attemptNumber: 2, startOffsetMs: 700, attemptTimeoutMs: 300 },
            ],
          },
          {
            deadlineMs: 1_000,
            minimumUsefulExecutionMs: 200,
            mandatoryCleanupMs: 140,
            attempts: [
              { attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: 300 },
              { attemptNumber: 2, startOffsetMs: 700, attemptTimeoutMs: 300 },
            ],
          },
        ),
      );

      expect(result.status).toBe('complete');
      expect(result.newlyInsufficient).toMatchObject([
        {
          operationId: 'charge',
          attemptNumber: 1,
          beforeStatus: 'fits',
          after: {
            status: 'insufficient',
            limitingBound: 'attempt-timeout',
            usableExecutionMs: 160,
            shortfallMs: 40,
          },
        },
        {
          operationId: 'charge',
          attemptNumber: 2,
          beforeStatus: 'fits',
          after: {
            status: 'insufficient',
            limitingBound: 'attempt-timeout-and-deadline',
            usableExecutionMs: 160,
            shortfallMs: 40,
          },
        },
      ]);
    });

    it('keeps pre-existing insufficient attempts separate from newly insufficient attempts', () => {
      const result = compareRetryPerAttemptMinimumRuntime(
        snapshots(
          {
            attempts: [
              { attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: 400 },
              { attemptNumber: 2, startOffsetMs: 850, attemptTimeoutMs: 400 },
            ],
          },
          {
            attempts: [
              { attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: 400 },
              { attemptNumber: 2, startOffsetMs: 880, attemptTimeoutMs: 400 },
            ],
          },
        ),
      );

      expect(result.status).toBe('complete');
      expect(result.newlyInsufficient).toEqual([]);
      expect(result.existingInsufficient).toMatchObject([
        {
          operationId: 'charge',
          attemptNumber: 2,
          before: { shortfallMs: 100 },
          after: { shortfallMs: 130 },
        },
      ]);
    });

    it('reports incomplete snapshots, unmatched operations, incompatible sources and unknown attempts as inconclusive', () => {
      const baseSnapshots = snapshots();
      const incomplete = {
        ...baseSnapshots,
        before: { ...baseSnapshots.before, complete: false },
      };
      expect(compareRetryPerAttemptMinimumRuntime(incomplete)).toMatchObject({
        status: 'inconclusive',
        newlyInsufficient: [],
        unassessable: [{ operationId: 'charge', reason: 'incomplete-snapshot' }],
      });

      const incompatiblePath = snapshots({}, { source: source('head1', { path: 'src/other.ts' }) });
      expect(compareRetryPerAttemptMinimumRuntime(incompatiblePath)).toMatchObject({
        status: 'inconclusive',
        unassessable: [{ operationId: 'charge', reason: 'incompatible-source' }],
      });

      const unmatchedBase = snapshots();
      const unmatched = {
        ...unmatchedBase,
        after: {
          ...unmatchedBase.after,
          schedules: [
            ...unmatchedBase.after.schedules,
            schedule('head1', { operationId: 'refund' }),
          ],
        },
      };
      expect(compareRetryPerAttemptMinimumRuntime(unmatched)).toMatchObject({
        status: 'inconclusive',
        unassessable: [{ operationId: 'refund', reason: 'unmatched-operation' }],
      });

      const unknownBefore = compareRetryPerAttemptMinimumRuntime(
        snapshots(
          { attempts: [{ attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: undefined }] },
          { attempts: [{ attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: 100 }] },
        ),
      );
      expect(unknownBefore).toMatchObject({
        status: 'inconclusive',
        newlyInsufficient: [],
        unassessable: [{ operationId: 'charge', attemptNumber: 1, reason: 'missing-evidence' }],
      });
    });

    it('flags an attempt that shifts from expired-before-start into an insufficient pre-expiry start while preserving other unknowns', () => {
      const result = compareRetryPerAttemptMinimumRuntime(
        snapshots(
          {
            deadlineMs: 1_000,
            minimumUsefulExecutionMs: 200,
            mandatoryCleanupMs: 50,
            attempts: [
              { attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: 400 },
              { attemptNumber: 2, startOffsetMs: 1_000, attemptTimeoutMs: 400 },
              { attemptNumber: 3, startOffsetMs: 500, attemptTimeoutMs: 400 },
            ],
          },
          {
            deadlineMs: 1_000,
            minimumUsefulExecutionMs: 200,
            mandatoryCleanupMs: 50,
            attempts: [
              { attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: 400 },
              { attemptNumber: 2, startOffsetMs: 900, attemptTimeoutMs: 400 },
              { attemptNumber: 3, startOffsetMs: 500, attemptTimeoutMs: undefined },
            ],
          },
        ),
      );

      expect(result).toMatchObject({
        status: 'inconclusive',
        newlyInsufficient: [
          {
            operationId: 'charge',
            attemptNumber: 2,
            beforeStatus: 'expired-before-start',
            after: {
              status: 'insufficient',
              startsBeforeExpiry: true,
              remainingDeadlineMs: 100,
              effectiveWindowMs: 100,
              usableExecutionMs: 50,
              shortfallMs: 150,
              limitingBound: 'deadline',
            },
          },
        ],
        unassessable: [{ operationId: 'charge', attemptNumber: 3, reason: 'missing-evidence' }],
      });
    });
  });

  describe('input validation', () => {
    it('rejects malformed inputs, duplicate identities, invalid sources and oversized batches', () => {
      expect(() =>
        assessRetryPerAttemptMinimumRuntime(
          'bad' as unknown as readonly RetryPerAttemptRuntimeSchedule[],
        ),
      ).toThrow('invalid normalized input');
      expect(() =>
        assessRetryPerAttemptMinimumRuntime([schedule('head1', { deadlineMs: -1 })]),
      ).toThrow('invalid normalized input');
      expect(() =>
        assessRetryPerAttemptMinimumRuntime([schedule('head1', { mandatoryCleanupMs: 1.5 })]),
      ).toThrow('invalid normalized input');
      expect(() =>
        assessRetryPerAttemptMinimumRuntime([
          schedule('head1', {
            attempts: [{ attemptNumber: 0, startOffsetMs: 0, attemptTimeoutMs: 100 }],
          }),
        ]),
      ).toThrow('invalid normalized input');
      expect(() =>
        assessRetryPerAttemptMinimumRuntime([
          schedule('head1', {
            attempts: [
              { attemptNumber: 1, startOffsetMs: 0, attemptTimeoutMs: 100 },
              { attemptNumber: 1, startOffsetMs: 50, attemptTimeoutMs: 100 },
            ],
          }),
        ]),
      ).toThrow('invalid normalized input');
      expect(() =>
        assessRetryPerAttemptMinimumRuntime([schedule('head1'), schedule('head1')]),
      ).toThrow('invalid normalized input');
      expect(() =>
        assessRetryPerAttemptMinimumRuntime([
          schedule('head1', { source: source('head1', { path: '../escape.ts' }) }),
        ]),
      ).toThrow('invalid normalized input');
      expect(() =>
        assessRetryPerAttemptMinimumRuntime(
          Array.from({ length: 1_001 }, (_, index) =>
            schedule('head1', { operationId: `op_${index}` }),
          ),
        ),
      ).toThrow('invalid normalized input');

      const sameRevision = snapshots();
      sameRevision.after = {
        ...sameRevision.after,
        revision: 'base1',
        schedules: [schedule('base1')],
      };
      expect(() => compareRetryPerAttemptMinimumRuntime(sameRevision)).toThrow(
        'invalid normalized input',
      );

      const differentRepo = snapshots();
      differentRepo.after = {
        ...differentRepo.after,
        repository: 'other.repo',
        schedules: [schedule('head1', { source: source('head1', { repository: 'other.repo' }) })],
      };
      expect(() => compareRetryPerAttemptMinimumRuntime(differentRepo)).toThrow(
        'invalid normalized input',
      );
    });
  });
});
