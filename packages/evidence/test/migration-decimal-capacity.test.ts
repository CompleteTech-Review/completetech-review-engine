import { describe, expect, it } from 'vitest';
import {
  compareMigrationDecimalCapacity,
  type FixedDecimalColumn,
} from '../src/migration-decimal-capacity.js';

const col = (
  schema: string,
  table: string,
  column: string,
  precision: number,
  scale: number,
): FixedDecimalColumn => ({
  schema,
  table,
  column,
  type: 'fixed-decimal',
  precision,
  scale,
});

const source = { path: 'migrations/004.sql', line: 12 };

const input = (
  before: readonly FixedDecimalColumn[],
  after: readonly FixedDecimalColumn[],
  sources = [source],
) => ({
  before: { complete: true, columns: before },
  after: { complete: true, columns: after },
  sources,
});

describe('migration decimal capacity', () => {
  it('produces no diagnostic for pure widening or exact equality', () => {
    const result = compareMigrationDecimalCapacity(
      input(
        [
          col('billing', 'invoices', 'amount', 10, 2),
          col('billing', 'invoices', 'tax', 6, 2),
          col('billing', 'invoices', 'whole', 8, 0),
        ],
        [
          col('billing', 'invoices', 'amount', 12, 4),
          col('billing', 'invoices', 'tax', 6, 2),
          col('billing', 'invoices', 'whole', 10, 0),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.provenance).toEqual({
      validatorVersion: '1.0.0',
      maxEvidenceLevel: 'static_tool',
    });
  });

  it('reports reduced integral capacity when scale increases at constant precision', () => {
    const result = compareMigrationDecimalCapacity(
      input(
        [col('billing', 'invoices', 'rate', 10, 2)],
        [col('billing', 'invoices', 'rate', 10, 4)],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'reduced-decimal-integral-capacity',
        column: { schema: 'billing', table: 'invoices', column: 'rate' },
        before: { precision: 10, scale: 2, integralDigits: 8 },
        after: { precision: 10, scale: 4, integralDigits: 6 },
        sources: [source],
      },
    ]);
  });

  it('reports reduced integral capacity and reduced scale even when total precision grows', () => {
    const result = compareMigrationDecimalCapacity(
      input(
        [
          col('billing', 'invoices', 'integral_loss', 10, 2),
          col('billing', 'invoices', 'scale_loss', 10, 4),
        ],
        [
          col('billing', 'invoices', 'integral_loss', 12, 5),
          col('billing', 'invoices', 'scale_loss', 12, 2),
        ],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'reduced-decimal-integral-capacity',
        column: { schema: 'billing', table: 'invoices', column: 'integral_loss' },
        before: { precision: 10, scale: 2, integralDigits: 8 },
        after: { precision: 12, scale: 5, integralDigits: 7 },
        sources: [source],
      },
      {
        code: 'reduced-decimal-scale',
        column: { schema: 'billing', table: 'invoices', column: 'scale_loss' },
        before: { precision: 10, scale: 4, integralDigits: 6 },
        after: { precision: 12, scale: 2, integralDigits: 10 },
        sources: [source],
      },
    ]);
  });

  it('reports simultaneous integral and scale losses on the same column', () => {
    const result = compareMigrationDecimalCapacity(
      input(
        [col('billing', 'invoices', 'total', 10, 4)],
        [col('billing', 'invoices', 'total', 7, 2)],
      ),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'reduced-decimal-integral-capacity',
        column: { schema: 'billing', table: 'invoices', column: 'total' },
        before: { precision: 10, scale: 4, integralDigits: 6 },
        after: { precision: 7, scale: 2, integralDigits: 5 },
        sources: [source],
      },
      {
        code: 'reduced-decimal-scale',
        column: { schema: 'billing', table: 'invoices', column: 'total' },
        before: { precision: 10, scale: 4, integralDigits: 6 },
        after: { precision: 7, scale: 2, integralDigits: 5 },
        sources: [source],
      },
    ]);
  });

  it('matches the same column independently across different schemas and ignores non-retained columns', () => {
    const result = compareMigrationDecimalCapacity(
      input(
        [
          col('alpha', 'ledger', 'amount', 10, 2),
          col('beta', 'ledger', 'amount', 10, 2),
          col('alpha', 'ledger', 'removed', 10, 2),
        ],
        [
          col('alpha', 'ledger', 'amount', 8, 2),
          col('beta', 'ledger', 'amount', 12, 2),
          col('alpha', 'ledger', 'added', 6, 2),
        ],
      ),
    );
    expect(result.diagnostics.map((item) => item.column)).toEqual([
      { schema: 'alpha', table: 'ledger', column: 'amount' },
    ]);
  });

  it('sorts diagnostics and source references deterministically without mutating inputs', () => {
    const sources = [
      { path: 'migrations/009.sql', line: 4 },
      { path: 'migrations/002.sql', line: 20 },
      { path: 'migrations/002.sql', line: 3 },
    ];
    const before = [col('z', 't', 'c', 10, 4), col('a', 't', 'c', 10, 4)];
    const after = [col('z', 't', 'c', 10, 2), col('a', 't', 'c', 10, 2)];
    const result = compareMigrationDecimalCapacity(input(before, after, sources));
    expect(result.diagnostics.map((item) => item.column.schema)).toEqual(['a', 'z']);
    expect(result.diagnostics[0]?.sources).toEqual([
      { path: 'migrations/002.sql', line: 3 },
      { path: 'migrations/002.sql', line: 20 },
      { path: 'migrations/009.sql', line: 4 },
    ]);
    expect(before[0]?.schema).toBe('z');
    expect(sources[0]?.path).toBe('migrations/009.sql');
  });

  it('rejects incomplete inventories, missing precision or scale, and invalid bounds', () => {
    const valid = col('billing', 'invoices', 'amount', 10, 2);

    expect(() =>
      compareMigrationDecimalCapacity({
        before: { complete: false, columns: [valid] },
        after: { complete: true, columns: [valid] },
        sources: [source],
      }),
    ).toThrow('incomplete inventory');

    expect(() =>
      compareMigrationDecimalCapacity(
        input(
          [
            {
              schema: 'billing',
              table: 'invoices',
              column: 'amount',
              type: 'fixed-decimal',
              precision: 10,
              scale: undefined as unknown as number,
            },
          ],
          [valid],
        ),
      ),
    ).toThrow('invalid decimal metadata');

    expect(() =>
      compareMigrationDecimalCapacity(
        input(
          [valid],
          [
            {
              schema: 'billing',
              table: 'invoices',
              column: 'amount',
              type: 'fixed-decimal',
              precision: null as unknown as number,
              scale: 2,
            },
          ],
        ),
      ),
    ).toThrow('invalid decimal metadata');

    expect(() =>
      compareMigrationDecimalCapacity(input([col('b', 't', 'c', 0, 0)], [valid])),
    ).toThrow('invalid decimal metadata');

    expect(() =>
      compareMigrationDecimalCapacity(input([col('b', 't', 'c', 6, -1)], [valid])),
    ).toThrow('invalid decimal metadata');

    expect(() =>
      compareMigrationDecimalCapacity(input([col('b', 't', 'c', 4, 5)], [valid])),
    ).toThrow('invalid decimal metadata');
  });

  it('rejects unbounded and unrelated column types', () => {
    const valid = col('billing', 'invoices', 'amount', 10, 2);

    for (const type of ['numeric', 'unbounded-decimal', 'decimal', 'double', 'varchar']) {
      expect(() =>
        compareMigrationDecimalCapacity(
          input(
            [
              {
                schema: 'billing',
                table: 'invoices',
                column: 'amount',
                type: type as 'fixed-decimal',
                precision: 10,
                scale: 2,
              },
            ],
            [valid],
          ),
        ),
      ).toThrow('invalid decimal type');
    }
  });

  it('rejects duplicate identities and malformed sources', () => {
    const valid = col('billing', 'invoices', 'amount', 10, 2);

    expect(() => compareMigrationDecimalCapacity(input([valid, valid], [valid]))).toThrow(
      'invalid inventory',
    );
    expect(() => compareMigrationDecimalCapacity(input([valid], [valid], []))).toThrow(
      'invalid sources',
    );
    expect(() =>
      compareMigrationDecimalCapacity(
        input([valid], [valid], [{ path: '../escape.sql', line: 1 }]),
      ),
    ).toThrow('invalid source');
    expect(() =>
      compareMigrationDecimalCapacity(input([valid], [valid], [source, source])),
    ).toThrow('invalid source');
  });
});
