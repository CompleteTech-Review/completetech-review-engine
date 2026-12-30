import { describe, expect, it } from 'vitest';
import {
  decideProviderBreakerRetry,
  type ConfirmedProviderFailure,
  type ProviderBreakerRetryInput,
} from '../src/provider-breaker.js';

function baseRetry(): ProviderBreakerRetryInput['retry'] {
  return {
    pin: { workflowKey: 'review', workflowVersion: 1, stageId: 'scan' },
    checkpoint: {
      pin: { workflowKey: 'review', workflowVersion: 1, stageId: 'scan' },
      attempts: 1,
      failure: { kind: 'transient', retryDelayMs: 50 },
    },
    maxAttempts: 4,
    deadlineMs: 1000,
    nowMs: 100,
  };
}

function makeReusedRowFailures(
  rows: ReadonlyArray<ConfirmedProviderFailure>,
): ConfirmedProviderFailure[] {
  const shared: ConfirmedProviderFailure = {
    attemptId: '',
    tenantId: '',
    providerRevision: '',
    sequence: 0,
  };
  const failures: ConfirmedProviderFailure[] = [];
  Object.defineProperty(failures, Symbol.iterator, {
    value: function* () {
      for (const row of rows) {
        shared.attemptId = row.attemptId;
        shared.tenantId = row.tenantId;
        shared.providerRevision = row.providerRevision;
        shared.sequence = row.sequence;
        yield shared;
      }
    },
  });
  return failures;
}

describe('provider breaker window ownership', () => {
  it('rejects a conflicting replay even when the iterator reuses the same row object', () => {
    const failures = makeReusedRowFailures([
      {
        attemptId: 'attempt-1',
        tenantId: 'tenant-a',
        providerRevision: 'provider-revision-7',
        sequence: 1,
      },
      {
        attemptId: 'attempt-2',
        tenantId: 'tenant-a',
        providerRevision: 'provider-revision-7',
        sequence: 2,
      },
      {
        attemptId: 'attempt-1',
        tenantId: 'tenant-a',
        providerRevision: 'provider-revision-7',
        sequence: 2,
      },
    ]);

    expect(() =>
      decideProviderBreakerRetry({
        retry: baseRetry(),
        breaker: {
          tenantId: 'tenant-a',
          providerRevision: 'provider-revision-7',
          threshold: 3,
          failures,
        },
      }),
    ).toThrow('Conflicting provider failure evidence');
  });

  it('counts identical replays once when the iterator reuses the same row object', () => {
    const failures = makeReusedRowFailures([
      {
        attemptId: 'attempt-1',
        tenantId: 'tenant-a',
        providerRevision: 'provider-revision-7',
        sequence: 1,
      },
      {
        attemptId: 'attempt-2',
        tenantId: 'tenant-a',
        providerRevision: 'provider-revision-7',
        sequence: 2,
      },
      {
        attemptId: 'attempt-1',
        tenantId: 'tenant-a',
        providerRevision: 'provider-revision-7',
        sequence: 1,
      },
      {
        attemptId: 'attempt-2',
        tenantId: 'tenant-a',
        providerRevision: 'provider-revision-7',
        sequence: 2,
      },
    ]);

    expect(
      decideProviderBreakerRetry({
        retry: baseRetry(),
        breaker: {
          tenantId: 'tenant-a',
          providerRevision: 'provider-revision-7',
          threshold: 3,
          failures,
        },
      }),
    ).toEqual({
      kind: 'retry',
      nextEligibleAtMs: 150,
      nextAttempt: 2,
    });
  });

  it('opens the breaker exactly at threshold with distinct attempts from a reused row object', () => {
    const belowThreshold = makeReusedRowFailures([
      {
        attemptId: 'attempt-1',
        tenantId: 'tenant-a',
        providerRevision: 'provider-revision-7',
        sequence: 1,
      },
      {
        attemptId: 'attempt-2',
        tenantId: 'tenant-a',
        providerRevision: 'provider-revision-7',
        sequence: 2,
      },
    ]);
    const atThreshold = makeReusedRowFailures([
      {
        attemptId: 'attempt-1',
        tenantId: 'tenant-a',
        providerRevision: 'provider-revision-7',
        sequence: 1,
      },
      {
        attemptId: 'attempt-2',
        tenantId: 'tenant-a',
        providerRevision: 'provider-revision-7',
        sequence: 2,
      },
      {
        attemptId: 'attempt-3',
        tenantId: 'tenant-a',
        providerRevision: 'provider-revision-7',
        sequence: 3,
      },
    ]);

    expect(
      decideProviderBreakerRetry({
        retry: baseRetry(),
        breaker: {
          tenantId: 'tenant-a',
          providerRevision: 'provider-revision-7',
          threshold: 3,
          failures: belowThreshold,
        },
      }),
    ).toEqual({
      kind: 'retry',
      nextEligibleAtMs: 150,
      nextAttempt: 2,
    });

    expect(
      decideProviderBreakerRetry({
        retry: baseRetry(),
        breaker: {
          tenantId: 'tenant-a',
          providerRevision: 'provider-revision-7',
          threshold: 3,
          failures: atThreshold,
        },
      }),
    ).toEqual({ kind: 'breaker_open' });
  });

  it('evaluates threshold and provider scope from one validated snapshot', () => {
    let thresholdReads = 0;
    let tenantReads = 0;
    let revisionReads = 0;
    const failures = makeReusedRowFailures([
      {
        attemptId: 'attempt-1',
        tenantId: 'tenant-a',
        providerRevision: 'provider-revision-7',
        sequence: 1,
      },
      {
        attemptId: 'attempt-2',
        tenantId: 'tenant-a',
        providerRevision: 'provider-revision-7',
        sequence: 2,
      },
    ]);

    const breaker = {
      get tenantId() {
        tenantReads += 1;
        return tenantReads === 1 ? 'tenant-a' : 'tenant-b';
      },
      get providerRevision() {
        revisionReads += 1;
        return revisionReads === 1 ? 'provider-revision-7' : 'provider-revision-8';
      },
      get threshold() {
        thresholdReads += 1;
        return thresholdReads === 1 ? 2 : 99;
      },
      failures,
    };

    expect(
      decideProviderBreakerRetry({
        retry: baseRetry(),
        breaker,
      }),
    ).toEqual({ kind: 'breaker_open' });
    expect(tenantReads).toBe(1);
    expect(revisionReads).toBe(1);
    expect(thresholdReads).toBe(1);
  });

  it('preserves cancellation and unknown_side_effect classifications when open', () => {
    const openFailures = makeReusedRowFailures([
      {
        attemptId: 'attempt-1',
        tenantId: 'tenant-a',
        providerRevision: 'provider-revision-7',
        sequence: 1,
      },
      {
        attemptId: 'attempt-2',
        tenantId: 'tenant-a',
        providerRevision: 'provider-revision-7',
        sequence: 2,
      },
      {
        attemptId: 'attempt-3',
        tenantId: 'tenant-a',
        providerRevision: 'provider-revision-7',
        sequence: 3,
      },
    ]);

    for (const kind of ['cancelled', 'unknown_side_effect'] as const) {
      const retry = baseRetry();
      retry.checkpoint.failure = { kind };
      expect(
        decideProviderBreakerRetry({
          retry,
          breaker: {
            tenantId: 'tenant-a',
            providerRevision: 'provider-revision-7',
            threshold: 3,
            failures: openFailures,
          },
        }),
      ).toEqual({ kind });
    }
  });
});
