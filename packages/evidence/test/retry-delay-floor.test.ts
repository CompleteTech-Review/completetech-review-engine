import { describe, expect, it } from 'vitest';
import {
  assessRetryDelayFloors,
  RETRY_DELAY_FLOOR_VERSION,
  type RetryDelayFloorInput,
  type RetryDelayRequirement,
  type RetryDelaySchedule,
} from '../src/retry-delay-floor.js';

const scheduleSource = {
  repository: 'repo',
  revision: 'abc123',
  path: 'src/retry-schedule.ts',
  line: 12,
};

const requirementSource = {
  repository: 'repo',
  revision: 'abc123',
  path: 'src/retry-policy.ts',
  line: 30,
};

const baseSchedule: RetryDelaySchedule = {
  id: 'default-schedule',
  source: scheduleSource,
  entries: [
    { ordinal: 1, minDelayMs: 500, maxDelayMs: 1000 },
    { ordinal: 2, minDelayMs: 1000, maxDelayMs: 2000 },
  ],
};

const baseRequirement: RetryDelayRequirement = {
  policyId: 'api-policy',
  errorClass: 'rate_limit',
  scheduleId: 'default-schedule',
  minWaitMs: 1000,
  source: requirementSource,
};

const run = (input: unknown) => assessRetryDelayFloors(input as RetryDelayFloorInput);

