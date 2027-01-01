import { describe, expect, it } from 'vitest';
import { compareCacheInvalidationOrderGap } from '../src/cache-invalidation-order-gap.js';

const scope = { environment: 'test', resource: 'catalog', key: 'item:1', generation: 'g1' };
const point = (at: number, line: number, tie?: number) => ({
  at,
  ...(tie === undefined ? {} : { tie }),
  source: { file: 'operations.ts', line },
});
const read = {
  ...scope,
  kind: 'read',
  id: 'r1',
  version: 1,
  outcome: 'stored',
  start: point(10, 4),
  fill: point(40, 5),
};
const update = {
  ...scope,
  kind: 'update',
  id: 'u1',
  version: 2,
  commit: point(20, 8),
  invalidate: point(30, 9),
};
const discarded = { ...read, outcome: 'discarded-by-version-check' };
const compare = (head: unknown[], base: unknown[] = []) =>
  compareCacheInvalidationOrderGap({ base, head });
const codes = (head: unknown[], base: unknown[] = []) =>
  compare(head, base).observations.map(({ code }) => code);

describe('offline cache invalidation order comparison', () => {
  it('reports a newly late store with the four ordered head coordinates', () => {
    const early = { ...read, fill: point(25, 5) };
    expect(compare([update, read], [early, update]).observations).toEqual([
      {
        ...scope,
        readId: 'r1',
        updateId: 'u1',
        readVersion: 1,
        updateVersion: 2,
        outcome: 'stored',
        base: {
          readVersion: 1,
          updateVersion: 2,
          outcome: 'stored',
          sources: [
            { role: 'start', at: 10, file: 'operations.ts', line: 4 },
            { role: 'commit', at: 20, file: 'operations.ts', line: 8 },
            { role: 'invalidate', at: 30, file: 'operations.ts', line: 9 },
            { role: 'fill', at: 25, file: 'operations.ts', line: 5 },
          ],
        },
        code: 'introduced-stale-fill',
        evidenceLevel: 'model_inferred',
        sources: [
          { role: 'start', at: 10, file: 'operations.ts', line: 4 },
          { role: 'commit', at: 20, file: 'operations.ts', line: 8 },
          { role: 'invalidate', at: 30, file: 'operations.ts', line: 9 },
          { role: 'fill', at: 40, file: 'operations.ts', line: 5 },
        ],
      },
    ]);
    expect(codes([early, update], [read, update])).toEqual([]);
    expect(codes([], [read, update])).toEqual([]);
  });

  it('suppresses an existing witness even after coordinates and timestamps move', () => {
    const moved = { ...read, start: point(0, 104), fill: point(50, 105) };
    expect(codes([moved, update], [update, read])).toEqual([]);
  });

  it('distinguishes an explicit version discard from storing the same old result', () => {
    expect(codes([discarded, update], [read, update])).toEqual(['discarded-by-version-check']);
    expect(codes([read, update], [update, discarded])).toEqual(['introduced-stale-fill']);
    expect(codes([discarded, update], [update, discarded])).toEqual([]);
    expect(codes([{ ...read, outcome: 'unknown' }, update])).toEqual(['head-incomplete']);
  });

  it.each(['environment', 'resource', 'key', 'generation'])(
    'isolates %s within and across revisions',
    (field) => {
      const otherRead = { ...read, [field]: 'other' };
      const otherUpdate = { ...update, [field]: 'other' };
      expect(codes([read, otherUpdate])).toEqual([]);
      expect(codes([read, update], [otherRead, otherUpdate])).toEqual(['introduced-stale-fill']);
    },
  );

  it('keeps each read and its result together even when a later fresh read finishes first', () => {
    const fresh = { ...read, id: 'r2', start: point(31, 14), fill: point(32, 15), version: 2 };
    expect(codes([fresh, update])).toEqual([]);
    expect(codes([{ ...read, version: 2 }, update])).toEqual([]);
    expect(codes([{ ...read, version: 3 }, update])).toEqual([]);
    expect(codes([{ ...fresh, version: 1 }, update])).toEqual([]);
    expect(compare([fresh, update, read]).observations.map((o) => o.readId)).toEqual(['r1']);
  });

  it('matches every update with its own invalidation and subtracts only the prior pair', () => {
    const second = {
      ...update,
      id: 'u2',
      version: 3,
      commit: point(24, 18),
      invalidate: point(25, 19),
    };
    const late = {
      ...update,
      id: 'u3',
      version: 4,
      commit: point(26, 28),
      invalidate: point(45, 29),
    };
    const reversed = { ...update, id: 'u4', commit: point(37, 38), invalidate: point(35, 39) };
    const head = [late, second, read, reversed, update];
    expect(compare(head).observations.map((o) => o.updateId)).toEqual(['u1', 'u2']);
    expect(compare(head, [update, read]).observations).toMatchObject([
      { code: 'introduced-stale-fill', updateId: 'u2', updateVersion: 3 },
    ]);
    expect(codes([late, reversed, read])).toEqual([]);
  });

  it('requires strict evidence for each tie, independent of array order and line numbers', () => {
    for (const pair of [
      [{ ...read, start: point(20, 1) }, update],
      [read, { ...update, invalidate: point(20, 9) }],
      [{ ...read, fill: point(30, 10) }, update],
      [{ ...read, fill: point(30, 10, 2) }, update],
      [
        { ...read, fill: point(30, 10, 2) },
        { ...update, invalidate: point(30, 9, 2) },
      ],
    ]) {
      expect(codes(pair)).toEqual(['head-incomplete']);
      expect(compare(pair.toReversed())).toEqual(compare(pair));
    }
    const tiedRead = { ...read, start: point(1, 4, 0), fill: point(1, 5, 3) };
    const tiedUpdate = { ...update, commit: point(1, 8, 1), invalidate: point(1, 9, 2) };
    expect(compare([tiedRead, tiedUpdate]).observations[0]?.sources.map((s) => s.tie)).toEqual([
      0, 1, 2, 3,
    ]);
    expect(codes([tiedUpdate, tiedRead])).toEqual(['introduced-stale-fill']);
    expect(codes([tiedUpdate, { ...tiedRead, fill: point(1, 5, 1) }])).toEqual([]);
  });

  it('does not turn missing order or version evidence on either side into a regression', () => {
    for (const partial of [
      [{ ...read, start: null }, update],
      [read, { ...update, commit: null }],
      [read, { ...update, invalidate: null }],
      [{ ...read, fill: null }, update],
      [{ ...read, version: null }, update],
      [read, { ...update, version: null }],
      [read, { ...update, invalidate: point(40, 9) }],
      [{ ...read, outcome: 'unknown' }, update],
    ]) {
      expect(codes(partial)).toEqual(['head-incomplete']);
      expect(codes([read, update], partial)).toEqual(['base-incomplete']);
    }
    expect(codes([read])).toEqual([]);
    expect(codes([update])).toEqual([]);
  });

  it('preserves partial base evidence and isolates it from new pairs', () => {
    const partial = { ...read, fill: null, version: null, outcome: 'unknown' };
    const other = { ...read, id: 'r2' };
    const result = compare([read, other, update], [update, partial]);
    expect(result.observations).toMatchObject([
      {
        code: 'base-incomplete',
        readId: 'r1',
        outcome: 'stored',
        base: {
          readVersion: null,
          outcome: 'unknown',
          sources: [{ role: 'start' }, { role: 'commit' }, { role: 'invalidate' }],
        },
      },
      { code: 'introduced-stale-fill', readId: 'r2' },
    ]);
    expect(result.observations[1]).not.toHaveProperty('base');
    expect(result).toEqual(compare([update, other, read], [partial, update]));
  });

  it('orders independent scopes and IDs deterministically without modifying the input', () => {
    const a = { ...scope, key: 'item', generation: '1:g1' };
    const head = [read, { ...read, ...a }, update, { ...update, ...a }, { ...read, id: 'r0' }];
    const original = structuredClone(head);
    const result = compare(head);
    expect(head).toEqual(original);
    expect(result).toEqual(compare(head.toReversed()));
    expect(result.observations.map((o) => [o.key, o.readId])).toEqual([
      ['item', 'r1'],
      ['item:1', 'r0'],
      ['item:1', 'r1'],
    ]);
  });

  it('bounds dense results and counts every qualifying pair', () => {
    const head = [
      ...Array.from({ length: 998 }, (_, i) => ({ ...read, id: 'r' + i })),
      update,
      { ...update, id: 'u2' },
    ];
    const result = compare(head);
    expect(result.counts['introduced-stale-fill']).toBe(1996);
    expect(result.observations).toHaveLength(1000);
    expect(result).toEqual(compare(head.toReversed()));
  });

  it('accepts boundary values and optional lines', () => {
    const fill = { at: Number.MAX_SAFE_INTEGER, source: { file: 'f'.repeat(1024) } };
    expect(codes([{ ...read, id: 'r'.repeat(128), version: 0, fill }, update])).toEqual([
      'introduced-stale-fill',
    ]);
  });

  it('rejects ambiguous, malformed or excessive inputs on both sides with a constant error', () => {
    const invalid = /^invalid normalized cache invalidation order gap input$/;
    for (const rows of [
      null,
      {},
      Array(1),
      Array.from({ length: 1001 }, (_, i) => ({ ...read, id: 'r' + i })),
      [null],
      [read, read],
      [update, { ...update, version: 5 }],
      ...[
        { kind: 'other' },
        { key: 'bad key' },
        { generation: '' },
        { id: 'a'.repeat(129) },
        { version: -1 },
        { version: NaN },
        { outcome: 'maybe' },
        { extra: true },
        { start: { ...point(1, 1), extra: 'private' } },
        { fill: point(1.5, 1) },
        { fill: point(Number.MAX_SAFE_INTEGER + 1, 1) },
        { fill: point(1, 1, -1) },
        { fill: point(1, 0) },
        { fill: point(1, 1.5) },
        { fill: { at: 1, source: { file: '  ' } } },
        { fill: { at: 1, source: { file: 'f'.repeat(1025) } } },
        { fill: { at: 1, source: { file: 'x', extra: 'private' } } },
      ].map((fields) => [{ ...read, ...fields }]),
    ]) {
      expect(() => compareCacheInvalidationOrderGap({ base: [], head: rows })).toThrow(invalid);
      expect(() => compareCacheInvalidationOrderGap({ base: rows, head: [] })).toThrow(invalid);
    }
    expect(() => compareCacheInvalidationOrderGap({ head: [] })).toThrow(invalid);
    expect(() => compareCacheInvalidationOrderGap({ base: [], head: [], extra: true })).toThrow(
      invalid,
    );
  });
});
