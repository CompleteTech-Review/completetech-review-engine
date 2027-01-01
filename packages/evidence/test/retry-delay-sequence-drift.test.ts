import { describe, expect, it } from 'vitest';
import {
  compareRetryDelaySequenceDrift,
  RETRY_DELAY_SEQUENCE_DRIFT_VERSION,
  type RetryDelaySequenceDriftInput,
} from '../src/retry-delay-sequence-drift.js';

const sourceBefore = { repository: 'repo', revision: 'old', path: 'src/client.ts', line: 10 };
const sourceAfter = { repository: 'repo', revision: 'new', path: 'src/client.ts', line: 12 };
const policy = {
  operationId: 'readProfile',
  totalAttempts: 3,
  retries: [
    { error: 'TIMEOUT', delayMs: 100 },
    { error: 'TIMEOUT', delayMs: 300 },
  ],
};
const input: RetryDelaySequenceDriftInput = {
  before: {
    repository: 'repo',
    revision: 'old',
    complete: true,
    policies: [{ ...policy, source: sourceBefore }],
  },
  after: {
    repository: 'repo',
    revision: 'new',
    complete: true,
    policies: [{ ...policy, source: sourceAfter }],
  },
  matchedOperationIds: ['readProfile'],
  minimums: [{ operationId: 'readProfile', error: 'TIMEOUT', minDelayMs: 100 }],
};
const run = (value: unknown) =>
  compareRetryDelaySequenceDrift(value as RetryDelaySequenceDriftInput);

describe('retry delay sequence drift', () => {
  it('reports an ordinal reduction balanced by a later increase when total and maximum stay unchanged', () => {
    const result = run({
      ...input,
      after: {
        ...input.after,
        policies: [
          {
            ...policy,
            source: sourceAfter,
            retries: [
              { error: 'TIMEOUT', delayMs: 50 },
              { error: 'TIMEOUT', delayMs: 350 },
            ],
          },
        ],
      },
    });
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'static_tool',
      version: RETRY_DELAY_SEQUENCE_DRIFT_VERSION,
      violations: [
        {
          operationId: 'readProfile',
          error: 'TIMEOUT',
          retryOrdinal: 1,
          beforeDelayMs: 100,
          afterDelayMs: 50,
          minDelayMs: 100,
        },
      ],
      existingViolations: [],
      unassessable: [],
    });
  });

  it('counts the initial call separately and compares only retries reachable in both policies', () => {
    const result = run({
      ...input,
      before: {
        ...input.before,
        policies: [
          {
            ...policy,
            totalAttempts: 4,
            source: sourceBefore,
            retries: [...policy.retries, { error: 'TIMEOUT', delayMs: 500 }],
          },
        ],
      },
      after: {
        ...input.after,
        policies: [
          {
            ...policy,
            totalAttempts: 2,
            source: sourceAfter,
            retries: [
              { error: 'TIMEOUT', delayMs: 50 },
              { error: 'TIMEOUT', delayMs: 0 },
            ],
          },
        ],
      },
    });
    expect(result.violations.map(({ retryOrdinal }) => retryOrdinal)).toEqual([1]);
  });

  it('treats an exact minimum as valid', () => {
    const result = run({
      ...input,
      after: {
        ...input.after,
        policies: [
          {
            ...policy,
            source: sourceAfter,
            retries: [
              { error: 'TIMEOUT', delayMs: 100 },
              { error: 'TIMEOUT', delayMs: 300 },
            ],
          },
        ],
      },
    });
    expect(result).toMatchObject({ status: 'complete', violations: [], existingViolations: [] });
  });

  it('scopes identical error labels to their operation', () => {
    const second = {
      ...policy,
      operationId: 'writeProfile',
      source: { ...sourceBefore, line: 20 },
    };
    const secondAfter = {
      ...second,
      source: { ...sourceAfter, line: 22 },
      retries: [
        { error: 'TIMEOUT', delayMs: 40 },
        { error: 'TIMEOUT', delayMs: 300 },
      ],
    };
    const result = run({
      ...input,
      before: { ...input.before, policies: [{ ...policy, source: sourceBefore }, second] },
      after: { ...input.after, policies: [{ ...policy, source: sourceAfter }, secondAfter] },
      matchedOperationIds: ['readProfile', 'writeProfile'],
      minimums: [
        ...input.minimums,
        { operationId: 'writeProfile', error: 'TIMEOUT', minDelayMs: 75 },
      ],
    });
    expect(result.violations.map(({ operationId }) => operationId)).toEqual(['writeProfile']);
  });

  it('keeps missing entries, minimums and unresolved jitter inconclusive', () => {
    const result = run({
      ...input,
      before: {
        ...input.before,
        policies: [
          { ...policy, source: sourceBefore, retries: [{ error: 'TIMEOUT', delayMs: 100 }] },
        ],
      },
      after: {
        ...input.after,
        policies: [
          {
            ...policy,
            source: sourceAfter,
            retries: [
              { error: 'TIMEOUT', delayMs: 50, jitterResolved: false },
              { error: 'TIMEOUT', delayMs: 300 },
            ],
          },
        ],
      },
      minimums: [],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.unassessable).toEqual([
      { operationId: 'readProfile', reason: 'missing-minimum', retryOrdinal: 1 },
      { operationId: 'readProfile', reason: 'missing-retry-entry', retryOrdinal: 2 },
    ]);
  });

  it('reports unresolved jitter when the retry entry and minimum are present', () => {
    const result = run({
      ...input,
      after: {
        ...input.after,
        policies: [
          {
            ...policy,
            source: sourceAfter,
            retries: [{ error: 'TIMEOUT', delayMs: 50, jitterResolved: false }, policy.retries[1]],
          },
        ],
      },
    });
    expect(result.unassessable).toContainEqual({
      operationId: 'readProfile',
      reason: 'unresolved-jitter',
      retryOrdinal: 1,
    });
  });
});