describe('retry delay floor assessment', () => {
  it('separates guaranteed too-early retries from ranges that only permit one', () => {
    const result = run({
      schedules: [
        {
          id: 'sched',
          source: scheduleSource,
          entries: [
            { ordinal: 1, minDelayMs: 200, maxDelayMs: 999 },
            { ordinal: 2, minDelayMs: 200, maxDelayMs: 1000 },
            { ordinal: 3, minDelayMs: 1000, maxDelayMs: 1500 },
          ],
        },
      ],
      requirements: [
        {
          policyId: 'billing',
          errorClass: 'throttled',
          scheduleId: 'sched',
          minWaitMs: 1000,
          source: requirementSource,
        },
      ],
    });

    expect(result.validatorVersion).toBe(RETRY_DELAY_FLOOR_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.checks).toEqual([
      {
        status: 'guaranteed-too-early',
        policyId: 'billing',
        errorClass: 'throttled',
        scheduleId: 'sched',
        ordinal: 1,
        minDelayMs: 200,
        maxDelayMs: 999,
        minWaitMs: 1000,
        shortfallMinMs: 800,
        shortfallMaxMs: 1,
        requirementSource,
        scheduleSource,
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_FLOOR_VERSION,
      },
      {
        status: 'may-retry-too-early',
        policyId: 'billing',
        errorClass: 'throttled',
        scheduleId: 'sched',
        ordinal: 2,
        minDelayMs: 200,
        maxDelayMs: 1000,
        minWaitMs: 1000,
        shortfallMinMs: 800,
        shortfallMaxMs: 0,
        requirementSource,
        scheduleSource,
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_FLOOR_VERSION,
      },
      {
        status: 'meets-floor',
        policyId: 'billing',
        errorClass: 'throttled',
        scheduleId: 'sched',
        ordinal: 3,
        minDelayMs: 1000,
        maxDelayMs: 1500,
        minWaitMs: 1000,
        shortfallMinMs: 0,
        shortfallMaxMs: 0,
        requirementSource,
        scheduleSource,
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_FLOOR_VERSION,
      },
    ]);
  });

  it('treats equality with the minimum as meeting the floor', () => {
    const result = run({
      schedules: [
        {
          id: 'exact',
          source: scheduleSource,
          entries: [
            { ordinal: 1, minDelayMs: 1000, maxDelayMs: 1000 },
            { ordinal: 2, minDelayMs: 1000, maxDelayMs: 2500 },
          ],
        },
      ],
      requirements: [{ ...baseRequirement, scheduleId: 'exact', minWaitMs: 1000 }],
    });

    expect(result.checks).toHaveLength(2);
    for (const check of result.checks) {
      expect(check).toMatchObject({
        status: 'meets-floor',
        policyId: 'api-policy',
        errorClass: 'rate_limit',
        shortfallMinMs: 0,
        shortfallMaxMs: 0,
      });
    }
  });

  it('handles zero lower bounds accurately', () => {
    const result = run({
      schedules: [
        {
          id: 'zero-lower',
          source: scheduleSource,
          entries: [
            { ordinal: 1, minDelayMs: 0, maxDelayMs: 0 },
            { ordinal: 2, minDelayMs: 0, maxDelayMs: 500 },
            { ordinal: 3, minDelayMs: 0, maxDelayMs: 1000 },
          ],
        },
      ],
      requirements: [
        { ...baseRequirement, errorClass: 'retryable', scheduleId: 'zero-lower', minWaitMs: 500 },
        { ...baseRequirement, errorClass: 'no_floor', scheduleId: 'zero-lower', minWaitMs: 0 },
      ],
    });

    const noFloor = result.checks.filter((check) => check.errorClass === 'no_floor');
    expect(noFloor.map((check) => check.status)).toEqual([
      'meets-floor',
      'meets-floor',
      'meets-floor',
    ]);

    const retryable = result.checks.filter((check) => check.errorClass === 'retryable');
    expect(retryable.map((check) => [check.ordinal, check.status, check.shortfallMaxMs])).toEqual([
      [1, 'guaranteed-too-early', 500],
      [2, 'may-retry-too-early', 0],
      [3, 'may-retry-too-early', 0],
    ]);
  });

  it('skips floor violations for terminal error classes', () => {
    const result = run({
      schedules: [],
      requirements: [
        {
          policyId: 'api-policy',
          errorClass: 'invalid_request',
          terminal: true,
          source: requirementSource,
        },
        {
          policyId: 'api-policy',
          errorClass: 'forbidden',
          terminal: true,
          scheduleId: 'missing-schedule',
          minWaitMs: 5000,
          source: requirementSource,
        },
      ],
    });

    expect(result.checks).toEqual([
      {
        status: 'terminal',
        policyId: 'api-policy',
        errorClass: 'forbidden',
        scheduleId: 'missing-schedule',
        requirementSource,
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_FLOOR_VERSION,
      },
      {
        status: 'terminal',
        policyId: 'api-policy',
        errorClass: 'invalid_request',
        requirementSource,
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_FLOOR_VERSION,
      },
    ]);
  });

  it('reports missing schedule evidence, missing fields, and invalid bounds as unknown', () => {
    const result = run({
      schedules: [
        { id: 'empty-entries', source: scheduleSource, entries: [] },
        { id: 'no-entries', source: scheduleSource },
        { id: 'no-source', entries: [{ ordinal: 1, minDelayMs: 100, maxDelayMs: 200 }] },
        {
          id: 'bad-entries',
          source: scheduleSource,
          entries: [
            { ordinal: 1, minDelayMs: undefined, maxDelayMs: 200 },
            { ordinal: 2, minDelayMs: 500, maxDelayMs: 100 },
            { ordinal: 3, minDelayMs: -1, maxDelayMs: 100 },
          ],
        },
      ],
      requirements: [
        { ...baseRequirement, errorClass: 'c1', scheduleId: undefined },
        { ...baseRequirement, errorClass: 'c2', scheduleId: 'nonexistent' },
        { ...baseRequirement, errorClass: 'c3', scheduleId: 'empty-entries' },
        { ...baseRequirement, errorClass: 'c4', scheduleId: 'no-entries' },
        { ...baseRequirement, errorClass: 'c5', scheduleId: 'no-source' },
        { ...baseRequirement, errorClass: 'c6', scheduleId: 'bad-entries' },
        { ...baseRequirement, errorClass: 'c7', scheduleId: 'bad-entries', minWaitMs: undefined },
        { ...baseRequirement, errorClass: 'c8', scheduleId: 'bad-entries', source: undefined },
      ],
    });

    const byKey = (errorClass: string) =>
      result.checks.filter((check) => check.errorClass === errorClass);

    expect(byKey('c1')[0]).toMatchObject({
      status: 'unknown',
      reason: 'missing-schedule-evidence',
    });
    expect(byKey('c2')[0]).toMatchObject({
      status: 'unknown',
      reason: 'missing-schedule-evidence',
    });
    expect(byKey('c3')[0]).toMatchObject({
      status: 'unknown',
      reason: 'missing-schedule-evidence',
    });
    expect(byKey('c4')[0]).toMatchObject({
      status: 'unknown',
      reason: 'missing-schedule-evidence',
    });
    expect(byKey('c5')[0]).toMatchObject({
      status: 'unknown',
      reason: 'missing-schedule-evidence',
    });
    expect(byKey('c6').map((check) => [check.ordinal, check.status, check.reason])).toEqual([
      [1, 'unknown', 'missing-schedule-evidence'],
      [2, 'unknown', 'invalid-range'],
      [3, 'unknown', 'missing-schedule-evidence'],
    ]);
    expect(byKey('c7')[0]).toMatchObject({ status: 'unknown', reason: 'missing-evidence' });
    expect(byKey('c8')[0]).toMatchObject({ status: 'unknown', reason: 'missing-evidence' });
  });

  it('reflects changed minimum wait requirements against the same schedule', () => {
    const before = run({
      schedules: [baseSchedule],
      requirements: [{ ...baseRequirement, minWaitMs: 500 }],
    });
    const after = run({
      schedules: [baseSchedule],
      requirements: [{ ...baseRequirement, minWaitMs: 1200 }],
    });

    expect(before.checks.map((check) => check.status)).toEqual(['meets-floor', 'meets-floor']);
    expect(after.checks.map((check) => check.status)).toEqual([
      'guaranteed-too-early',
      'may-retry-too-early',
    ]);
  });

  it('evaluates two error classes sharing one schedule independently', () => {
    const result = run({
      schedules: [baseSchedule],
      requirements: [
        {
          policyId: 'policy-a',
          errorClass: 'rate_limit',
          scheduleId: 'default-schedule',
          minWaitMs: 1500,
          source: requirementSource,
        },
        {
          policyId: 'policy-a',
          errorClass: 'transient_timeout',
          scheduleId: 'default-schedule',
          minWaitMs: 500,
          source: requirementSource,
        },
      ],
    });

    expect(
      result.checks.map((check) => [check.policyId, check.errorClass, check.ordinal, check.status]),
    ).toEqual([
      ['policy-a', 'rate_limit', 1, 'guaranteed-too-early'],
      ['policy-a', 'rate_limit', 2, 'may-retry-too-early'],
      ['policy-a', 'transient_timeout', 1, 'meets-floor'],
      ['policy-a', 'transient_timeout', 2, 'meets-floor'],
    ]);
  });

  it('produces identical deterministic output regardless of input ordering', () => {
    const ordered = run({
      schedules: [
        {
          id: 'sched-a',
          source: scheduleSource,
          entries: [
            { ordinal: 1, minDelayMs: 100, maxDelayMs: 200 },
            { ordinal: 2, minDelayMs: 300, maxDelayMs: 400 },
          ],
        },
        {
          id: 'sched-b',
          source: scheduleSource,
          entries: [{ ordinal: 1, minDelayMs: 500, maxDelayMs: 600 }],
        },
      ],
      requirements: [
        { ...baseRequirement, policyId: 'p1', errorClass: 'a', scheduleId: 'sched-a' },
        { ...baseRequirement, policyId: 'p1', errorClass: 'b', scheduleId: 'sched-b' },
        { ...baseRequirement, policyId: 'p2', errorClass: 'a', scheduleId: 'sched-a' },
      ],
    });

    const reordered = run({
      schedules: [
        {
          id: 'sched-b',
          source: scheduleSource,
          entries: [{ ordinal: 1, minDelayMs: 500, maxDelayMs: 600 }],
        },
        {
          id: 'sched-a',
          source: scheduleSource,
          entries: [
            { ordinal: 2, minDelayMs: 300, maxDelayMs: 400 },
            { ordinal: 1, minDelayMs: 100, maxDelayMs: 200 },
          ],
        },
      ],
      requirements: [
        { ...baseRequirement, policyId: 'p2', errorClass: 'a', scheduleId: 'sched-a' },
        { ...baseRequirement, policyId: 'p1', errorClass: 'b', scheduleId: 'sched-b' },
        { ...baseRequirement, policyId: 'p1', errorClass: 'a', scheduleId: 'sched-a' },
      ],
    });

    expect(reordered).toEqual(ordered);
  });

  it('reports ambiguous schedule, requirement, and ordinal identities deterministically', () => {
    const duplicateSchedule = run({
      schedules: [
        {
          id: 'dup',
          source: scheduleSource,
          entries: [{ ordinal: 1, minDelayMs: 100, maxDelayMs: 200 }],
        },
        {
          id: 'dup',
          source: scheduleSource,
          entries: [{ ordinal: 1, minDelayMs: 500, maxDelayMs: 600 }],
        },
        {
          id: 'unreferenced-dup',
          source: scheduleSource,
          entries: [{ ordinal: 1, minDelayMs: 100, maxDelayMs: 200 }],
        },
        {
          id: 'unreferenced-dup',
          source: scheduleSource,
          entries: [{ ordinal: 1, minDelayMs: 200, maxDelayMs: 300 }],
        },
      ],
      requirements: [{ ...baseRequirement, scheduleId: 'dup' }],
    });

    expect(duplicateSchedule.checks).toEqual([
      {
        status: 'unknown',
        policyId: 'api-policy',
        errorClass: 'rate_limit',
        scheduleId: 'dup',
        requirementSource,
        reason: 'ambiguous-identity',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_FLOOR_VERSION,
      },
      {
        status: 'unknown',
        scheduleId: 'unreferenced-dup',
        reason: 'ambiguous-identity',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_FLOOR_VERSION,
      },
    ]);

    const duplicateRequirement = run({
      schedules: [baseSchedule],
      requirements: [
        { ...baseRequirement, minWaitMs: 500 },
        { ...baseRequirement, minWaitMs: 1500 },
      ],
    });
    expect(duplicateRequirement.checks).toEqual([
      {
        status: 'unknown',
        policyId: 'api-policy',
        errorClass: 'rate_limit',
        reason: 'ambiguous-identity',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_FLOOR_VERSION,
      },
    ]);

    const duplicateOrdinal = run({
      schedules: [
        {
          id: 'dup-ord',
          source: scheduleSource,
          entries: [
            { ordinal: 1, minDelayMs: 100, maxDelayMs: 200 },
            { ordinal: 1, minDelayMs: 1000, maxDelayMs: 1500 },
            { ordinal: 2, minDelayMs: 1200, maxDelayMs: 1500 },
          ],
        },
      ],
      requirements: [{ ...baseRequirement, scheduleId: 'dup-ord', minWaitMs: 1000 }],
    });

    expect(duplicateOrdinal.checks).toEqual([
      {
        status: 'unknown',
        policyId: 'api-policy',
        errorClass: 'rate_limit',
        scheduleId: 'dup-ord',
        ordinal: 1,
        requirementSource,
        scheduleSource,
        reason: 'ambiguous-identity',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_FLOOR_VERSION,
      },
      {
        status: 'meets-floor',
        policyId: 'api-policy',
        errorClass: 'rate_limit',
        scheduleId: 'dup-ord',
        ordinal: 2,
        minDelayMs: 1200,
        maxDelayMs: 1500,
        minWaitMs: 1000,
        shortfallMinMs: 0,
        shortfallMaxMs: 0,
        requirementSource,
        scheduleSource,
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_FLOOR_VERSION,
      },
    ]);
  });

  it('copies source references and enforces input shape and size limits', () => {
    const mutableScheduleSource = { ...scheduleSource };
    const mutableRequirementSource = { ...requirementSource };
    const result = run({
      schedules: [{ ...baseSchedule, source: mutableScheduleSource }],
      requirements: [{ ...baseRequirement, source: mutableRequirementSource }],
    });
    mutableScheduleSource.path = 'mutated-schedule.ts';
    mutableRequirementSource.path = 'mutated-requirement.ts';
    expect(result.checks[0]?.scheduleSource?.path).toBe('src/retry-schedule.ts');
    expect(result.checks[0]?.requirementSource?.path).toBe('src/retry-policy.ts');

    const maxEntries = Array.from({ length: 1000 }, (_, index) => ({
      ordinal: index + 1,
      minDelayMs: 1000,
      maxDelayMs: 1000,
    }));
    const atLimit = run({
      schedules: [{ id: 'max', source: scheduleSource, entries: maxEntries }],
      requirements: [{ ...baseRequirement, scheduleId: 'max', minWaitMs: 1000 }],
    });
    expect(atLimit.checks).toHaveLength(1000);

    expect(() =>
      run({
        schedules: [
          {
            id: 'over',
            source: scheduleSource,
            entries: [...maxEntries, { ordinal: 1001, minDelayMs: 0, maxDelayMs: 0 }],
          },
        ],
        requirements: [],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      run({
        schedules: Array.from({ length: 1001 }, (_, index) => ({ id: `s-${index}` })),
        requirements: [],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      run({
        schedules: [],
        requirements: Array.from({ length: 1001 }, (_, index) => ({
          policyId: 'p',
          errorClass: `e-${index}`,
        })),
      }),
    ).toThrow('invalid normalized input');

    expect(() => run(null)).toThrow('invalid normalized input');
    expect(() => run({ schedules: {}, requirements: [] })).toThrow('invalid normalized input');
    expect(() =>
      run({
        schedules: [{ id: 'bad', source: { ...scheduleSource, path: '../escape.ts' } }],
        requirements: [],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        schedules: [{ id: 'bad-line', source: { ...scheduleSource, line: 0 } }],
        requirements: [],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        schedules: [{ id: 'bad-ordinal', entries: [{ ordinal: 0, minDelayMs: 0, maxDelayMs: 0 }] }],
        requirements: [],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      run({
        schedules: [{ id: 'bad id with spaces' }],
        requirements: [],
      }),
    ).toThrow('invalid normalized input');
  });
});
