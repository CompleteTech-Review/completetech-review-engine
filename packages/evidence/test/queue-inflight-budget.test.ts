import { describe, expect, it } from 'vitest';
import { reviewQueueInflightBudget } from '../src/queue-inflight-budget.js';

const headSha = 'a'.repeat(40);
const queue = { scope: 'billing', name: 'jobs' };
const allocation = (group: string, overrides: Record<string, unknown> = {}) => ({
  queue,
  consumer: { group, name: 'worker' },
  replica: 'worker-1',
  revision: 'head',
  location: { file: `${group}.yaml`, line: 4 },
  prefetch: { kind: 'finite', value: 6, unit: 'messages', semantics: 'per-consumer' },
  concurrency: { kind: 'finite', value: 1 },
  replicas: { kind: 'finite', value: 1 },
  ...overrides,
});
const limit = (maximum = 10, overrides: Record<string, unknown> = {}) => ({
  queue,
  revision: 'head',
  location: { file: 'broker.yaml', line: 9 },
  maximum: { value: maximum, unit: 'messages' },
  ...overrides,
});
const review = (allocations: unknown[], limits = [limit()]) =>
  reviewQueueInflightBudget({ headSha, allocations, limits });

describe('reviewQueueInflightBudget', () => {
  it('reports individually compliant groups whose combined total exceeds the queue limit and names contributors', () => {
    const result = review([allocation('a'), allocation('b')]);
    expect(result.observations[0]!).toMatchObject({
      code: 'capacity-exceeded',
      total: { kind: 'finite', value: 12 },
      limit: { file: 'broker.yaml', line: 9 },
      groups: [{ group: 'a' }, { group: 'b' }],
    });
  });

  it('accepts exact capacity and reports replica multiplication', () => {
    expect(
      review([
        allocation('a', {
          prefetch: { kind: 'finite', value: 5, unit: 'messages', semantics: 'per-consumer' },
          replicas: { kind: 'finite', value: 2 },
        }),
      ]).observations[0]!,
    ).toMatchObject({ code: 'within-limit', total: { kind: 'finite', value: 10 } });
  });

  it('counts an identical allocation once and preserves uncertainty for conflicting duplicates', () => {
    const same = allocation('a');
    expect(review([same, same]).observations[0]!.total).toEqual({ kind: 'finite', value: 6 });
    expect(
      review([
        same,
        allocation('a', {
          prefetch: { kind: 'finite', value: 9, unit: 'messages', semantics: 'per-consumer' },
        }),
      ]).observations[0]!,
    ).toMatchObject({ code: 'capacity-exceeded-unverified', total: { kind: 'unknown' } });
  });

  it('preserves uncertainty when connection or channel identities are shared', () => {
    expect(
      review([allocation('a', { connectionId: 'conn' }), allocation('b', { connectionId: 'conn' })])
        .observations[0]!.total,
    ).toEqual({ kind: 'unknown' });
    expect(
      review([allocation('a', { channelId: 'channel' }), allocation('b', { channelId: 'channel' })])
        .observations[0]!.total,
    ).toEqual({ kind: 'unknown' });
  });

  it('retains unknown, unlimited, incomparable units, and overflow semantics', () => {
    expect(
      review([allocation('a', { prefetch: { kind: 'unknown' } })]).observations[0]!.total,
    ).toEqual({ kind: 'unknown' });
    expect(
      review([allocation('a', { prefetch: { kind: 'unlimited', semantics: 'per-consumer' } })])
        .observations[0]!,
    ).toMatchObject({ code: 'capacity-exceeded', total: { kind: 'unlimited' } });
    expect(
      review([
        allocation('a', {
          prefetch: { kind: 'finite', value: 1, unit: 'bytes', semantics: 'per-consumer' },
        }),
      ]).observations[0]!.total,
    ).toEqual({ kind: 'unknown' });
    expect(
      review(
        [
          allocation('a', {
            prefetch: {
              kind: 'finite',
              value: 1_000_000_000,
              unit: 'messages',
              semantics: 'per-consumer',
            },
            concurrency: { kind: 'finite', value: 1_000_000 },
            replicas: { kind: 'finite', value: 10 },
          }),
        ],
        [limit()],
      ).observations[0]!.total,
    ).toEqual({ kind: 'overflow', exact: '10000000000000000' });
  });

  it('groups only matching queue scope and revision and reports missing allocation evidence', () => {
    const otherQueue = allocation('other', { queue: { scope: 'analytics', name: 'jobs' } });
    const result = review([allocation('a'), otherQueue, allocation('old', { revision: 'old' })]);
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]!.groups.map((item) => item.group)).toEqual(['a']);
    expect(review([], [limit()]).observations[0]!.code).toBe('observation-missing');
  });

  it('rejects malformed limits and duplicate queue-wide limits', () => {
    expect(() => review([], [limit(), limit()])).toThrow(/duplicate queue-wide limit/);
    expect(() => review([allocation('a', { replicas: { kind: 'finite', value: -1 } })])).toThrow();
  });
});
