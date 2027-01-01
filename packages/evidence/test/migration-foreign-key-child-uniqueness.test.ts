import { describe, expect, it } from 'vitest';
import {
  compareMigrationForeignKeyChildUniqueness,
  type ChildForeignKey,
  type ChildUniqueKey,
  type ChildUniquenessSnapshot,
} from '../src/migration-foreign-key-child-uniqueness.js';

const fk = (
  schema: string,
  table: string,
  constraint: string,
  columns: string[],
): ChildForeignKey => ({ schema, table, constraint, columns });
const key = (
  schema: string,
  table: string,
  columns: string[],
  extra: Partial<ChildUniqueKey> = {},
): ChildUniqueKey => ({
  schema,
  table,
  kind: 'unique',
  columns,
  nullableColumns: [],
  metadataComplete: true,
  ...extra,
});
const source = { path: 'migrations/014.sql', line: 27 };
const snap = (
  foreignKeys: ChildForeignKey[],
  keys: ChildUniqueKey[],
  complete = true,
): ChildUniquenessSnapshot => ({ complete, foreignKeys, keys });
const run = (before: ChildUniquenessSnapshot, after: ChildUniquenessSnapshot) =>
  compareMigrationForeignKeyChildUniqueness({ before, after, sources: [source] });

describe('migration foreign key child uniqueness', () => {
  it('reports loss when the old key is replaced by a wider key, independent of names and order', () => {
    const relation = fk('public', 'memberships', 'fk_user', ['tenant_id', 'user_id']);
    const before = snap([relation], [key('public', 'memberships', ['tenant_id', 'user_id'])]);
    const after = snap(
      [{ ...relation, columns: ['user_id', 'tenant_id'] }],
      [key('public', 'memberships', ['user_id', 'tenant_id', 'role'])],
    );
    expect(run(before, after).diagnostics).toEqual([
      {
        code: 'foreign-key-child-uniqueness-lost',
        foreignKey: relation,
        beforeSupportingKeys: [['tenant_id', 'user_id']],
        afterSupportingKeys: [],
        sources: [source],
      },
    ]);
  });

  it('keeps one-to-one support from a smaller unique subset and equivalent key permutation', () => {
    const relation = fk('public', 'links', 'fk_parent', ['tenant_id', 'parent_id', 'kind']);
    const before = snap([relation], [key('public', 'links', ['tenant_id', 'parent_id'])]);
    const after = snap([relation], [key('public', 'links', ['parent_id', 'tenant_id'])]);
    expect(run(before, after).diagnostics).toEqual([]);
  });

  it('tracks multiple foreign keys per table and scopes identical names by schema', () => {
    const one = fk('alpha', 'edges', 'fk_parent', ['parent_id']);
    const two = fk('beta', 'edges', 'fk_parent', ['parent_id']);
    const other = fk('alpha', 'edges', 'fk_owner', ['owner_id']);
    const before = snap(
      [one, two, other],
      [
        key('alpha', 'edges', ['parent_id']),
        key('alpha', 'edges', ['owner_id']),
        key('beta', 'edges', ['parent_id']),
      ],
    );
    const after = snap(
      [one, two, other],
      [
        key('alpha', 'edges', ['parent_id', 'owner_id']),
        key('beta', 'edges', ['parent_id']),
        key('alpha', 'edges', ['owner_id']),
      ],
    );
    const diagnostics = run(before, after).diagnostics;
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      code: 'foreign-key-child-uniqueness-lost',
      foreignKey: one,
    });
  });

  it('does not report an unchanged many-to-one relationship', () => {
    const relation = fk('public', 'payments', 'fk_account', ['account_id']);
    const inventory = snap([relation], []);
    expect(run(inventory, inventory).diagnostics).toEqual([]);
  });

  it('keeps a definite loss when an irrelevant uncertain key also existed before', () => {
    const relation = fk('public', 'memberships', 'fk_parent', ['parent_id']);
    const before = snap(
      [relation],
      [
        key('public', 'memberships', ['parent_id']),
        key('public', 'memberships', ['parent_id'], { partial: true }),
      ],
    );
    const result = run(before, snap([relation], []));
    expect(result.diagnostics[0]?.code).toBe('foreign-key-child-uniqueness-lost');
  });

  it('distinguishes partial, expression, nullable and incomplete candidate keys', () => {
    const relation = fk('public', 'memberships', 'fk_parent', ['parent_id']);
    const before = snap([relation], [key('public', 'memberships', ['parent_id'])]);
    for (const uncertainKey of [
      key('public', 'memberships', ['parent_id'], { partial: true }),
      key('public', 'memberships', ['parent_id'], { expressions: ['lower(parent_id)'] }),
      key('public', 'memberships', ['parent_id'], { nullableColumns: ['parent_id'] }),
      key('public', 'memberships', ['parent_id'], { metadataComplete: false }),
    ]) {
      const result = run(before, snap([relation], [uncertainKey]));
      expect(result.diagnostics[0]?.code).toBe('foreign-key-child-uniqueness-uncertain');
      expect(result.diagnostics[0]?.sources).toEqual([source]);
    }
  });

  it('reports incomplete inventory without asserting loss and preserves source lines', () => {
    const relation = fk('public', 'memberships', 'fk_parent', ['parent_id']);
    const old = snap([relation], [key('public', 'memberships', ['parent_id'])]);
    const result = compareMigrationForeignKeyChildUniqueness({
      before: old,
      after: snap([relation], [], false),
      sources: [source],
    });
    expect(result.diagnostics).toEqual([
      {
        code: 'foreign-key-child-uniqueness-inventory-incomplete',
        side: 'after',
        sources: [source],
      },
    ]);
    expect(result.provenance.maxEvidenceLevel).toBe('static_tool');
  });
});
