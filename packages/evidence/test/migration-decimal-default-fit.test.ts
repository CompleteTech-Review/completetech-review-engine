import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  analyzeMigrationDecimalDefaultFit,
  type DecimalDefaultObservation,
} from '../src/migration-decimal-default-fit.js';
import type { FixedDecimalColumn } from '../src/migration-decimal-capacity.js';

const id = (schema: string, table: string, column: string) => ({ schema, table, column });
const col = (column: string, precision: number, scale: number): FixedDecimalColumn => ({
  ...id('billing', 'entries', column),
  type: 'fixed-decimal',
  precision,
  scale,
});
const literal = (column: string, value: string): DecimalDefaultObservation => ({
  column: id('billing', 'entries', column),
  kind: 'signed-decimal-literal',
  value,
});
const ref = { path: 'migrations/008.sql', line: 17 };
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/migration-decimal-default-fit-v1/corpus.json',
    import.meta.url,
  ),
);

describe('migration decimal default fit', () => {
  it('checks exact digit capacity, including negative values, zero integral capacity and long literals', () => {
    const result = analyzeMigrationDecimalDefaultFit({
      before: {
        complete: true,
        columns: [col('negative', 10, 2), col('zero_integral', 4, 4), col('long', 10000, 0)],
      },
      after: {
        complete: true,
        columns: [col('negative', 6, 2), col('zero_integral', 4, 4), col('long', 2, 0)],
      },
      beforeDefaults: [
        literal('negative', '-123456.5000'),
        literal('zero_integral', '0.0000'),
        literal('long', `1${'0'.repeat(5000)}`),
      ],
      afterDefaults: [
        literal('negative', '-123456.5000'),
        literal('zero_integral', '0.0000'),
        literal('long', `1${'0'.repeat(5000)}`),
      ],
      sources: [ref],
    });
    expect(result.newlyIncompatible.map(({ column, reason }) => [column.column, reason])).toEqual([
      ['long', 'excess-integral-digits'],
      ['negative', 'excess-integral-digits'],
    ]);
    expect(result.newlyIncompatible[0]?.sources).toEqual([ref]);
    expect(JSON.stringify(result)).not.toContain('-123456.5000');
  });

  it('distinguishes newly incompatible from pre-existing and checks simultaneous precision and scale changes', () => {
    const result = analyzeMigrationDecimalDefaultFit({
      before: { complete: true, columns: [col('both', 8, 2), col('old', 4, 2)] },
      after: { complete: true, columns: [col('both', 5, 1), col('old', 3, 1)] },
      beforeDefaults: [literal('both', '123456.1200'), literal('old', '1234.123')],
      afterDefaults: [literal('both', '123456.1200'), literal('old', '1234.123')],
      sources: [ref],
    });
    expect(result.newlyIncompatible.map((d) => [d.column.column, d.reason])).toEqual([
      ['both', 'excess-integral-digits'],
      ['both', 'nonzero-fractional-digits-beyond-scale'],
    ]);
    expect(result.preExistingIncompatibility.map((d) => [d.column.column, d.reason])).toEqual([
      ['old', 'excess-integral-digits'],
      ['old', 'nonzero-fractional-digits-beyond-scale'],
    ]);
  });

  it('ignores expression defaults, changed literals and leading or trailing zeros that still fit', () => {
    const result = analyzeMigrationDecimalDefaultFit({
      before: {
        complete: true,
        columns: [col('zeros', 6, 3), col('changed', 5, 2), col('expr', 5, 2)],
      },
      after: {
        complete: true,
        columns: [col('zeros', 4, 2), col('changed', 3, 1), col('expr', 3, 1)],
      },
      beforeDefaults: [
        literal('zeros', '+00012.34000'),
        literal('changed', '123.45'),
        { column: id('billing', 'entries', 'expr'), kind: 'expression' },
      ],
      afterDefaults: [
        literal('zeros', '+00012.34000'),
        literal('changed', '123.46'),
        { column: id('billing', 'entries', 'expr'), kind: 'expression' },
      ],
      sources: [ref],
    });
    expect(result.newlyIncompatible).toEqual([]);
    expect(result.preExistingIncompatibility).toEqual([]);
  });

  it('rejects incomplete inventories and malformed literal classifications', () => {
    const base = {
      before: { complete: true, columns: [col('x', 4, 2)] },
      after: { complete: true, columns: [col('x', 3, 1)] },
      beforeDefaults: [literal('x', '1.20')],
      afterDefaults: [literal('x', '1.20')],
      sources: [ref],
    };
    expect(() =>
      analyzeMigrationDecimalDefaultFit({ ...base, before: { ...base.before, complete: false } }),
    ).toThrow('incomplete inventory');
    expect(() =>
      analyzeMigrationDecimalDefaultFit({ ...base, beforeDefaults: [literal('x', '1e3')] }),
    ).toThrow('invalid decimal literal');
  });

  it('scores the independent corpus labels by qualified column and reason, tracking uncertainty separately', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      cases: Array<{
        id: string;
        input: Parameters<typeof analyzeMigrationDecimalDefaultFit>[0];
        expected: Array<{ column: ReturnType<typeof id>; reason: string }>;
        uncertain?: boolean;
      }>;
    };
    let tp = 0,
      extras = 0,
      misses = 0,
      uncertain = 0;
    for (const item of corpus.cases) {
      if (item.uncertain) {
        uncertain++;
        continue;
      }
      const actual = analyzeMigrationDecimalDefaultFit(item.input).newlyIncompatible;
      const remaining = [...item.expected];
      for (const d of actual) {
        const i = remaining.findIndex(
          (e) => JSON.stringify(e.column) === JSON.stringify(d.column) && e.reason === d.reason,
        );
        if (i < 0) extras++;
        else {
          tp++;
          remaining.splice(i, 1);
        }
      }
      misses += remaining.length;
    }
    const precision = tp / (tp + extras),
      recall = tp / (tp + misses);
    console.info('decimal default fit local precision/recall', {
      tp,
      extras,
      misses,
      precision,
      recall,
      uncertain,
    });
    expect({ tp, extras, misses, uncertain, precision, recall }).toEqual({
      tp: 3,
      extras: 0,
      misses: 0,
      uncertain: 1,
      precision: 1,
      recall: 1,
    });
  });
});
