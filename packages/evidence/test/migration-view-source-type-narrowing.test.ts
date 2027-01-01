import { describe, expect, it } from 'vitest';
import { compareMigrationViewSourceTypeNarrowing } from '../src/migration-view-source-type-narrowing.js';

const source = (path: string, line: number) => ({ path, line });
const col = (sourceType: { signed: boolean; bits: number }) => ({
  schema: 'sales',
  table: 'orders',
  column: 'amount',
  type: 'integer' as const,
  ...sourceType,
});
const output = (
  cast = { signed: true, bits: 8 },
  origin: { schema?: string; table?: string; column?: string } = {},
) => ({
  name: 'amount',
  ordinal: 1,
  origin: {
    kind: 'direct' as const,
    source: { schema: 'sales', table: 'orders', column: 'amount', ...origin },
  },
  cast: { kind: 'explicit-integer' as const, ...cast },
});
const snap = (
  bits: number,
  signed: boolean,
  cast: { signed: boolean; bits: number } = { signed: true, bits: 8 },
  overrides: Record<string, unknown> = {},
) => ({
  complete: true,
  sourceColumns: [col({ signed, bits })],
  views: [
    {
      schema: 'api',
      view: 'orders',
      complete: true,
      source: source('migrations/001.sql', 2),
      columns: [output(cast)],
    },
  ],
  ...overrides,
});
const compare = (before: ReturnType<typeof snap>, after: ReturnType<typeof snap>) =>
  compareMigrationViewSourceTypeNarrowing({ before, after });

describe('migration view source type narrowing', () => {
  it('reports an upper-only crossing with exact arithmetic', () => {
    const result = compare(
      snap(8, false, { signed: false, bits: 8 }),
      snap(16, false, { signed: false, bits: 8 }),
    );
    expect(result.diagnostics[0]).toMatchObject({
      code: 'view-source-type-outgrows-cast',
      table: { schema: 'sales', table: 'orders' },
      column: 'amount',
      view: { schema: 'api', view: 'orders' },
      output: 'amount',
      ordinal: 1,
      newlyUncovered: [{ min: '256', max: '65535' }],
    });
    expect(result.provenance.maxEvidenceLevel).toBe('static_tool');
  });

  it('reports lower-only and two-sided newly uncovered intervals', () => {
    const lowerOnly = compare(
      snap(8, false, { signed: false, bits: 32 }),
      snap(16, true, { signed: false, bits: 32 }),
    );
    expect(lowerOnly.diagnostics[0]?.newlyUncovered).toEqual([{ min: '-32768', max: '-1' }]);
    const twoSided = compare(snap(8, true), snap(16, true));
    expect(twoSided.diagnostics[0]?.newlyUncovered).toEqual([
      { min: '-32768', max: '-129' },
      { min: '128', max: '32767' },
    ]);
  });

  it('does not report when the cast widens in tandem or values were already outside it', () => {
    expect(compare(snap(8, true), snap(16, true, { signed: true, bits: 16 })).diagnostics).toEqual(
      [],
    );
    expect(
      compare(
        snap(16, true, { signed: false, bits: 8 }),
        snap(32, true, { signed: false, bits: 8 }),
      ).diagnostics[0]?.newlyUncovered,
    ).toEqual([
      { min: '-2147483648', max: '-32769' },
      { min: '32768', max: '2147483647' },
    ]);
  });

  it('keeps schema-local source and view names distinct and sorts deterministically', () => {
    const make = (schema: string) => ({
      ...snap(8, true),
      sourceColumns: [
        {
          schema,
          table: 'orders',
          column: 'amount',
          type: 'integer' as const,
          signed: true,
          bits: 8,
        },
      ],
      views: [
        {
          schema,
          view: 'orders',
          complete: true,
          source: source('migrations/001.sql', 2),
          columns: [
            output({ signed: true, bits: 8 }, { schema, table: 'orders', column: 'amount' }),
          ],
        },
      ],
    });
    const result = compareMigrationViewSourceTypeNarrowing({
      before: {
        ...snap(8, true),
        sourceColumns: [...make('z').sourceColumns, ...make('a').sourceColumns],
        views: [...make('z').views, ...make('a').views],
      },
      after: {
        ...snap(16, true),
        sourceColumns: [
          ...make('z').sourceColumns.map((x) => ({ ...x, bits: 16 })),
          ...make('a').sourceColumns.map((x) => ({ ...x, bits: 16 })),
        ],
        views: [...make('z').views, ...make('a').views],
      },
    });
    expect(result.diagnostics.map((d) => d.view.schema)).toEqual(['a', 'z']);
  });

  it('ignores unknown expressions and requires direct origin, explicit cast, and source type evidence', () => {
    const unknownExpression = snap(
      8,
      true,
      { signed: true, bits: 8 },
      {
        views: [
          {
            schema: 'api',
            view: 'orders',
            complete: true,
            source: source('migrations/001.sql', 2),
            columns: [{ ...output(), origin: { kind: 'computed' }, cast: { kind: 'unknown' } }],
          },
        ],
      },
    );
    expect(compare(unknownExpression, snap(16, true)).diagnostics).toEqual([]);
    const implicit = snap(
      8,
      true,
      { signed: true, bits: 8 },
      {
        views: [
          {
            schema: 'api',
            view: 'orders',
            complete: true,
            source: source('migrations/001.sql', 2),
            columns: [{ ...output(), cast: { kind: 'implicit' } }],
          },
        ],
      },
    );
    expect(compare(implicit, snap(16, true)).diagnostics).toEqual([]);
    const missing = snap(16, true, { signed: true, bits: 8 }, { sourceColumns: [] });
    expect(compare(snap(8, true), missing).diagnostics).toEqual([]);
  });

  it('rejects incomplete and ambiguous inventories and bounds inputs', () => {
    expect(() => compare(snap(8, true), { ...snap(16, true), complete: false })).toThrow(
      'incomplete inventory',
    );
    expect(() =>
      compare(snap(8, true), {
        ...snap(16, true),
        sourceColumns: [col({ signed: true, bits: 16 }), col({ signed: true, bits: 16 })],
      }),
    ).toThrow('duplicate source column');
    expect(() =>
      compare(snap(8, true), {
        ...snap(16, true),
        views: [...snap(16, true).views, ...snap(16, true).views],
      }),
    ).toThrow('duplicate view');
    expect(() =>
      compare(snap(8, true), {
        ...snap(16, true),
        views: [{ ...snap(16, true).views[0]!, columns: [output(), output()] }],
      }),
    ).toThrow('ambiguous output identity');
    expect(() =>
      compare(snap(8, true), {
        ...snap(16, true),
        sourceColumns: new Array(10001).fill(col({ signed: true, bits: 16 })),
      }),
    ).toThrow('invalid inventory');
  });
});
