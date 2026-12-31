import { describe, expect, it } from 'vitest';
import {
  compareMigrationDecimalIntegerFit,
  type IntegerToDecimalAfterColumn,
  type IntegerToDecimalBeforeColumn,
} from '../src/migration-decimal-integer-fit.js';

const integer = (
  schema: string,
  table: string,
  column: string,
  signed: boolean,
  bits: number,
): IntegerToDecimalBeforeColumn => ({ schema, table, column, type: 'integer', signed, bits });

const decimal = (
  schema: string,
  table: string,
  column: string,
  precision: number,
  scale: number,
): IntegerToDecimalAfterColumn => ({
  schema,
  table,
  column,
  type: 'fixed-decimal',
  precision,
  scale,
});

const unknown = (schema: string, table: string, column: string) => ({
  schema,
  table,
  column,
  type: 'unknown' as const,
});

const source = { path: 'migrations/012.sql', line: 15 };

const input = (
  before: readonly IntegerToDecimalBeforeColumn[],
  after: readonly IntegerToDecimalAfterColumn[],
  sources = [source],
) => ({
  before: { complete: true, columns: before },
  after: { complete: true, columns: after },
  sources,
});

describe('migration decimal integer fit', () => {
  it('handles signed and unsigned 64-bit boundaries with exact endpoints', () => {
    const result = compareMigrationDecimalIntegerFit(
      input(
        [
          integer('app', 'events', 'signed_fit', true, 64),
          integer('app', 'events', 'unsigned_loss', false, 64),
          integer('app', 'events', 'unsigned_fit', false, 64),
        ],
        [
          decimal('app', 'events', 'signed_fit', 19, 0),
          decimal('app', 'events', 'unsigned_loss', 19, 0),
          decimal('app', 'events', 'unsigned_fit', 20, 0),
        ],
      ),
    );
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'integer-to-decimal-range-loss',
        column: { schema: 'app', table: 'events', column: 'unsigned_loss' },
        before: { min: '0', max: '18446744073709551615' },
        after: {
          precision: 19,
          scale: 0,
          integralDigits: 19,
          min: '-9999999999999999999',
          max: '9999999999999999999',
        },
        sources: [source],
      },
    ]);
  });

  it('reports loss when scale consumes available precision even if total precision is large', () => {
    const result = compareMigrationDecimalIntegerFit(
      input(
        [
          integer('app', 'events', 'signed_scaled', true, 64),
          integer('app', 'events', 'unsigned_scaled', false, 64),
          integer('app', 'events', 'int32_scaled', true, 32),
        ],
        [
          decimal('app', 'events', 'signed_scaled', 20, 2),
          decimal('app', 'events', 'unsigned_scaled', 21, 2),
          decimal('app', 'events', 'int32_scaled', 11, 2),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'integer-to-decimal-range-loss',
        column: { schema: 'app', table: 'events', column: 'int32_scaled' },
        before: { min: '-2147483648', max: '2147483647' },
        after: {
          precision: 11,
          scale: 2,
          integralDigits: 9,
          min: '-999999999',
          max: '999999999',
        },
        sources: [source],
      },
      {
        code: 'integer-to-decimal-range-loss',
        column: { schema: 'app', table: 'events', column: 'signed_scaled' },
        before: { min: '-9223372036854775808', max: '9223372036854775807' },
        after: {
          precision: 20,
          scale: 2,
          integralDigits: 18,
          min: '-999999999999999999',
          max: '999999999999999999',
        },
        sources: [source],
      },
      {
        code: 'integer-to-decimal-range-loss',
        column: { schema: 'app', table: 'events', column: 'unsigned_scaled' },
        before: { min: '0', max: '18446744073709551615' },
        after: {
          precision: 21,
          scale: 2,
          integralDigits: 19,
          min: '-9999999999999999999',
          max: '9999999999999999999',
        },
        sources: [source],
      },
    ]);
  });

  it('reports loss when destination decimal has no whole digits (scale equals precision)', () => {
    const result = compareMigrationDecimalIntegerFit(
      input(
        [
          integer('app', 'metrics', 'signed_tiny', true, 8),
          integer('app', 'metrics', 'unsigned_tiny', false, 8),
        ],
        [
          decimal('app', 'metrics', 'signed_tiny', 4, 4),
          decimal('app', 'metrics', 'unsigned_tiny', 2, 2),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'integer-to-decimal-range-loss',
        column: { schema: 'app', table: 'metrics', column: 'signed_tiny' },
        before: { min: '-128', max: '127' },
        after: { precision: 4, scale: 4, integralDigits: 0, min: '0', max: '0' },
        sources: [source],
      },
      {
        code: 'integer-to-decimal-range-loss',
        column: { schema: 'app', table: 'metrics', column: 'unsigned_tiny' },
        before: { min: '0', max: '255' },
        after: { precision: 2, scale: 2, integralDigits: 0, min: '0', max: '0' },
        sources: [source],
      },
    ]);
  });

  it('produces no diagnostics for safe widening including large precision decimals', () => {
    const result = compareMigrationDecimalIntegerFit(
      input(
        [
          integer('app', 'items', 'tiny_s', true, 8),
          integer('app', 'items', 'small_u', false, 16),
          integer('app', 'items', 'int_s', true, 32),
          integer('app', 'items', 'int_u', false, 32),
          integer('app', 'items', 'big_s', true, 64),
          integer('app', 'items', 'big_u', false, 64),
        ],
        [
          decimal('app', 'items', 'tiny_s', 5, 2),
          decimal('app', 'items', 'small_u', 7, 2),
          decimal('app', 'items', 'int_s', 12, 2),
          decimal('app', 'items', 'int_u', 10, 0),
          decimal('app', 'items', 'big_s', 25, 4),
          decimal('app', 'items', 'big_u', 1000000, 100),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([]);
  });

  it('matches same-name columns independently across schemas and ignores non-retained columns', () => {
    const result = compareMigrationDecimalIntegerFit(
      input(
        [
          integer('alpha', 'orders', 'id', true, 32),
          integer('beta', 'orders', 'id', true, 32),
          integer('alpha', 'orders', 'dropped', true, 32),
        ],
        [
          decimal('alpha', 'orders', 'id', 9, 0),
          decimal('beta', 'orders', 'id', 10, 0),
          decimal('alpha', 'orders', 'added', 2, 0),
        ],
      ),
    );
    expect(result.diagnostics.map((item) => item.column)).toEqual([
      { schema: 'alpha', table: 'orders', column: 'id' },
    ]);
  });

  it('marks incomplete snapshots and unknown retained column types inconclusive', () => {
    const unknownTypes = compareMigrationDecimalIntegerFit(
      input(
        [
          unknown('app', 'items', 'before_unknown'),
          integer('app', 'items', 'after_unknown', true, 32),
        ],
        [decimal('app', 'items', 'before_unknown', 4, 0), unknown('app', 'items', 'after_unknown')],
      ),
    );
    expect(unknownTypes.diagnostics).toEqual([]);
    expect(unknownTypes.inconclusive).toEqual([
      {
        code: 'inconclusive',
        reason: 'uncertain-column-type',
        column: { schema: 'app', table: 'items', column: 'after_unknown' },
      },
      {
        code: 'inconclusive',
        reason: 'uncertain-column-type',
        column: { schema: 'app', table: 'items', column: 'before_unknown' },
      },
    ]);

    const incomplete = compareMigrationDecimalIntegerFit({
      before: { complete: false, columns: [integer('app', 'items', 'count', true, 32)] },
      after: { complete: true, columns: [decimal('app', 'items', 'count', 2, 0)] },
      sources: [source],
    });
    expect(incomplete.diagnostics).toEqual([]);
    expect(incomplete.inconclusive).toEqual([
      { code: 'inconclusive', reason: 'incomplete-inventory' },
    ]);
  });

  it('sorts diagnostics and sources deterministically without mutating inputs', () => {
    const sources = [
      { path: 'migrations/009.sql', line: 4 },
      { path: 'migrations/002.sql', line: 20 },
      { path: 'migrations/002.sql', line: 3 },
    ];
    const before = [integer('z', 't', 'c', true, 32), integer('a', 't', 'c', true, 32)];
    const after = [decimal('z', 't', 'c', 5, 0), decimal('a', 't', 'c', 5, 0)];
    const result = compareMigrationDecimalIntegerFit(input(before, after, sources));
    expect(result.diagnostics.map((item) => item.column.schema)).toEqual(['a', 'z']);
    expect(result.diagnostics[0]?.sources).toEqual([
      { path: 'migrations/002.sql', line: 3 },
      { path: 'migrations/002.sql', line: 20 },
      { path: 'migrations/009.sql', line: 4 },
    ]);
    expect(before[0]?.schema).toBe('z');
    expect(sources[0]?.path).toBe('migrations/009.sql');
  });

  it('rejects malformed metadata, duplicate identities and invalid sources', () => {
    const validBefore = integer('app', 'items', 'count', true, 32);
    const validAfter = decimal('app', 'items', 'count', 10, 0);

    expect(() =>
      compareMigrationDecimalIntegerFit(
        input([{ ...validBefore, bits: 128 } as IntegerToDecimalBeforeColumn], [validAfter]),
      ),
    ).toThrow('invalid integer metadata');

    expect(() =>
      compareMigrationDecimalIntegerFit(
        input([validBefore], [decimal('app', 'items', 'count', 4, 5)]),
      ),
    ).toThrow('invalid decimal metadata');

    expect(() =>
      compareMigrationDecimalIntegerFit(
        input([validBefore], [decimal('app', 'items', 'count', 4, -1)]),
      ),
    ).toThrow('invalid decimal metadata');

    expect(() =>
      compareMigrationDecimalIntegerFit(
        input([validBefore], [decimal('app', 'items', 'count', 0, 0)]),
      ),
    ).toThrow('invalid decimal metadata');

    expect(() =>
      compareMigrationDecimalIntegerFit(input([validBefore, validBefore], [validAfter])),
    ).toThrow('invalid inventory');

    expect(() => compareMigrationDecimalIntegerFit(input([validBefore], [validAfter], []))).toThrow(
      'invalid sources',
    );

    expect(() =>
      compareMigrationDecimalIntegerFit(
        input([validBefore], [validAfter], [{ path: '../escape.sql', line: 1 }]),
      ),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationDecimalIntegerFit(input([validBefore], [validAfter], [source, source])),
    ).toThrow('invalid source');
  });
});
