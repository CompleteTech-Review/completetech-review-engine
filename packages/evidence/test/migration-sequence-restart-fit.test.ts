import { describe, expect, it } from 'vitest';
import {
  compareMigrationSequenceRestartFit,
  type MigrationSequenceRestartFitInput,
  type RestartColumnIdentity,
  type RestartSequenceIdentity,
} from '../src/migration-sequence-restart-fit.js';

const sequence: RestartSequenceIdentity = { schema: 'app', name: 'id_seq' };
const column: RestartColumnIdentity = { schema: 'app', table: 'records', column: 'id' };
const source = { path: 'migrations/020_restart.sql', line: 8 };

function input(
  overrides: Partial<MigrationSequenceRestartFitInput> = {},
): MigrationSequenceRestartFitInput {
  return {
    migrationId: 'migration-020',
    columns: [{ ...column, integer: true, unique: true, survives: true }],
    bindings: [{ column, sequence }],
    restarts: [{ sequence, value: '12', source }],
    occupancy: {
      migrationId: 'migration-020',
      complete: true,
      ranges: [{ column, minimum: '10', maximum: '20' }],
    },
    ...overrides,
  };
}

describe('migration sequence restart fit', () => {
  it('reports an occupied ascending restart value at the inclusive endpoints', () => {
    const result = compareMigrationSequenceRestartFit(
      input({
        restarts: [10, 20].map((n) => ({ sequence, value: String(n), source })),
      }),
    );
    expect(result.provenance.maxEvidenceLevel).toBe('static_tool');
    expect(result.inconclusive).toEqual([]);
    expect(result.diagnostics.map((d) => d.value)).toEqual(['10', '20']);
    expect(result.diagnostics[0]).toMatchObject({
      column,
      range: { minimum: '10', maximum: '20' },
      source,
    });
  });

  it('matches descending restarts and leaves gaps quiet', () => {
    const result = compareMigrationSequenceRestartFit(
      input({
        restarts: ['-10', '-15', '-20', '-21'].map((value) => ({ sequence, value, source })),
        occupancy: {
          migrationId: 'migration-020',
          complete: true,
          ranges: [{ column, minimum: '-20', maximum: '-10' }],
        },
      }),
    );
    expect(result.diagnostics.map((d) => d.value)).toEqual(['-10', '-15', '-20']);
    expect(result.inconclusive).toEqual([]);
  });

  it('uses exact signed decimal strings beyond safe JavaScript precision', () => {
    const result = compareMigrationSequenceRestartFit(
      input({
        restarts: [{ sequence, value: '900719925474099312345', source }],
        occupancy: {
          migrationId: 'migration-020',
          complete: true,
          ranges: [{ column, minimum: '900719925474099312345', maximum: '900719925474099312346' }],
        },
      }),
    );
    expect(result.diagnostics[0]?.value).toBe('900719925474099312345');
  });

  it('keeps same-named sequences in separate schemas distinct', () => {
    const other = { schema: 'billing', name: 'id_seq' };
    const result = compareMigrationSequenceRestartFit(
      input({
        bindings: [{ column, sequence: other }],
      }),
    );
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual([
      { code: 'inconclusive', reason: 'missing-binding', sequence },
    ]);
  });

  it('marks stale and incomplete occupancy evidence inconclusive', () => {
    const stale = compareMigrationSequenceRestartFit(
      input({
        occupancy: {
          migrationId: 'migration-old',
          complete: true,
          ranges: [{ column, minimum: '10', maximum: '20' }],
        },
      }),
    );
    expect(stale.diagnostics).toEqual([]);
    expect(stale.inconclusive[0]?.reason).toBe('stale-occupancy');
    const incomplete = compareMigrationSequenceRestartFit(
      input({
        occupancy: {
          migrationId: 'migration-020',
          complete: false,
          ranges: [{ column, minimum: '10', maximum: '20' }],
        },
      }),
    );
    expect(incomplete.inconclusive[0]?.reason).toBe('incomplete-occupancy');
    const unknown = compareMigrationSequenceRestartFit(
      input({
        occupancy: { migrationId: 'migration-020', complete: true, ranges: [] },
      }),
    );
    expect(unknown.diagnostics).toEqual([]);
    expect(unknown.inconclusive[0]?.reason).toBe('unknown-occupancy');
  });

  it('keeps multiple direct bindings inconclusive and unchanged nonmatching configurations quiet', () => {
    const second = { schema: 'app', table: 'archive', column: 'id' };
    const ambiguous = compareMigrationSequenceRestartFit(
      input({
        columns: [...input().columns, { ...second, integer: true, unique: true, survives: true }],
        bindings: [
          { column, sequence },
          { column: second, sequence },
        ],
      }),
    );
    expect(ambiguous.diagnostics).toEqual([]);
    expect(ambiguous.inconclusive[0]?.reason).toBe('multiple-bindings');
    const unchanged = compareMigrationSequenceRestartFit(
      input({
        restarts: [{ sequence, value: '21', source }],
      }),
    );
    expect(unchanged.diagnostics).toEqual([]);
    expect(unchanged.inconclusive).toEqual([]);
  });

  it('rejects malformed exact integers and inverted ranges', () => {
    expect(() =>
      compareMigrationSequenceRestartFit(
        input({
          restarts: [{ sequence, value: '+12', source }],
        }),
      ),
    ).toThrow('invalid integer');
    expect(() =>
      compareMigrationSequenceRestartFit(
        input({
          occupancy: {
            migrationId: 'migration-020',
            complete: true,
            ranges: [{ column, minimum: '20', maximum: '10' }],
          },
        }),
      ),
    ).toThrow('invalid occupancy range');
  });
});
