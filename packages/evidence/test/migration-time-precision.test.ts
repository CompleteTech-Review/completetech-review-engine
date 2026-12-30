import { describe, expect, it } from 'vitest';
import {
  compareMigrationTimePrecision,
  type TemporalFamily,
  type TemporalPrecisionColumn,
  type TimeZoneSemantics,
} from '../src/migration-time-precision.js';

const col = (
  schema: string,
  table: string,
  column: string,
  precision: number | null,
  family: TemporalFamily = 'timestamp',
  timeZone: TimeZoneSemantics = 'with-time-zone',
): TemporalPrecisionColumn => ({ schema, table, column, family, timeZone, precision });

const source = { path: 'migrations/010_time_precision.sql', line: 12 };

const input = (
  before: TemporalPrecisionColumn[],
  after: TemporalPrecisionColumn[],
  sources = [source],
) => ({
  before: { complete: true, columns: before },
  after: { complete: true, columns: after },
  sources,
});

describe('migration time precision', () => {
  it('reports reduced precision as a static observation, including reduction to zero precision', () => {
    const result = compareMigrationTimePrecision(
      input(
        [
          col('app', 'events', 'created_at', 6),
          col('app', 'events', 'alarm_time', 3, 'time', 'without-time-zone'),
        ],
        [
          col('app', 'events', 'created_at', 3),
          col('app', 'events', 'alarm_time', 0, 'time', 'without-time-zone'),
        ],
      ),
    );

    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'reduced-time-precision',
        column: { schema: 'app', table: 'events', column: 'alarm_time' },
        family: 'time',
        timeZone: 'without-time-zone',
        before: { precision: 3 },
        after: { precision: 0 },
        observation: 'potential-precision-loss',
        sources: [source],
      },
      {
        code: 'reduced-time-precision',
        column: { schema: 'app', table: 'events', column: 'created_at' },
        family: 'timestamp',
        timeZone: 'with-time-zone',
        before: { precision: 6 },
        after: { precision: 3 },
        observation: 'potential-precision-loss',
        sources: [source],
      },
    ]);
  });

  it('produces no diagnostic for zero precision kept at zero, widening, or unchanged effective precision', () => {
    const result = compareMigrationTimePrecision(
      input(
        [
          col('app', 'events', 'epoch_sec', 0),
          col('app', 'events', 'widened_ts', 0),
          col('app', 'events', 'widened_time', 3, 'time', 'without-time-zone'),
          col('app', 'events', 'same_ts', 6),
        ],
        [
          col('app', 'events', 'epoch_sec', 0),
          col('app', 'events', 'widened_ts', 6),
          col('app', 'events', 'widened_time', 9, 'time', 'without-time-zone'),
          col('app', 'events', 'same_ts', 6),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([]);
  });

  it('distinguishes schema collisions with identical table and column names', () => {
    const result = compareMigrationTimePrecision(
      input(
        [col('alpha', 'events', 'occurred_at', 6), col('beta', 'events', 'occurred_at', 6)],
        [col('alpha', 'events', 'occurred_at', 3), col('beta', 'events', 'occurred_at', 6)],
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'reduced-time-precision',
        column: { schema: 'alpha', table: 'events', column: 'occurred_at' },
        family: 'timestamp',
        timeZone: 'with-time-zone',
        before: { precision: 6 },
        after: { precision: 3 },
        observation: 'potential-precision-loss',
        sources: [source],
      },
    ]);
  });

  it('ignores renamed, dropped and added columns that do not share an exact identity', () => {
    const result = compareMigrationTimePrecision(
      input(
        [col('app', 'events', 'created_at', 6), col('app', 'events', 'deleted_at', 6)],
        [col('app', 'events', 'recorded_at', 0), col('app', 'events', 'updated_at', 3)],
      ),
    );

    expect(result.diagnostics).toEqual([]);
  });

  it('keeps unspecified default precision unknown on before, after, or both sides', () => {
    const result = compareMigrationTimePrecision(
      input(
        [
          col('app', 'events', 'before_unknown', null),
          col('app', 'events', 'after_unknown', 6),
          col('app', 'events', 'both_unknown', null, 'time', 'without-time-zone'),
        ],
        [
          col('app', 'events', 'before_unknown', 3),
          col('app', 'events', 'after_unknown', null),
          col('app', 'events', 'both_unknown', null, 'time', 'without-time-zone'),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'time-precision-unknown',
        column: { schema: 'app', table: 'events', column: 'after_unknown' },
        family: 'timestamp',
        timeZone: 'with-time-zone',
        side: 'after',
        sources: [source],
      },
      {
        code: 'time-precision-unknown',
        column: { schema: 'app', table: 'events', column: 'before_unknown' },
        family: 'timestamp',
        timeZone: 'with-time-zone',
        side: 'before',
        sources: [source],
      },
      {
        code: 'time-precision-unknown',
        column: { schema: 'app', table: 'events', column: 'both_unknown' },
        family: 'time',
        timeZone: 'without-time-zone',
        side: 'both',
        sources: [source],
      },
    ]);
  });

  it('reports incompatible temporal families and time zone semantics even when precision is unknown', () => {
    const result = compareMigrationTimePrecision(
      input(
        [
          col('app', 'events', 'family_change', 6, 'timestamp', 'without-time-zone'),
          col('app', 'events', 'tz_change', 6, 'timestamp', 'with-time-zone'),
          col('app', 'events', 'tz_change_unknown', null, 'time', 'with-time-zone'),
        ],
        [
          col('app', 'events', 'family_change', 3, 'time', 'without-time-zone'),
          col('app', 'events', 'tz_change', 3, 'timestamp', 'without-time-zone'),
          col('app', 'events', 'tz_change_unknown', 0, 'time', 'without-time-zone'),
        ],
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'time-precision-incomparable',
        column: { schema: 'app', table: 'events', column: 'family_change' },
        before: { family: 'timestamp', timeZone: 'without-time-zone' },
        after: { family: 'time', timeZone: 'without-time-zone' },
        sources: [source],
      },
      {
        code: 'time-precision-incomparable',
        column: { schema: 'app', table: 'events', column: 'tz_change' },
        before: { family: 'timestamp', timeZone: 'with-time-zone' },
        after: { family: 'timestamp', timeZone: 'without-time-zone' },
        sources: [source],
      },
      {
        code: 'time-precision-incomparable',
        column: { schema: 'app', table: 'events', column: 'tz_change_unknown' },
        before: { family: 'time', timeZone: 'with-time-zone' },
        after: { family: 'time', timeZone: 'without-time-zone' },
        sources: [source],
      },
    ]);
  });

  it('sorts diagnostics and sources deterministically without mutating inputs', () => {
    const sources = [
      { path: 'migrations/002.sql', line: 20 },
      { path: 'migrations/001.sql', line: 10 },
      { path: 'migrations/002.sql', line: 5 },
    ];
    const before = [col('z', 't', 'c', 6), col('a', 't', 'c', 6)];
    const after = [col('z', 't', 'c', 3), col('a', 't', 'c', 2)];
    const result = compareMigrationTimePrecision(input(before, after, sources));

    expect(result.diagnostics.map((d) => d.column.schema)).toEqual(['a', 'z']);
    expect(result.diagnostics[0]?.sources).toEqual([
      { path: 'migrations/001.sql', line: 10 },
      { path: 'migrations/002.sql', line: 5 },
      { path: 'migrations/002.sql', line: 20 },
    ]);
    expect(sources[0]).toEqual({ path: 'migrations/002.sql', line: 20 });
    expect(before[0]?.schema).toBe('z');
    expect(after[0]?.schema).toBe('z');
  });

  it('rejects invalid precision ranges and non-integer precision values', () => {
    for (const invalid of [-1, 10, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        compareMigrationTimePrecision(
          input([col('app', 'events', 'ts', invalid)], [col('app', 'events', 'ts', 3)]),
        ),
      ).toThrow('invalid precision');
      expect(() =>
        compareMigrationTimePrecision(
          input([col('app', 'events', 'ts', 3)], [col('app', 'events', 'ts', invalid)]),
        ),
      ).toThrow('invalid precision');
    }
  });

  it('rejects incomplete inventories, duplicates, invalid metadata and invalid sources', () => {
    const base = input([col('app', 'events', 'ts', 6)], [col('app', 'events', 'ts', 3)]);
    expect(() =>
      compareMigrationTimePrecision({ ...base, before: { ...base.before, complete: false } }),
    ).toThrow('incomplete inventory');
    expect(() =>
      compareMigrationTimePrecision(
        input(
          [col('app', 'events', 'ts', 6), col('app', 'events', 'ts', 3)],
          [col('app', 'events', 'ts', 3)],
        ),
      ),
    ).toThrow('invalid inventory');
    expect(() =>
      compareMigrationTimePrecision(
        input(
          [col('app', 'events', 'ts', 6, 'date' as TemporalFamily)],
          [col('app', 'events', 'ts', 3)],
        ),
      ),
    ).toThrow('invalid temporal family');
    expect(() =>
      compareMigrationTimePrecision(
        input(
          [col('app', 'events', 'ts', 6, 'timestamp', 'local' as TimeZoneSemantics)],
          [col('app', 'events', 'ts', 3)],
        ),
      ),
    ).toThrow('invalid time zone semantics');
    expect(() =>
      compareMigrationTimePrecision(
        input([col('app', 'events', 'ts', 6)], [col('app', 'events', 'ts', 3)], [source, source]),
      ),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationTimePrecision(
        input(
          [col('app', 'events', 'ts', 6)],
          [col('app', 'events', 'ts', 3)],
          [{ path: '../escape.sql', line: 1 }],
        ),
      ),
    ).toThrow('invalid source');
  });
});
