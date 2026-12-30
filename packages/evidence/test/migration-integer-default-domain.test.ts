import { describe, expect, it } from 'vitest';
import {
  compareMigrationIntegerDefaultDomains,
  type IntegerColumnWithDefault,
} from '../src/migration-integer-default-domain.js';

const col = (
  schema: string,
  table: string,
  column: string,
  signed: boolean,
  bits: number,
  value: IntegerColumnWithDefault['default'],
): IntegerColumnWithDefault => ({
  schema,
  table,
  column,
  type: 'integer',
  signed,
  bits,
  default: value,
});
const lit = (value: string) => ({ kind: 'literal' as const, value });
const source = { path: 'migrations/010.sql', line: 8 };
const compare = (
  before: IntegerColumnWithDefault[],
  after: IntegerColumnWithDefault[],
  renames: MigrationInput['renames'] = [],
) =>
  compareMigrationIntegerDefaultDomains({
    before: { complete: true, columns: before },
    after: { complete: true, columns: after },
    renames,
    sources: [source],
  });
type MigrationInput = Parameters<typeof compareMigrationIntegerDefaultDomains>[0];

describe('migration integer default domains', () => {
  it('reports an unchanged in-range prior literal made invalid by narrowing', () => {
    expect(
      compare(
        [col('app', 'items', 'count', true, 32, lit('32768'))],
        [col('app', 'items', 'count', true, 16, lit('32768'))],
      ).diagnostics,
    ).toEqual([
      {
        code: 'integer-default-out-of-domain',
        column: { schema: 'app', table: 'items', column: 'count' },
        value: '32768',
        after: { min: '-32768', max: '32767' },
        sources: [source],
      },
    ]);
  });

  it('does not report widening, changed defaults, or previously invalid defaults', () => {
    const result = compare(
      [
        col('app', 'items', 'wide', true, 16, lit('100')),
        col('app', 'items', 'changed', true, 32, lit('32768')),
        col('app', 'items', 'prior_invalid', true, 16, lit('32768')),
      ],
      [
        col('app', 'items', 'wide', true, 32, lit('100')),
        col('app', 'items', 'changed', true, 16, lit('0')),
        col('app', 'items', 'prior_invalid', true, 8, lit('32768')),
      ],
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toContainEqual({
      code: 'inconclusive',
      reason: 'prior-default-out-of-domain',
      column: { schema: 'app', table: 'items', column: 'prior_invalid' },
    });
  });

  it('compares negative values and exact boundaries beyond safe integers', () => {
    const result = compare(
      [
        col('app', 'items', 'negative', true, 32, lit('-129')),
        col('app', 'items', 'large', false, 64, lit('9223372036854775808')),
      ],
      [
        col('app', 'items', 'negative', true, 8, lit('-129')),
        col('app', 'items', 'large', true, 64, lit('9223372036854775808')),
      ],
    );
    expect(result.diagnostics.map((item) => [item.column.column, item.value])).toEqual([
      ['large', '9223372036854775808'],
      ['negative', '-129'],
    ]);
  });

  it('follows explicit same-table renames and does not pair cross-schema identities', () => {
    const result = compare(
      [col('app', 'items', 'old', true, 32, lit('32768'))],
      [col('app', 'items', 'new', true, 16, lit('32768'))],
      [
        {
          from: { schema: 'app', table: 'items', column: 'old' },
          to: { schema: 'app', table: 'items', column: 'new' },
        },
      ],
    );
    expect(result.diagnostics[0]).toMatchObject({
      column: { schema: 'app', table: 'items', column: 'old' },
      renamedTo: { schema: 'app', table: 'items', column: 'new' },
    });
    expect(
      compare(
        [col('one', 'items', 'count', true, 32, lit('32768'))],
        [col('two', 'items', 'count', true, 16, lit('32768'))],
      ).diagnostics,
    ).toEqual([]);
  });

  it('distinguishes missing metadata, expressions, unsupported domains, and incomplete inventories', () => {
    const base = (value: IntegerColumnWithDefault['default']) =>
      compare(
        [col('app', 'items', 'count', true, 32, lit('32768'))],
        [col('app', 'items', 'count', true, 16, value)],
      );
    expect(base({ kind: 'missing' }).inconclusive[0]?.reason).toBe('missing-default-metadata');
    expect(base({ kind: 'expression' }).inconclusive[0]?.reason).toBe('expression-default');
    expect(
      compare(
        [{ schema: 'app', table: 'items', column: 'count', type: 'unknown', default: lit('1') }],
        [
          {
            schema: 'app',
            table: 'items',
            column: 'count',
            type: 'integer',
            signed: true,
            bits: 8,
            default: lit('1'),
          },
        ],
      ).inconclusive[0]?.reason,
    ).toBe('unsupported-integer-domain');
    const incomplete = compare([col('app', 'items', 'count', true, 32, lit('32768'))], []);
    expect(
      compareMigrationIntegerDefaultDomains({
        before: { complete: true, columns: [col('app', 'items', 'count', true, 32, lit('32768'))] },
        after: { complete: false, columns: [] },
        renames: [],
        sources: [source],
      }).inconclusive[0]?.reason,
    ).toBe('incomplete-inventory');
    expect(incomplete.diagnostics).toEqual([]);
  });
});
