import { describe, expect, it } from 'vitest';
import {
  compareRetryJitterSynchronization,
  type RetrySynchronizationOperation,
  type RetrySynchronizationSnapshot,
} from '../src/retry-jitter-synchronization.js';

const retry = (attempt: number, earliestOffsetMs: number, latestOffsetMs = earliestOffsetMs) => ({
  attempt,
  earliestOffsetMs,
  latestOffsetMs,
  source: { repository: 'payments', revision: 'base', path: 'src/policy.ts', line: attempt },
});

const operation = (
  operationId: string,
  retries: ReturnType<typeof retry>[],
  maxAttempts = 4,
): RetrySynchronizationOperation => ({
  groupId: 'checkout',
  startId: 'batch',
  operationId,
  maxAttempts,
  retries,
});

function snapshots(
  before: readonly RetrySynchronizationOperation[],
  after: readonly RetrySynchronizationOperation[],
): { before: RetrySynchronizationSnapshot; after: RetrySynchronizationSnapshot } {
  return {
    before: { repository: 'payments', revision: 'base', complete: true, operations: before },
    after: {
      repository: 'payments',
      revision: 'head',
      complete: true,
      operations: after.map((op) => ({
        ...op,
        retries: op.retries.map((item) => ({
          ...item,
          source: { ...item.source, revision: 'head', line: item.attempt + 10 },
        })),
      })),
    },
  };
}

const compare = (...args: Parameters<typeof snapshots>) =>
  compareRetryJitterSynchronization(snapshots(...args));

