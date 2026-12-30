import { describe, expect, it } from 'vitest';
import {
  compareMigrationForeignKeys,
  type ForeignKeyDefinition,
} from '../src/migration-foreign-key-delta.js';

const ref = { path: 'migrations/004.sql', line: 12 };
const fk = (overrides: Partial<ForeignKeyDefinition> = {}): ForeignKeyDefinition => ({
  name: 'orders_customer_fk',
  source: { schema: 'sales', table: 'orders' },
  target: { schema: 'crm', table: 'customers' },
  sourceColumns: ['tenant_id', 'customer_id'],
  targetColumns: ['tenant_id', 'id'],
  ...overrides,
});
const base = () => ({
  before: { complete: true, foreignKeys: [fk()] },
  after: { complete: true, foreignKeys: [] as ForeignKeyDefinition[] },
  sources: [ref],
});

describe('migration foreign key delta', () => {
  it('rejects sparse source arrays', () => {
    expect(() => compareMigrationForeignKeys({ ...base(), sources: new Array(1) })).toThrow(
      'invalid source',
    );
    expect(() => compareMigrationForeignKeys({ ...base(), sources: new Array(2) })).toThrow(
      'invalid source',
    );
  });

  it('reports a confirmed removal with source migration locations and static attribution', () => {
    expect(compareMigrationForeignKeys(base())).toEqual({
      conclusive: true,
      provenance: { validatorVersion: '1.0.0', maxEvidenceLevel: 'static_tool' },
      diagnostics: [{ code: 'removed-foreign-key', foreignKey: fk(), sources: [ref] }],
    });
  });

  it('matches ordered composite pairs and accepts a consistent reordering', () => {
    const input = base();
    input.after.foreignKeys = [
      fk({ sourceColumns: ['customer_id', 'tenant_id'], targetColumns: ['id', 'tenant_id'] }),
    ];
    expect(compareMigrationForeignKeys(input).diagnostics).toEqual([]);
    input.after.foreignKeys = [
      fk({ sourceColumns: ['customer_id', 'tenant_id'], targetColumns: ['tenant_id', 'id'] }),
    ];
    expect(compareMigrationForeignKeys(input).diagnostics).toHaveLength(1);
  });

  it('distinguishes same table names in different schemas and changed targets', () => {
    const input = base();
    input.after.foreignKeys = [
      fk({ source: { schema: 'archive', table: 'orders' } }),
      fk({ target: { schema: 'legacy', table: 'customers' } }),
    ];
    expect(compareMigrationForeignKeys(input).diagnostics).toHaveLength(1);
  });

  it('ignores constraint renames and reports added relationships as no removal', () => {
    const input = base();
    input.after.foreignKeys = [fk({ name: 'renamed_constraint' })];
    expect(compareMigrationForeignKeys(input).diagnostics).toEqual([]);
    input.before.foreignKeys = [];
    expect(compareMigrationForeignKeys(input).diagnostics).toEqual([]);
  });

  it('returns inconclusive with no findings when either inventory is incomplete', () => {
    const input = base();
    input.before.complete = false;
    expect(compareMigrationForeignKeys(input)).toMatchObject({
      conclusive: false,
      diagnostics: [],
    });
    input.before.complete = true;
    input.after.complete = false;
    expect(compareMigrationForeignKeys(input)).toMatchObject({
      conclusive: false,
      diagnostics: [],
    });
  });

  it('rejects empty, mismatched, duplicate and excessive column inventories', () => {
    for (const malformed of [
      fk({ sourceColumns: [], targetColumns: [] }),
      fk({ sourceColumns: ['a'], targetColumns: ['a', 'b'] }),
      fk({ sourceColumns: ['a', 'a'], targetColumns: ['x', 'y'] }),
      fk({ sourceColumns: ['a', 'b'], targetColumns: ['x', 'x'] }),
      fk({ sourceColumns: Array(10001).fill('s'), targetColumns: Array(10001).fill('t') }),
    ]) {
      expect(() =>
        compareMigrationForeignKeys({
          ...base(),
          before: { complete: true, foreignKeys: [malformed] },
        }),
      ).toThrow();
    }
  });

  it('rejects sparse source and target column arrays', () => {
    const sparseSourceColumns = new Array<string>(2);
    sparseSourceColumns[0] = 'tenant_id';
    const sparseTargetColumns = new Array<string>(2);
    sparseTargetColumns[0] = 'tenant_id';
    for (const malformed of [
      fk({ sourceColumns: new Array(1), targetColumns: new Array(1) }),
      fk({ sourceColumns: sparseSourceColumns, targetColumns: ['tenant_id', 'id'] }),
      fk({ sourceColumns: ['tenant_id', 'customer_id'], targetColumns: sparseTargetColumns }),
    ]) {
      expect(() =>
        compareMigrationForeignKeys({
          ...base(),
          before: { complete: true, foreignKeys: [malformed] },
        }),
      ).toThrow('invalid foreign key');
    }
  });

  it('rejects duplicate relationships, invalid sources and excessive inventories', () => {
    const input = base();
    expect(() =>
      compareMigrationForeignKeys({
        ...input,
        before: { complete: true, foreignKeys: [fk(), fk({ name: 'another_name' })] },
      }),
    ).toThrow();
    expect(() => compareMigrationForeignKeys({ ...input, sources: [] })).toThrow();
    expect(() =>
      compareMigrationForeignKeys({ ...input, sources: [{ path: '../bad.sql', line: 1 }] }),
    ).toThrow();
    expect(() =>
      compareMigrationForeignKeys({
        ...input,
        before: { complete: true, foreignKeys: Array(10001).fill(fk()) },
      }),
    ).toThrow();
  });
});
