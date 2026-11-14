import { describe, expect, it } from 'vitest';
import { throwCleanupFailures } from './support/disposable-postgres.js';

describe('disposable PostgreSQL cleanup errors', () => {
  it('surfaces supervisor failure while retaining cleanup and connection errors', () => {
    const drainError = new Error('pool drain failed');
    const connectionError = new Error('connection terminated');
    const connections = new AggregateError([connectionError], 'connection failed');
    const supervisorError = new Error('disposable PostgreSQL supervisor exited early');

    let result: unknown;
    try {
      throwCleanupFailures([drainError, connections, supervisorError], {
        drainFailed: true,
        supervisorExitedEarly: true,
      });
    } catch (error) {
      result = error;
    }
    expect(result).toBeInstanceOf(AggregateError);
    expect((result as AggregateError).message).toContain('supervisor exited early');
    expect((result as AggregateError).message).toContain('pool drain failed');
    expect((result as AggregateError).errors).toEqual([drainError, connections, supervisorError]);
    expect(connections.errors).toEqual([connectionError]);
  });

  it('keeps arbitrary failure details out of a bounded aggregate message', () => {
    const marker = 'synthetic-sensitive-marker';
    const sensitiveError = new Error(marker + 'x'.repeat(100_000));
    const otherFailure = {
      toString: () => {
        throw new Error('must not stringify');
      },
    };

    let result: unknown;
    try {
      throwCleanupFailures([sensitiveError, otherFailure]);
    } catch (error) {
      result = error;
    }
    expect(result).toBeInstanceOf(AggregateError);
    expect((result as AggregateError).message).toBe('disposable PostgreSQL cleanup failed');
    expect((result as AggregateError).message).not.toContain(marker);
    expect((result as AggregateError).message.length).toBeLessThan(200);
    expect((result as AggregateError).errors).toEqual([sensitiveError, otherFailure]);
  });

  it('preserves a single failure and accepts successful cleanup', () => {
    const failure = new Error('cleanup failed');
    expect(() => throwCleanupFailures([failure])).toThrow(failure);
    expect(() => throwCleanupFailures([])).not.toThrow();
  });
});