describe('retry jitter synchronization', () => {
  it('links the exact retry sources even at different attempt numbers', () => {
    const result = compare(
      [operation('b', [retry(2, 1), retry(3, 6, 10)]), operation('a', [retry(2, 5, 9)])],
      [operation('a', [retry(2, 8)]), operation('b', [retry(3, 8), retry(2, 1)])],
    );
    expect(result).toMatchObject({
      version: '1.0.0',
      evidenceLevel: 'static_tool',
      status: 'complete',
      possibleOverlapCount: 0,
      newlyForced: [
        {
          groupId: 'checkout',
          startId: 'batch',
          offsetMs: 8,
          previousTiming: 'possible-overlap',
          left: {
            operationId: 'a',
            attempt: 2,
            before: { earliestOffsetMs: 5, latestOffsetMs: 9, source: retry(2, 5).source },
            after: { source: { ...retry(2, 5).source, revision: 'head', line: 12 } },
          },
          right: {
            operationId: 'b',
            attempt: 3,
            before: { earliestOffsetMs: 6, latestOffsetMs: 10, source: retry(3, 6).source },
            after: { source: { ...retry(3, 6).source, revision: 'head', line: 13 } },
          },
        },
      ],
    });
  });

  it('separates possible overlaps, including touching endpoints, from forced timing', () => {
    const before = [operation('a', [retry(2, 1)]), operation('b', [retry(2, 2)])];
    for (const [a, b] of [
      [retry(2, 2, 5), retry(2, 2, 5)],
      [retry(2, 2, 5), retry(2, 5, 7)],
      [retry(2, 3), retry(2, 2, 5)],
    ] as const) {
      expect(compare(before, [operation('a', [a]), operation('b', [b])])).toMatchObject({
        possibleOverlapCount: 1,
        newlyForced: [],
      });
    }
    expect(compare(before, before)).toMatchObject({ possibleOverlapCount: 0, newlyForced: [] });
  });

  it('reports zero delay once per new pair and suppresses an existing collision that moved', () => {
    const before = ['c', 'b', 'a'].map((id) => operation(id, [retry(2, id === 'a' ? 1 : 2)]));
    const after = before.map((op) => operation(op.operationId, [retry(2, 0)]));
    const result = compare(before, after);
    expect(result.newlyForced).toMatchObject([
      {
        offsetMs: 0,
        previousTiming: 'disjoint',
        left: { operationId: 'a' },
        right: { operationId: 'b' },
      },
      {
        offsetMs: 0,
        previousTiming: 'disjoint',
        left: { operationId: 'a' },
        right: { operationId: 'c' },
      },
    ]);
    expect(compare(before.toReversed(), after.toReversed())).toEqual(result);
    expect(compare(after, after).newlyForced).toEqual([]);
  });

  it('preserves every distinct attempt pair at a repeated offset regardless of retry order', () => {
    const before = [
      operation('a', [retry(2, 0), retry(3, 0, 1)]),
      operation('b', [retry(2, 0), retry(3, 2)]),
    ];
    const after = ['a', 'b'].map((id) => operation(id, [retry(2, 0), retry(3, 0)]));
    const result = compare(before, after);
    expect(result.newlyForced).toMatchObject([
      { left: { attempt: 3 }, right: { attempt: 2 }, previousTiming: 'possible-overlap' },
      { left: { attempt: 2 }, right: { attempt: 3 }, previousTiming: 'disjoint' },
      { left: { attempt: 3 }, right: { attempt: 3 }, previousTiming: 'disjoint' },
    ]);
    const reversed = after.map((op) => ({ ...op, retries: op.retries.toReversed() }));
    expect(compare(before, reversed)).toEqual(result);
  });

  it('isolates groups and starts, and never pairs two retries of a single caller', () => {
    const sample = (offset: number) => [
      { ...operation('a', [retry(2, 1), retry(3, offset)]), groupId: 'x:y', startId: 'z' },
      { ...operation('b', [retry(2, offset)]), groupId: 'x', startId: 'y:z' },
      { ...operation('c', [retry(2, 1)]), groupId: 'x:y', startId: 'other' },
      { ...operation('d', [retry(2, 1)]), groupId: 'other', startId: 'z' },
    ];
    expect(compare(sample(2), sample(1)).newlyForced).toEqual([]);
  });

  it('compares retained attempts across ceiling changes without filling cancelled or new retries', () => {
    const result = compare(
      [operation('a', [retry(2, 1), retry(3, 4)], 3), operation('b', [retry(2, 2)], 2)],
      [operation('a', [retry(2, 4)], 2), operation('b', [retry(2, 4), retry(3, 4)], 3)],
    );
    expect(result.newlyForced).toMatchObject([{ left: { attempt: 2 }, right: { attempt: 2 } }]);
    const before = [operation('a', [retry(2, 0)]), operation('b', [retry(2, 1), retry(3, 2)])];
    const cancelled = operation(
      'b',
      [retry(2, 0), retry(3, 0)].filter((r) => r.attempt !== 2),
    );
    expect(compare(before, [before[0]!, cancelled]).newlyForced).toMatchObject([
      { right: { attempt: 3 } },
    ]);
    expect(compare(before, [before[0]!, operation('b', [])]).newlyForced).toEqual([]);
  });

  it('requires the same group and start in both complete snapshots', () => {
    const a = operation('a', [retry(2, 1)]);
    const b = operation('b', [retry(2, 2)]);
    const head = [a, operation('b', [retry(2, 1)])];
    for (const other of [
      { ...b, startId: 'later' },
      { ...b, groupId: 'other' },
    ]) {
      expect(compare([a, other], head).newlyForced).toEqual([]);
    }
    const input = snapshots([a, b], head);
    expect(
      compareRetryJitterSynchronization({
        ...input,
        before: { ...input.before, complete: false },
      }),
    ).toMatchObject({ status: 'inconclusive', newlyForced: [] });
  });

  it('bounds the witness list while counting every new pair', () => {
    const before = Array.from({ length: 46 }, (_, i) => operation(String(i), [retry(2, i)]));
    const after = before.map((op) => operation(op.operationId, [retry(2, 0)]));
    const result = compare(before, after);
    expect(result.newlyForced).toHaveLength(1000);
    expect(result).toMatchObject({ newlyForcedCount: 1035, truncated: true });
    expect(compare(before.toReversed(), after.toReversed())).toEqual(result);
  });

  it('validates snapshot identity and projects only the retry evidence', () => {
    const empty = snapshots([], []);
    for (const after of [empty.before, { ...empty.after, repository: 'elsewhere' }]) {
      expect(() => compareRetryJitterSynchronization({ ...empty, after })).toThrow(
        'invalid normalized input',
      );
    }
    const a = operation('a', [retry(2, 0)]);
    const raw = retry(2, 0);
    const extra = { ...raw, extra: 'untrusted', source: { ...raw.source, extra: 'untrusted' } };
    const input = snapshots([a, operation('b', [retry(2, 1)])], [a, operation('b', [extra])]);
    const copy = structuredClone(input);
    const result = compareRetryJitterSynchronization(input);
    expect(input).toEqual(copy);
    expect(result.newlyForced).toHaveLength(1);
    expect(JSON.stringify(result)).not.toContain('untrusted');
  });

  it('rejects invalid bounds, attempts and identities without echoing input', () => {
    const valid = retry(2, 1);
    const op = operation('a', [valid]);
    for (const bad of [
      retry(2, 2, 1),
      retry(2, -1),
      retry(2, 1.5),
      retry(2, 0, Number.MAX_SAFE_INTEGER + 1),
      retry(2, NaN),
      retry(2, 0, Infinity),
      { ...valid, latestOffsetMs: undefined },
      { ...valid, earliestOffsetMs: 'untrusted' },
      retry(1, 0),
      retry(5, 0),
      retry(2.5, 0),
      { ...valid, source: undefined },
      { ...valid, source: { ...valid.source, path: '../private' } },
      { ...valid, source: { ...valid.source, revision: 'other' } },
      { ...valid, source: { ...valid.source, repository: 'elsewhere' } },
      { ...valid, source: { ...valid.source, line: 0 } },
      null,
    ]) {
      const input = snapshots([], []);
      const before = { ...input.before, operations: [{ ...op, retries: [bad] }] };
      expect(() =>
        compareRetryJitterSynchronization({
          ...input,
          before: before as RetrySynchronizationSnapshot,
        }),
      ).toThrow(/^invalid normalized input$/);
    }
    for (const operations of [
      [op, op],
      [operation('a', [valid, valid])],
      [{ ...op, maxAttempts: 0 }],
      [{ ...op, startId: '' }],
      [{ ...op, groupId: 'x'.repeat(129) }],
      [{ ...op, operationId: 'a b' }],
      Array.from({ length: 1001 }, (_, i) => operation(String(i), [])),
      [0, 1].map((i) =>
        operation(
          String(i),
          Array.from({ length: 501 }, (_, j) => retry(j + 2, j)),
          502,
        ),
      ),
    ]) {
      expect(() => compare(operations, [])).toThrow(/^invalid normalized input$/);
    }
  });
});
