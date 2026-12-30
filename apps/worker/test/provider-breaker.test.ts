import { describe, expect, it } from 'vitest';
import {
  decideProviderBreakerRetry,
  type ProviderBreakerRetryInput,
} from '../src/provider-breaker.js';

const input: ProviderBreakerRetryInput = {
  retry: {
    pin: { workflowKey: 'review', workflowVersion: 1, stageId: 'scan' },
    checkpoint: {
      pin: { workflowKey: 'review', workflowVersion: 1, stageId: 'scan' },
      attempts: 1,
      failure: { kind: 'transient', retryDelayMs: 50 },
    },
    maxAttempts: 4,
    deadlineMs: 1000,
    nowMs: 100,
  },
  breaker: {
    tenantId: 'tenant-a',
    providerRevision: 'provider-revision-7',
    threshold: 3,
    failures: [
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
    ],
  },
};

describe('provider breaker retry decision', () => {
  it('allows a retry immediately below threshold and opens at threshold', () => {
    expect(decideProviderBreakerRetry(input)).toEqual({
      kind: 'retry',
      nextEligibleAtMs: 150,
      nextAttempt: 2,
    });
    const atThreshold = {
      ...input,
      breaker: {
        ...input.breaker,
        failures: [
          ...input.breaker.failures,
          {
            attemptId: 'attempt-3',
            tenantId: 'tenant-a',
            providerRevision: 'provider-revision-7',
            sequence: 3,
          },
        ],
      },
    };
    expect(decideProviderBreakerRetry(atThreshold)).toEqual({ kind: 'breaker_open' });
  });

  it('counts unique attempts after identical replay duplicates', () => {
    const repeated = input.breaker.failures[1]!;
    expect(
      decideProviderBreakerRetry({
        ...input,
        breaker: { ...input.breaker, failures: [...input.breaker.failures, repeated] },
      }),
    ).toEqual({ kind: 'retry', nextEligibleAtMs: 150, nextAttempt: 2 });
  });

  it('rejects conflicting duplicate attempts and evidence from another scope', () => {
    const conflicting = {
      ...input.breaker.failures[0]!,
      sequence: 4,
    };
    const wrongTenant = { ...input.breaker.failures[0]!, tenantId: 'tenant-b' };
    const wrongRevision = {
      ...input.breaker.failures[0]!,
      providerRevision: 'provider-revision-8',
    };
    for (const failure of [conflicting, wrongTenant, wrongRevision]) {
      expect(() =>
        decideProviderBreakerRetry({
          ...input,
          breaker: { ...input.breaker, failures: [...input.breaker.failures, failure] },
        }),
      ).toThrow();
    }
  });

  it('rejects malformed scope, threshold, ordering, and failure records', () => {
    const malformed = [
      { ...input.breaker, threshold: 0 },
      { ...input.breaker, tenantId: '' },
      { ...input.breaker, providerRevision: '' },
      { ...input.breaker, failures: [{ ...input.breaker.failures[0]!, sequence: 0 }] },
      {
        ...input.breaker,
        failures: [input.breaker.failures[1]!, input.breaker.failures[0]!],
      },
      { ...input.breaker, failures: [{ ...input.breaker.failures[0]!, attemptId: '' }] },
    ];
    for (const breaker of malformed) {
      expect(() => decideProviderBreakerRetry({ ...input, breaker })).toThrow();
    }
  });

  it('preserves cancellation and ambiguous side effect classifications when open', () => {
    const openBreaker = {
      ...input.breaker,
      failures: [
        ...input.breaker.failures,
        {
          attemptId: 'attempt-3',
          tenantId: 'tenant-a',
          providerRevision: 'provider-revision-7',
          sequence: 3,
        },
      ],
    };
    for (const kind of ['cancelled', 'unknown_side_effect'] as const) {
      expect(
        decideProviderBreakerRetry({
          ...input,
          breaker: openBreaker,
          retry: {
            ...input.retry,
            checkpoint: { ...input.retry.checkpoint, failure: { kind } },
          },
        }),
      ).toEqual({ kind });
    }
  });
});
