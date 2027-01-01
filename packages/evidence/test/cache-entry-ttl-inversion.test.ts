import { describe, expect, it } from 'vitest';
import { reviewCacheEntryTtlInversion } from '../src/cache-entry-ttl-inversion.js';

const entry = (
  namespace: string,
  key: string,
  ms: unknown,
  file = `${key}.yaml`,
  flags: { invalidation?: boolean; renewal?: boolean } = {},
) => ({
  namespace,
  key,
  filledAtMs: 1_000,
  lifetime: ms === 'unknown' ? { state: 'unknown' } : { state: 'finite', ms },
  coordinatedInvalidation: flags.invalidation ?? false,
  renewal: flags.renewal ?? false,
  source: { file, line: 1 },
});
const dependency = (parent: string, derived: string, file = 'edges.yaml', namespace = 'cache') => ({
  parent: { namespace, key: parent },
  derived: { namespace, key: derived },
  confirmed: true,
  source: { file, line: 2 },
});
const run = (entries: unknown[], dependencies: unknown[]) =>
  reviewCacheEntryTtlInversion({ entries, dependencies });

describe('offline cache entry TTL inversion review', () => {
  it('reports exact positive gaps and ignores equal or shorter derived expiry', () => {
    const result = run(
      [
        entry('cache', 'parent', 500),
        entry('cache', 'long', 501),
        entry('cache', 'equal', 500),
        entry('cache', 'short', 499),
      ],
      [dependency('parent', 'long'), dependency('parent', 'equal'), dependency('parent', 'short')],
    );
    expect(result.inversions).toEqual([
      expect.objectContaining({
        namespace: 'cache',
        derivedKey: 'long',
        derivedExpiresAtMs: 1_501,
        gapMs: 1,
      }),
    ]);
    expect(result.unknownLifetimes).toEqual([]);
  });

  it('reports all tied earliest inputs and handles multiple derived keys sharing a source', () => {
    const result = run(
      [
        entry('cache', 'p1', 200),
        entry('cache', 'p2', 200),
        entry('cache', 'p3', 400),
        entry('cache', 'd1', 300),
        entry('cache', 'd2', 250),
      ],
      [
        dependency('p3', 'd1'),
        dependency('p2', 'd1'),
        dependency('p1', 'd1'),
        dependency('p1', 'd2'),
      ],
    );
    expect(
      result.inversions.map(({ derivedKey, gapMs, limitingInputs }) => ({
        derivedKey,
        gapMs,
        limiting: limitingInputs.map((item) => item.key),
      })),
    ).toEqual([
      { derivedKey: 'd1', gapMs: 100, limiting: ['p1', 'p2'] },
      { derivedKey: 'd2', gapMs: 50, limiting: ['p1'] },
    ]);
  });

  it('uses equal fill times and exact changed TTLs, and keeps namespace pairs distinct', () => {
    const result = run(
      [
        entry('a:b', 'c', 50),
        entry('a', 'b:c', 20),
        entry('a:b', 'out', 51),
        entry('a', 'out', 21),
      ],
      [
        dependency('c', 'out', 'edges-a.yaml', 'a:b'),
        dependency('b:c', 'out', 'edges-b.yaml', 'a'),
      ],
    );
    expect(result.inversions.map((item) => [item.namespace, item.derivedKey, item.gapMs])).toEqual([
      ['a', 'out', 1],
      ['a:b', 'out', 1],
    ]);
  });

  it('tracks unknown lifetimes and excludes coordinated invalidation, renewal, or mismatched fills', () => {
    const result = run(
      [
        entry('cache', 'unknown', 'unknown'),
        entry('cache', 'source', 10),
        entry('cache', 'invalidated', 20, 'invalidated.yaml', { invalidation: true }),
        entry('cache', 'renewed', 20, 'renewed.yaml', { renewal: true }),
        { ...entry('cache', 'later', 20), filledAtMs: 1_001 },
      ],
      [
        dependency('unknown', 'source'),
        dependency('source', 'invalidated'),
        dependency('source', 'renewed'),
        dependency('source', 'later'),
      ],
    );
    expect(result.inversions).toEqual([]);
    expect(result.unknownLifetimes.map(({ key, reason }) => [key, reason])).toEqual([
      ['invalidated', 'coordinated-invalidation'],
      ['later', 'different-fill-time'],
      ['renewed', 'renewal'],
      ['unknown', 'unknown-lifetime'],
    ]);
  });

  it('is deterministic under entry and edge permutations', () => {
    const entries = [entry('cache', 'p1', 10), entry('cache', 'p2', 10), entry('cache', 'd', 20)];
    const edges = [dependency('p2', 'd', 'z.yaml'), dependency('p1', 'd', 'a.yaml')];
    expect(run(entries, edges)).toEqual(run([...entries].reverse(), [...edges].reverse()));
  });

  it('rejects malformed, incomplete, ambiguous, and over-limit evidence with a constant error', () => {
    const message = 'invalid normalized cache entry ttl inversion input';
    expect(() => run([], [])).not.toThrow();
    expect(() =>
      reviewCacheEntryTtlInversion({ entries: [], dependencies: [], extra: true }),
    ).toThrow(message);
    expect(() => run([entry('cache', 'x', 0)], [])).toThrow(message);
    expect(() => run([entry('cache', 'x', 1)], [dependency('x', 'missing')])).toThrow(message);
    expect(() =>
      run([entry('cache', 'x', 1)], [{ ...dependency('x', 'x'), confirmed: false }]),
    ).toThrow(message);
    expect(() => run([entry('cache', 'x', 1), entry('cache', 'x', 2)], [])).toThrow(message);
    expect(() =>
      run(
        Array.from({ length: 1001 }, (_, i) => entry('cache', `k${i}`, 1)),
        [],
      ),
    ).toThrow(message);
    expect(() => run([{ ...entry('cache', 'x', 1), source: { file: ' ', line: 0 } }], [])).toThrow(
      message,
    );
  });
});
