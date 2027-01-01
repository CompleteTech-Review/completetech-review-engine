import { describe, expect, it } from 'vitest';
import {
  RETRY_DEADLINE_CLEANUP_RESERVE_VERSION,
  assessRetryDeadlineCleanupReserves,
  type RetryDeadlineCleanupReservePolicy,
} from '../src/retry-deadline-cleanup-reserve.js';

const source = { repository: 'repo', revision: 'abc123', path: 'src/retry.ts', line: 12 };
const cleanupSource = { repository: 'repo', revision: 'abc123', path: 'src/cleanup.ts', line: 4 };

const policy: RetryDeadlineCleanupReservePolicy = {
  source,
  cleanupSource,
  totalAttempts: 3,
  perAttemptMs: 20,
  retryDelayBoundsMs: [{ max: 5 }, { max: 7 }],
  deadlineMs: 80,
  cleanupReserveMs: 10,
};

const run = (policies: unknown[]) =>
  assessRetryDeadlineCleanupReserves(policies as RetryDeadlineCleanupReservePolicy[]);

describe('retry deadline cleanup reserves', () => {
  it('identifies a schedule that fits the raw deadline but lacks cleanup reserve', () => {
    const result = run([policy]);
    expect(result.validatorVersion).toBe(RETRY_DEADLINE_CLEANUP_RESERVE_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.checks[0]).toEqual({
      status: 'reserve-shortfall',
      source,
      cleanupSource,
      worstCaseMs: 72,
      deadlineMs: 80,
      headroomMs: 8,
      excessMs: 0,
      cleanupReserveMs: 10,
      totalWithReserveMs: 82,
      shortfallMs: 2,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_DEADLINE_CLEANUP_RESERVE_VERSION,
    });
  });

  it('treats exact equality with the cleanup reserve as fitting', () => {
    const result = run([{ ...policy, cleanupReserveMs: 8 }]);
    expect(result.checks[0]).toMatchObject({
      status: 'fits-with-reserve',
      worstCaseMs: 72,
      deadlineMs: 80,
      headroomMs: 8,
      excessMs: 0,
      cleanupReserveMs: 8,
      totalWithReserveMs: 80,
      shortfallMs: 0,
      source,
      cleanupSource,
    });
  });

  it('supports an explicitly declared zero cleanup reserve', () => {
    const result = run([{ ...policy, deadlineMs: 72, cleanupReserveMs: 0 }]);
    expect(result.checks[0]).toMatchObject({
      status: 'fits-with-reserve',
      worstCaseMs: 72,
      deadlineMs: 72,
      headroomMs: 0,
      cleanupReserveMs: 0,
      totalWithReserveMs: 72,
      shortfallMs: 0,
    });
  });

  it('handles a single attempt with no retries', () => {
    const [fit, shortfall] = run([
      { ...policy, totalAttempts: 1, retryDelayBoundsMs: [], deadlineMs: 30, cleanupReserveMs: 10 },
      { ...policy, totalAttempts: 1, retryDelayBoundsMs: [], deadlineMs: 29, cleanupReserveMs: 10 },
    ]).checks;
    expect(fit).toMatchObject({
      status: 'fits-with-reserve',
      worstCaseMs: 20,
      deadlineMs: 30,
      headroomMs: 10,
      cleanupReserveMs: 10,
      totalWithReserveMs: 30,
      shortfallMs: 0,
    });
    expect(shortfall).toMatchObject({
      status: 'reserve-shortfall',
      worstCaseMs: 20,
      deadlineMs: 29,
      headroomMs: 9,
      cleanupReserveMs: 10,
      totalWithReserveMs: 30,
      shortfallMs: 1,
    });
  });

  it('catches growth in the last retry delay that consumes cleanup headroom', () => {
    const [before, after] = run([
      { ...policy, deadlineMs: 82, retryDelayBoundsMs: [{ max: 5 }, { max: 7 }] },
      { ...policy, deadlineMs: 82, retryDelayBoundsMs: [{ max: 5 }, { max: 8 }] },
    ]).checks;
    expect(before).toMatchObject({
      status: 'fits-with-reserve',
      worstCaseMs: 72,
      headroomMs: 10,
      shortfallMs: 0,
    });
    expect(after).toMatchObject({
      status: 'reserve-shortfall',
      worstCaseMs: 73,
      headroomMs: 9,
      cleanupReserveMs: 10,
      totalWithReserveMs: 83,
      shortfallMs: 1,
    });
  });

  it('responds to a changed cleanup allowance without changing the retry schedule', () => {
    const [smaller, larger] = run([
      { ...policy, cleanupReserveMs: 5 },
      { ...policy, cleanupReserveMs: 12 },
    ]).checks;
    expect(smaller).toMatchObject({
      status: 'fits-with-reserve',
      headroomMs: 8,
      cleanupReserveMs: 5,
      shortfallMs: 0,
    });
    expect(larger).toMatchObject({
      status: 'reserve-shortfall',
      headroomMs: 8,
      cleanupReserveMs: 12,
      totalWithReserveMs: 84,
      shortfallMs: 4,
    });
  });

  it('keeps schedules already over deadline before cleanup distinct from reserve shortfalls', () => {
    const result = run([{ ...policy, deadlineMs: 70, cleanupReserveMs: 10 }]);
    expect(result.checks[0]).toMatchObject({
      status: 'exceeds-deadline',
      worstCaseMs: 72,
      deadlineMs: 70,
      headroomMs: 0,
      excessMs: 2,
      cleanupReserveMs: 10,
      totalWithReserveMs: 82,
      shortfallMs: 12,
      source,
      cleanupSource,
    });
  });

  it('distinguishes incomplete or invalid schedules as unknown rather than safe', () => {
    const cases: Array<{ input: unknown; reason: string }> = [
      { input: { ...policy, cleanupReserveMs: undefined }, reason: 'missing-cleanup-reserve' },
      { input: { ...policy, cleanupReserveMs: -1 }, reason: 'missing-cleanup-reserve' },
      { input: { ...policy, cleanupReserveMs: 1.5 }, reason: 'missing-cleanup-reserve' },
      { input: { ...policy, source: undefined }, reason: 'missing-evidence' },
      { input: { ...policy, perAttemptMs: undefined }, reason: 'missing-evidence' },
      { input: { ...policy, deadlineMs: undefined }, reason: 'missing-evidence' },
      { input: { ...policy, retryDelayBoundsMs: undefined }, reason: 'missing-evidence' },
      {
        input: { ...policy, retryDelayBoundsMs: [{ max: 5 }] },
        reason: 'inconsistent-attempt-count',
      },
    ];
    for (const { input, reason } of cases) {
      const check = run([input]).checks[0];
      expect(check?.status).toBe('unknown');
      expect(check?.reason).toBe(reason);
      expect(check?.evidenceLevel).toBe('static_tool');
    }
  });

  it('marks arithmetic overflow as unknown both in the retry envelope and when adding reserve', () => {
    const [envelopeOverflow, reserveOverflow] = run([
      {
        ...policy,
        totalAttempts: 2,
        perAttemptMs: Number.MAX_SAFE_INTEGER,
        retryDelayBoundsMs: [{ max: 1 }],
        deadlineMs: Number.MAX_SAFE_INTEGER,
        cleanupReserveMs: 1,
      },
      {
        ...policy,
        totalAttempts: 1,
        perAttemptMs: 10,
        retryDelayBoundsMs: [],
        deadlineMs: 100,
        cleanupReserveMs: Number.MAX_SAFE_INTEGER,
      },
    ]).checks;
    expect(envelopeOverflow).toMatchObject({ status: 'unknown', reason: 'unsafe-arithmetic' });
    expect(reserveOverflow).toMatchObject({ status: 'unknown', reason: 'unsafe-arithmetic' });
  });

  it('omits cleanupSource when not supplied and does not alias caller source objects', () => {
    const localSource = { ...source };
    const localCleanup = { ...cleanupSource };
    const result = run([{ ...policy, source: localSource, cleanupSource: localCleanup }]);
    localSource.line = 999;
    localCleanup.line = 888;
    expect(result.checks[0]?.source?.line).toBe(12);
    expect(result.checks[0]?.cleanupSource?.line).toBe(4);

    const withoutCleanupSource = run([{ ...policy, cleanupSource: undefined }]).checks[0];
    expect(withoutCleanupSource?.cleanupSource).toBeUndefined();
    expect(withoutCleanupSource?.source).toEqual(source);
  });

  it('rejects malformed input containers and oversized batches', () => {
    expect(() => run('bad' as unknown as unknown[])).toThrow('invalid normalized input');
    expect(() => run([null])).toThrow('invalid normalized input');
    expect(() => run(Array(1001).fill(policy))).toThrow('invalid normalized input');
    expect(() =>
      run([{ ...policy, cleanupSource: { ...cleanupSource, path: '../escape.ts' } }]),
    ).toThrow('invalid normalized input');
  });
});
