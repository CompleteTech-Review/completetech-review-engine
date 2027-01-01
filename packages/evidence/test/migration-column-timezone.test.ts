import { describe, expect, it } from 'vitest';
import {
  compareMigrationColumnTimeZone,
  type ColumnTimeZoneEntry,
} from '../src/migration-column-timezone.js';
import type { TemporalFamily, TimeZoneSemantics } from '../src/migration-time-precision.js';

const col = (
  schema: string,
  table: string,
  column: string,
  family: TemporalFamily | null = 'timestamp',
  timeZone: TimeZoneSemantics | null = 'with-time-zone',
  precision: number | null | undefined = 6,
): ColumnTimeZoneEntry => ({
  schema,
  table,
  column,
  family,
  timeZone,
  ...(precision === undefined ? {} : { precision }),
});

const source = { path: 'migrations/011_column_timezone.sql', line: 18 };

const input = (
  before: ColumnTimeZoneEntry[],
  after: ColumnTimeZoneEntry[],
  sources = [source],
) => ({
  before: { complete: true, columns: before },
  after: { complete: true, columns: after },
  sources,
});

describe('migration column time zone', () => {
  it('reports zone semantics transitions in either direction within the same temporal family', () => {
    const result = compareMigrationColumnTimeZone(
      input(
        [
          col('app', 'events', 'created_at', 'timestamp', 'with-time-zone', 6),
          col('app', 'events', 'alarm_time', 'time', 'without-time-zone', 3),
        ],
        [
          col('app', 'events', 'created_at', 'timestamp', 'without-time-zone', 6),
          col('app', 'events', 'alarm_time', 'time', 'with-time-zone', 3),
        ],
      ),
    );

    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'time-zone-semantics-changed',
        column: { schema: 'app', table: 'events', column: 'alarm_time' },
        family: 'time',
        direction: 'added-time-zone',
        before: { timeZone: 'without-time-zone', precision: 3 },
        after: { timeZone: 'with-time-zone', precision: 3 },
        precisionChanged: false,
        observation: 'potential-zone-semantics-change',
        sources: [source],
      },
      {
        code: 'time-zone-semantics-changed',
        column: { schema: 'app', table: 'events', column: 'created_at' },
        family: 'timestamp',
        direction: 'removed-time-zone',
        before: { timeZone: 'with-time-zone', precision: 6 },
        after: { timeZone: 'without-time-zone', precision: 6 },
        precisionChanged: false,
        observation: 'potential-zone-semantics-change',
        sources: [source],
      },
    ]);
  });

  it('reports combined precision and zone semantics changes without predicting converted values', () => {
    const result = compareMigrationColumnTimeZone(
      input(
        [
          col('app', 'events', 'occurred_at', 'timestamp', 'without-time-zone', 6),
          col('app', 'events', 'unknown_precision_at', 'timestamp', 'with-time-zone', null),
        ],
        [
          col('app', 'events', 'occurred_at', 'timestamp', 'with-time-zone', 3),
          col('app', 'events', 'unknown_precision_at', 'timestamp', 'without-time-zone', 3),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'time-zone-semantics-changed',
        column: { schema: 'app', table: 'events', column: 'occurred_at' },
        family: 'timestamp',
        direction: 'added-time-zone',
        before: { timeZone: 'without-time-zone', precision: 6 },
        after: { timeZone: 'with-time-zone', precision: 3 },
        precisionChanged: true,
        observation: 'potential-zone-semantics-change',
        sources: [source],
      },
      {
        code: 'time-zone-semantics-changed',
        column: { schema: 'app', table: 'events', column: 'unknown_precision_at' },
        family: 'timestamp',
        direction: 'removed-time-zone',
        before: { timeZone: 'with-time-zone', precision: null },
        after: { timeZone: 'without-time-zone', precision: 3 },
        precisionChanged: null,
        observation: 'potential-zone-semantics-change',
        sources: [source],
      },
    ]);
  });

  it('treats unchanged zone semantics and precision-only edits as clean (corrected example)', () => {
    const result = compareMigrationColumnTimeZone(
      input(
        [
          col('app', 'events', 'created_at', 'timestamp', 'with-time-zone', 6),
          col('app', 'events', 'precision_only_narrowed', 'timestamp', 'with-time-zone', 6),
          col('app', 'events', 'precision_only_widened', 'time', 'without-time-zone', 0),
          col('app', 'events', 'omitted_precision', 'timestamp', 'without-time-zone', undefined),
        ],
        [
          col('app', 'events', 'created_at', 'timestamp', 'with-time-zone', 6),
          col('app', 'events', 'precision_only_narrowed', 'timestamp', 'with-time-zone', 3),
          col('app', 'events', 'precision_only_widened', 'time', 'without-time-zone', 9),
          col('app', 'events', 'omitted_precision', 'timestamp', 'without-time-zone', null),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([]);
  });

  it('isolates multiple schemas with identically named tables and columns', () => {
    const result = compareMigrationColumnTimeZone(
      input(
        [
          col('alpha', 'events', 'occurred_at', 'timestamp', 'with-time-zone', 6),
          col('beta', 'events', 'occurred_at', 'timestamp', 'with-time-zone', 6),
        ],
        [
          col('alpha', 'events', 'occurred_at', 'timestamp', 'without-time-zone', 6),
          col('beta', 'events', 'occurred_at', 'timestamp', 'with-time-zone', 6),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'time-zone-semantics-changed',
        column: { schema: 'alpha', table: 'events', column: 'occurred_at' },
        family: 'timestamp',
        direction: 'removed-time-zone',
        before: { timeZone: 'with-time-zone', precision: 6 },
        after: { timeZone: 'without-time-zone', precision: 6 },
        precisionChanged: false,
        observation: 'potential-zone-semantics-change',
        sources: [source],
      },
    ]);
  });

  it('distinguishes missing columns from incompatible families and unknown source types', () => {
    const result = compareMigrationColumnTimeZone(
      input(
        [
          col('app', 'events', 'dropped_at', 'timestamp', 'with-time-zone', 6),
          col('app', 'events', 'family_change', 'timestamp', 'without-time-zone', 6),
          col('app', 'events', 'unknown_before', null, null, null),
          col('app', 'events', 'unknown_after', 'timestamp', 'with-time-zone', 6),
          col('app', 'events', 'unknown_both', 'time', null, 3),
        ],
        [
          col('app', 'events', 'added_at', 'timestamp', 'without-time-zone', 6),
          col('app', 'events', 'family_change', 'time', 'with-time-zone', 3),
          col('app', 'events', 'unknown_before', 'timestamp', 'without-time-zone', 3),
          col('app', 'events', 'unknown_after', 'timestamp', null, 6),
          col('app', 'events', 'unknown_both', null, 'with-time-zone', 3),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'time-zone-column-missing',
        column: { schema: 'app', table: 'events', column: 'added_at' },
        side: 'before',
        sources: [source],
      },
      {
        code: 'time-zone-column-missing',
        column: { schema: 'app', table: 'events', column: 'dropped_at' },
        side: 'after',
        sources: [source],
      },
      {
        code: 'time-zone-family-incompatible',
        column: { schema: 'app', table: 'events', column: 'family_change' },
        before: { family: 'timestamp', timeZone: 'without-time-zone' },
        after: { family: 'time', timeZone: 'with-time-zone' },
        sources: [source],
      },
      {
        code: 'time-zone-type-unknown',
        column: { schema: 'app', table: 'events', column: 'unknown_after' },
        side: 'after',
        before: { family: 'timestamp', timeZone: 'with-time-zone' },
        after: { family: 'timestamp', timeZone: null },
        sources: [source],
      },
      {
        code: 'time-zone-type-unknown',
        column: { schema: 'app', table: 'events', column: 'unknown_before' },
        side: 'before',
        before: { family: null, timeZone: null },
        after: { family: 'timestamp', timeZone: 'without-time-zone' },
        sources: [source],
      },
      {
        code: 'time-zone-type-unknown',
        column: { schema: 'app', table: 'events', column: 'unknown_both' },
        side: 'both',
        before: { family: 'time', timeZone: null },
        after: { family: null, timeZone: 'with-time-zone' },
        sources: [source],
      },
    ]);
  });

  it('produces identical results regardless of input column or source order without mutating inputs', () => {
    const sourcesA = [
      { path: 'migrations/002.sql', line: 20 },
      { path: 'migrations/001.sql', line: 10 },
      { path: 'migrations/002.sql', line: 5 },
    ];
    const sourcesB = [...sourcesA].reverse();

    const beforeA = [
      col('z', 't', 'c', 'timestamp', 'with-time-zone', 6),
      col('a', 't', 'c', 'time', 'without-time-zone', 3),
    ];
    const afterA = [
      col('z', 't', 'c', 'timestamp', 'without-time-zone', 6),
      col('a', 't', 'c', 'time', 'with-time-zone', 3),
    ];

    const first = compareMigrationColumnTimeZone(input(beforeA, afterA, sourcesA));
    const second = compareMigrationColumnTimeZone(
      input([...beforeA].reverse(), [...afterA].reverse(), sourcesB),
    );

    expect(first).toEqual(second);
    expect(first.diagnostics.map((d) => d.column.schema)).toEqual(['a', 'z']);
    expect(first.diagnostics[0]?.sources).toEqual([
      { path: 'migrations/001.sql', line: 10 },
      { path: 'migrations/002.sql', line: 5 },
      { path: 'migrations/002.sql', line: 20 },
    ]);
    expect(sourcesA[0]).toEqual({ path: 'migrations/002.sql', line: 20 });
    expect(beforeA[0]?.schema).toBe('z');
    expect(afterA[0]?.schema).toBe('z');
  });

  it('rejects incomplete inventories, duplicates, invalid metadata, invalid precision and invalid sources', () => {
    const base = input(
      [col('app', 'events', 'ts', 'timestamp', 'with-time-zone', 6)],
      [col('app', 'events', 'ts', 'timestamp', 'without-time-zone', 6)],
    );
    expect(() =>
      compareMigrationColumnTimeZone({ ...base, before: { ...base.before, complete: false } }),
    ).toThrow('incomplete inventory');
    expect(() =>
      compareMigrationColumnTimeZone(
        input(
          [
            col('app', 'events', 'ts', 'timestamp', 'with-time-zone', 6),
            col('app', 'events', 'ts', 'timestamp', 'without-time-zone', 6),
          ],
          [col('app', 'events', 'ts', 'timestamp', 'without-time-zone', 6)],
        ),
      ),
    ).toThrow('invalid inventory');
    expect(() =>
      compareMigrationColumnTimeZone(
        input(
          [col('app', 'events', 'ts', 'date' as TemporalFamily, 'with-time-zone', 6)],
          [col('app', 'events', 'ts', 'timestamp', 'without-time-zone', 6)],
        ),
      ),
    ).toThrow('invalid temporal family');
    expect(() =>
      compareMigrationColumnTimeZone(
        input(
          [col('app', 'events', 'ts', 'timestamp', 'local' as TimeZoneSemantics, 6)],
          [col('app', 'events', 'ts', 'timestamp', 'without-time-zone', 6)],
        ),
      ),
    ).toThrow('invalid time zone semantics');
    for (const invalid of [-1, 10, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        compareMigrationColumnTimeZone(
          input(
            [col('app', 'events', 'ts', 'timestamp', 'with-time-zone', invalid)],
            [col('app', 'events', 'ts', 'timestamp', 'without-time-zone', 6)],
          ),
        ),
      ).toThrow('invalid precision');
    }
    expect(() =>
      compareMigrationColumnTimeZone(
        input(
          [col('app', 'events', 'ts', 'timestamp', 'with-time-zone', 6)],
          [col('app', 'events', 'ts', 'timestamp', 'without-time-zone', 6)],
          [source, source],
        ),
      ),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationColumnTimeZone(
        input(
          [col('app', 'events', 'ts', 'timestamp', 'with-time-zone', 6)],
          [col('app', 'events', 'ts', 'timestamp', 'without-time-zone', 6)],
          [{ path: '../escape.sql', line: 1 }],
        ),
      ),
    ).toThrow('invalid source');
  });

  it('enforces the inventory size limit', () => {
    const oversized = Array.from({ length: 10001 }, (_, index) =>
      col('app', 'events', `c_${index}`, 'timestamp', 'with-time-zone', 6),
    );
    expect(() => compareMigrationColumnTimeZone(input(oversized, []))).toThrow('invalid inventory');
  });
});
