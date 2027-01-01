import { describe, expect, it } from 'vitest';
import {
  compareMigrationColumnOrderContract,
  type MigrationColumnOrderContractInput,
  type TableColumn,
} from '../src/migration-column-order-contract.js';

const source = { path: 'migrations/020_projection.sql', line: 8 };
const col = (name: string, ordinal: number, hidden = false): TableColumn => ({
  name,
  ordinal,
  hidden,
});
const columns = (...items: TableColumn[]) => ({ complete: true, columns: items });
const base = (
  overrides: Partial<MigrationColumnOrderContractInput> = {},
): MigrationColumnOrderContractInput => ({
  before: {
    complete: true,
    tables: [{ schema: 'app', table: 'records', ...columns(col('id', 1), col('payload', 2)) }],
  },
  after: {
    complete: true,
    tables: [{ schema: 'app', table: 'records', ...columns(col('id', 1), col('payload', 2)) }],
  },
  consumers: {
    complete: true,
    items: [{ schema: 'app', table: 'records', kind: 'read', width: 2, sources: [source] }],
  },
  sources: [source],
  ...overrides,
});

describe('migration column order contract', () => {
  it('reports retained columns shifted by a leading insertion with prior and current names', () => {
    const result = compareMigrationColumnOrderContract(
      base({
        after: {
          complete: true,
          tables: [
            {
              schema: 'app',
              table: 'records',
              ...columns(col('tenant', 1), col('id', 2), col('payload', 3)),
            },
          ],
        },
      }),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'positional-column-moved',
        schema: 'app',
        table: 'records',
        kind: 'read',
        column: 'id',
        previousOrdinal: 1,
        currentOrdinal: 2,
        sources: [source],
      },
      {
        code: 'positional-column-moved',
        schema: 'app',
        table: 'records',
        kind: 'read',
        column: 'payload',
        previousOrdinal: 2,
        currentOrdinal: 3,
        sources: [source],
      },
    ]);
  });

  it('detects interior removal and ignores additions beyond the consumer width', () => {
    const interior = compareMigrationColumnOrderContract(
      base({
        before: {
          complete: true,
          tables: [
            {
              schema: 'app',
              table: 'records',
              ...columns(col('id', 1), col('middle', 2), col('payload', 3)),
            },
          ],
        },
        after: {
          complete: true,
          tables: [
            { schema: 'app', table: 'records', ...columns(col('id', 1), col('payload', 2)) },
          ],
        },
        consumers: {
          complete: true,
          items: [{ schema: 'app', table: 'records', kind: 'write', width: 3, sources: [source] }],
        },
      }),
    );
    expect(
      interior.diagnostics
        .filter((item) => item.code === 'positional-column-moved')
        .map((item) => [item.column, item.previousOrdinal, item.currentOrdinal]),
    ).toEqual([['payload', 3, 2]]);
    const trailing = compareMigrationColumnOrderContract(
      base({
        after: {
          complete: true,
          tables: [
            {
              schema: 'app',
              table: 'records',
              ...columns(col('id', 1), col('payload', 2), col('extra', 3)),
            },
          ],
        },
      }),
    );
    expect(trailing.diagnostics).toEqual([]);
  });

  it('ignores named-only consumers and hidden columns', () => {
    const result = compareMigrationColumnOrderContract(
      base({
        before: {
          complete: true,
          tables: [
            {
              schema: 'app',
              table: 'records',
              ...columns(col('id', 1), col('internal', 2, true), col('payload', 3)),
            },
          ],
        },
        after: {
          complete: true,
          tables: [
            {
              schema: 'app',
              table: 'records',
              ...columns(col('new', 1), col('id', 2), col('internal', 3, true), col('payload', 4)),
            },
          ],
        },
        consumers: {
          complete: true,
          items: [{ schema: 'app', table: 'records', kind: 'named', width: 2, sources: [source] }],
        },
      }),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('returns incomplete status rather than a clean result when facts are incomplete', () => {
    const result = compareMigrationColumnOrderContract(
      base({
        after: { complete: false, tables: [] },
      }),
    );
    expect(result.status).toBe('incomplete');
    expect(result.diagnostics).toEqual([
      { code: 'incomplete-input', side: 'after', sources: [source] },
    ]);
  });

  it('rejects duplicate ordinals and is deterministic across input order', () => {
    expect(() =>
      compareMigrationColumnOrderContract(
        base({
          before: {
            complete: true,
            tables: [
              { schema: 'app', table: 'records', ...columns(col('id', 1), col('payload', 1)) },
            ],
          },
        }),
      ),
    ).toThrow('duplicate ordinal');
    const input = base({
      after: {
        complete: true,
        tables: [
          {
            schema: 'app',
            table: 'records',
            ...columns(col('tenant', 1), col('id', 2), col('payload', 3)),
          },
        ],
      },
    });
    expect(compareMigrationColumnOrderContract(input)).toEqual(
      compareMigrationColumnOrderContract(structuredClone(input)),
    );
    expect(compareMigrationColumnOrderContract(input).provenance.maxEvidenceLevel).toBe(
      'static_tool',
    );
  });
});
