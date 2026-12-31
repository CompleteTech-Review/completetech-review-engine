import { describe, expect, it } from 'vitest';
import {
  compareMigrationForeignKeyIndexCoverage,
  type ForeignKeyReference,
  type LookupIndexDefinition,
  type MigrationForeignKeyIndexCoverageInput,
} from '../src/migration-foreign-key-index-coverage.js';

const source = { path: 'migrations/010_orders_indexes.sql', line: 14 };

const fk = (overrides: Partial<ForeignKeyReference> = {}): ForeignKeyReference => ({
  schema: 'sales',
  table: 'orders',
  constraint: 'orders_customer_fk',
  columns: ['customer_id'],
  ...overrides,
});

const idx = (overrides: Partial<LookupIndexDefinition> = {}): LookupIndexDefinition => ({
  schema: 'sales',
  table: 'orders',
  name: 'orders_customer_idx',
  keyColumns: ['customer_id'],
  ...overrides,
});

const base = (): MigrationForeignKeyIndexCoverageInput => ({
  before: {
    complete: true,
    foreignKeys: [fk()],
    indexes: [idx()],
  },
  after: {
    complete: true,
    foreignKeys: [fk()],
    indexes: [],
  },
  sources: [source],
});

describe('migration foreign key index coverage', () => {
  it('reports when a retained foreign key loses its last supporting index', () => {
    const result = compareMigrationForeignKeyIndexCoverage(base());

    expect(result).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [
        {
          code: 'foreign-key-index-coverage-lost',
          foreignKey: fk(),
          beforeSupportingIndexes: ['orders_customer_idx'],
          afterSupportingIndexes: [],
          sources: [source],
        },
      ],
    });
  });

  it('allows replacement of a supporting index under another name', () => {
    const input = base();
    const result = compareMigrationForeignKeyIndexCoverage({
      ...input,
      after: {
        ...input.after,
        indexes: [idx({ name: 'idx_orders_customer_lookup' })],
      },
    });

    expect(result).toEqual({
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [],
    });
  });

  it('ignores dropped foreign keys and newly added foreign keys', () => {
    const result = compareMigrationForeignKeyIndexCoverage({
      before: {
        complete: true,
        foreignKeys: [fk({ constraint: 'dropped_fk' })],
        indexes: [idx()],
      },
      after: {
        complete: true,
        foreignKeys: [fk({ constraint: 'added_fk', columns: ['account_id'] })],
        indexes: [],
      },
      sources: [source],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('matches composite foreign keys in any leading key order and allows trailing columns', () => {
    const compositeFk = fk({
      constraint: 'orders_tenant_customer_fk',
      columns: ['tenant_id', 'customer_id'],
    });
    const covered = compareMigrationForeignKeyIndexCoverage({
      before: {
        complete: true,
        foreignKeys: [compositeFk],
        indexes: [idx({ keyColumns: ['tenant_id', 'customer_id'] })],
      },
      after: {
        complete: true,
        foreignKeys: [compositeFk],
        indexes: [
          idx({
            name: 'orders_lookup_reordered',
            keyColumns: ['customer_id', 'tenant_id', 'created_at'],
          }),
        ],
      },
      sources: [source],
    });

    expect(covered.diagnostics).toEqual([]);
  });

  it('does not count an unrelated leading column or partial composite key', () => {
    const compositeFk = fk({
      constraint: 'orders_tenant_customer_fk',
      columns: ['tenant_id', 'customer_id'],
    });
    const unrelatedLeading = compareMigrationForeignKeyIndexCoverage({
      before: {
        complete: true,
        foreignKeys: [compositeFk],
        indexes: [idx({ keyColumns: ['tenant_id', 'customer_id'] })],
      },
      after: {
        complete: true,
        foreignKeys: [compositeFk],
        indexes: [idx({ keyColumns: ['status', 'tenant_id', 'customer_id'] })],
      },
      sources: [source],
    });

    expect(unrelatedLeading.diagnostics).toEqual([
      {
        code: 'foreign-key-index-coverage-lost',
        foreignKey: compositeFk,
        beforeSupportingIndexes: ['orders_customer_idx'],
        afterSupportingIndexes: [],
        sources: [source],
      },
    ]);

    const partialComposite = compareMigrationForeignKeyIndexCoverage({
      before: {
        complete: true,
        foreignKeys: [compositeFk],
        indexes: [idx({ keyColumns: ['tenant_id', 'customer_id'] })],
      },
      after: {
        complete: true,
        foreignKeys: [compositeFk],
        indexes: [idx({ keyColumns: ['tenant_id'] })],
      },
      sources: [source],
    });

    expect(partialComposite.diagnostics).toHaveLength(1);
    expect(partialComposite.diagnostics[0]?.code).toBe('foreign-key-index-coverage-lost');
  });

  it('excludes included columns from lookup coverage', () => {
    const result = compareMigrationForeignKeyIndexCoverage({
      before: {
        complete: true,
        foreignKeys: [fk()],
        indexes: [idx()],
      },
      after: {
        complete: true,
        foreignKeys: [fk()],
        indexes: [
          idx({
            name: 'orders_status_covering_idx',
            keyColumns: ['status'],
            includedColumns: ['customer_id'],
          }),
        ],
      },
      sources: [source],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'foreign-key-index-coverage-lost',
        foreignKey: fk(),
        beforeSupportingIndexes: ['orders_customer_idx'],
        afterSupportingIndexes: [],
        sources: [source],
      },
    ]);
  });

  it('keeps identical table, constraint and index names isolated by schema', () => {
    const salesFk = fk({ schema: 'sales' });
    const archiveFk = fk({ schema: 'archive' });
    const result = compareMigrationForeignKeyIndexCoverage({
      before: {
        complete: true,
        foreignKeys: [salesFk, archiveFk],
        indexes: [idx({ schema: 'sales' }), idx({ schema: 'archive' })],
      },
      after: {
        complete: true,
        foreignKeys: [salesFk, archiveFk],
        indexes: [idx({ schema: 'archive' })],
      },
      sources: [source],
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'foreign-key-index-coverage-lost',
        foreignKey: salesFk,
        beforeSupportingIndexes: ['orders_customer_idx'],
        afterSupportingIndexes: [],
        sources: [source],
      },
    ]);
  });

  it('reports partial, expression and unverified indexes as uncertain when coverage depends on them', () => {
    const partialResult = compareMigrationForeignKeyIndexCoverage({
      before: {
        complete: true,
        foreignKeys: [fk()],
        indexes: [idx()],
      },
      after: {
        complete: true,
        foreignKeys: [fk()],
        indexes: [idx({ name: 'orders_customer_active_idx', partial: true })],
      },
      sources: [source],
    });
    expect(partialResult.diagnostics).toEqual([
      {
        code: 'foreign-key-index-coverage-uncertain',
        foreignKey: fk(),
        side: 'after',
        reasons: ['partial-index'],
        indexes: ['orders_customer_active_idx'],
        sources: [source],
      },
    ]);

    const expressionResult = compareMigrationForeignKeyIndexCoverage({
      before: {
        complete: true,
        foreignKeys: [fk()],
        indexes: [idx()],
      },
      after: {
        complete: true,
        foreignKeys: [fk()],
        indexes: [
          idx({
            name: 'orders_customer_expr_idx',
            keyColumns: [],
            expressions: ['coalesce(customer_id, 0)'],
          }),
        ],
      },
      sources: [source],
    });
    expect(expressionResult.diagnostics).toEqual([
      {
        code: 'foreign-key-index-coverage-uncertain',
        foreignKey: fk(),
        side: 'after',
        reasons: ['expression-index'],
        indexes: ['orders_customer_expr_idx'],
        sources: [source],
      },
    ]);

    const unverifiedResult = compareMigrationForeignKeyIndexCoverage({
      before: {
        complete: true,
        foreignKeys: [fk()],
        indexes: [idx({ name: 'orders_unverified_idx', verified: false })],
      },
      after: {
        complete: true,
        foreignKeys: [fk()],
        indexes: [idx({ name: 'orders_unverified_idx', verified: false })],
      },
      sources: [source],
    });
    expect(unverifiedResult.diagnostics).toEqual([
      {
        code: 'foreign-key-index-coverage-uncertain',
        foreignKey: fk(),
        side: 'both',
        reasons: ['unverified-index'],
        indexes: ['orders_unverified_idx'],
        sources: [source],
      },
    ]);
  });

  it('does not emit uncertain when a definite ordinary index covers the foreign key or partial index is unrelated', () => {
    const stillCovered = compareMigrationForeignKeyIndexCoverage({
      before: {
        complete: true,
        foreignKeys: [fk()],
        indexes: [idx()],
      },
      after: {
        complete: true,
        foreignKeys: [fk()],
        indexes: [
          idx({ name: 'orders_customer_full_idx' }),
          idx({ name: 'orders_customer_partial_idx', partial: true }),
          idx({ name: 'orders_expr_idx', expressions: ['lower(note)'] }),
          idx({ name: 'orders_unverified_idx', verified: false }),
        ],
      },
      sources: [source],
    });
    expect(stillCovered.diagnostics).toEqual([]);

    const unrelatedPartial = compareMigrationForeignKeyIndexCoverage({
      before: {
        complete: true,
        foreignKeys: [fk()],
        indexes: [idx()],
      },
      after: {
        complete: true,
        foreignKeys: [fk()],
        indexes: [
          idx({ name: 'orders_status_partial_idx', keyColumns: ['status'], partial: true }),
        ],
      },
      sources: [source],
    });
    expect(unrelatedPartial.diagnostics).toEqual([
      {
        code: 'foreign-key-index-coverage-lost',
        foreignKey: fk(),
        beforeSupportingIndexes: ['orders_customer_idx'],
        afterSupportingIndexes: [],
        sources: [source],
      },
    ]);
  });

  it('suppresses findings and reports incomplete inventories', () => {
    const beforeIncomplete = compareMigrationForeignKeyIndexCoverage({
      before: { complete: false, foreignKeys: [fk()], indexes: [idx()] },
      after: { complete: true, foreignKeys: [fk()], indexes: [] },
      sources: [source],
    });
    expect(beforeIncomplete.diagnostics).toEqual([
      { code: 'foreign-key-index-inventory-incomplete', side: 'before', sources: [source] },
    ]);

    const afterIncomplete = compareMigrationForeignKeyIndexCoverage({
      before: { complete: true, foreignKeys: [fk()], indexes: [idx()] },
      after: { complete: false, foreignKeys: [fk()], indexes: [] },
      sources: [source],
    });
    expect(afterIncomplete.diagnostics).toEqual([
      { code: 'foreign-key-index-inventory-incomplete', side: 'after', sources: [source] },
    ]);

    const bothIncomplete = compareMigrationForeignKeyIndexCoverage({
      before: { complete: false, foreignKeys: [fk()], indexes: [idx()] },
      after: { complete: false, foreignKeys: [fk()], indexes: [] },
      sources: [source],
    });
    expect(bothIncomplete.diagnostics).toEqual([
      { code: 'foreign-key-index-inventory-incomplete', side: 'both', sources: [source] },
    ]);
  });

  it('produces deterministic sorted output without mutating inputs', () => {
    const fkA = fk({ constraint: 'a_fk', columns: ['a_id'] });
    const fkB = fk({ constraint: 'b_fk', columns: ['b_id'] });
    const srcA = { path: 'migrations/001.sql', line: 5 };
    const srcB = { path: 'migrations/002.sql', line: 2 };
    const input: MigrationForeignKeyIndexCoverageInput = {
      before: {
        complete: true,
        foreignKeys: [fkB, fkA],
        indexes: [
          idx({ name: 'z_idx', keyColumns: ['b_id'] }),
          idx({ name: 'a_idx', keyColumns: ['a_id'] }),
          idx({ name: 'm_idx', keyColumns: ['b_id'] }),
        ],
      },
      after: {
        complete: true,
        foreignKeys: [fkB, fkA],
        indexes: [],
      },
      sources: [srcB, srcA],
    };
    const snapshot = structuredClone(input);

    const first = compareMigrationForeignKeyIndexCoverage(input);
    const second = compareMigrationForeignKeyIndexCoverage(input);

    expect(input).toEqual(snapshot);
    expect(first).toEqual(second);
    expect(first.diagnostics).toEqual([
      {
        code: 'foreign-key-index-coverage-lost',
        foreignKey: fkA,
        beforeSupportingIndexes: ['a_idx'],
        afterSupportingIndexes: [],
        sources: [srcA, srcB],
      },
      {
        code: 'foreign-key-index-coverage-lost',
        foreignKey: fkB,
        beforeSupportingIndexes: ['m_idx', 'z_idx'],
        afterSupportingIndexes: [],
        sources: [srcA, srcB],
      },
    ]);
  });

  it('rejects duplicate identities, conflicting retained keys, sparse arrays and invalid sources', () => {
    expect(() =>
      compareMigrationForeignKeyIndexCoverage({
        ...base(),
        before: { complete: true, foreignKeys: [fk(), fk()], indexes: [idx()] },
      }),
    ).toThrow('duplicate foreign key');

    expect(() =>
      compareMigrationForeignKeyIndexCoverage({
        ...base(),
        before: { complete: true, foreignKeys: [fk()], indexes: [idx(), idx()] },
      }),
    ).toThrow('duplicate index');

    expect(() =>
      compareMigrationForeignKeyIndexCoverage({
        ...base(),
        after: {
          complete: true,
          foreignKeys: [fk({ columns: ['other_id'] })],
          indexes: [],
        },
      }),
    ).toThrow('conflicting foreign key');

    expect(() =>
      compareMigrationForeignKeyIndexCoverage({
        ...base(),
        sources: new Array(1),
      }),
    ).toThrow('invalid source');

    expect(() =>
      compareMigrationForeignKeyIndexCoverage({
        ...base(),
        sources: [{ path: '../secret.sql', line: 1 }],
      }),
    ).toThrow('invalid source');
  });
});
