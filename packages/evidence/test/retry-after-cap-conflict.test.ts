import { describe, expect, it } from 'vitest';
import {
  assessRetryAfterCapConflicts,
  type RetryAfterCapConflictInput,
} from '../src/retry-after-cap-conflict.js';

const source = { repository: 'repo', revision: 'abc123', path: 'src/retry.ts', line: 24 };
const base: RetryAfterCapConflictInput = {
  source,
  minimumSource: { ...source, path: 'src/caller.ts', line: 8 },
  capSource: { ...source, path: 'src/policy.ts', line: 12 },
  attemptsUsed: 1,
  totalAttempts: 3,
  elapsedMs: 10,
  backoffDelayMs: 80,
  minRetryDelayMs: 80,
  perAttemptMs: 20,
  deadlineMs: 500,
  maxDelayMs: 60,
  delayUnit: 'ms',
  operationOrder: ['backoff', 'minimum', 'maximum', 'cap'],
  onExcessiveWait: 'shorten',
};

const run = (inputs: unknown[]) =>
  assessRetryAfterCapConflicts(inputs as RetryAfterCapConflictInput[]);

describe('retry-after cap conflict assessment', () => {
  it('accepts equality between the cap and caller minimum', () => {
    const check = run([{ ...base, backoffDelayMs: 20, minRetryDelayMs: 60, maxDelayMs: 60 }])
      .checks[0];
    expect(check).toMatchObject({
      status: 'safe',
      requiredDelayMs: 60,
      effectiveDelayMs: 60,
      shortfallMs: 0,
    });
  });

  it('reports a proven shortfall when the cap follows the maximum operation', () => {
    const check = run([base]).checks[0];
    expect(check).toMatchObject({
      status: 'conflict',
      source,
      minimumSource: base.minimumSource,
      capSource: base.capSource,
      requiredDelayMs: 80,
      capDelayMs: 60,
      effectiveDelayMs: 60,
      shortfallMs: 20,
      capAppliedAfterMaximum: true,
    });
  });

  it('allows a cap on local backoff when the larger caller minimum wins afterward', () => {
    const check = run([
      {
        ...base,
        backoffDelayMs: 120,
        minRetryDelayMs: 80,
        maxDelayMs: 40,
        operationOrder: ['backoff', 'cap', 'minimum', 'maximum'],
      },
    ]).checks[0];
    expect(check).toMatchObject({
      status: 'safe',
      requiredDelayMs: 120,
      effectiveDelayMs: 80,
      shortfallMs: 0,
      capAppliedAfterMaximum: false,
    });
  });

  it('treats a zero cap as a conflict when it caps the combined delay', () => {
    expect(run([{ ...base, maxDelayMs: 0 }]).checks[0]).toMatchObject({
      status: 'conflict',
      effectiveDelayMs: 0,
      shortfallMs: 80,
    });
  });

  it('reports stop behavior without scheduling a shortened retry', () => {
    expect(run([{ ...base, onExcessiveWait: 'stop' }]).checks[0]).toMatchObject({
      status: 'stopped',
      requiredDelayMs: 80,
      shortfallMs: 20,
      capAppliedAfterMaximum: true,
    });
    expect(run([{ ...base, onExcessiveWait: 'stop' }]).checks[0]?.effectiveDelayMs).toBeUndefined();
  });

  it('gives exhausted attempts precedence over missing operation details', () => {
    expect(run([{ source, attemptsUsed: 3, totalAttempts: 3 }]).checks[0]).toMatchObject({
      status: 'exhausted',
      reason: 'attempts-exhausted',
    });
  });

  it('marks ambiguous operation order and unsupported units unknown', () => {
    const [ambiguous, unsupported] = run([
      { ...base, operationOrder: ['backoff', 'minimum', 'cap', 'cap'] },
      { ...base, delayUnit: 'seconds' },
    ]).checks;
    expect(ambiguous).toMatchObject({ status: 'unknown', reason: 'ambiguous-order' });
    expect(unsupported).toMatchObject({ status: 'unknown', reason: 'unsupported-unit' });
  });
});
