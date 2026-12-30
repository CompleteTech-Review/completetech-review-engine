import { describe, expect, it } from 'vitest';
import { compareMigrationUniqueNullSemantics } from '../src/migration-unique-null-semantics.js';
import type {
  MigrationUniqueNullSemanticsInput,
  UniqueNullSemanticsConstraint,
  UniqueNullSemanticsInventory,
  UniqueNullTreatment,
} from '../src/migration-unique-null-semantics.js';

const beforeSource = { path: 'migrations/001-before.sql', line: 12 };
const afterSource = { path: 'migrations/002-after.sql', line: 19 };
const table = (schema: string, name: string) => ({ schema, table: name });
const constraint = (
  schema: string,
  tableName: string,
  name: string,
  columns: readonly string[],
  nulls: UniqueNullTreatment,
): UniqueNullSemanticsConstraint => ({ schema, table: tableName, name, columns, nulls });
const inv = (
  tables: UniqueNullSemanticsInventory['tables'],
  constraints: readonly UniqueNullSemanticsConstraint[],
  nullableColumns: NonNullable<UniqueNullSemanticsInventory['nullableColumns']> | undefined,
  complete = true,
): UniqueNullSemanticsInventory => ({
  complete,
  tables,
  constraints,
  ...(nullableColumns ? { nullableColumns } : {}),
});
const base = (): MigrationUniqueNullSemanticsInput => ({
  before: inv(
    [table('app', 'memberships')],
    [constraint('app', 'memberships', 'uq_member_role', ['member_id', 'role_id'], 'distinct')],
    [
      { schema: 'app', table: 'memberships', column: 'member_id', nullable: false },
      { schema: 'app', table: 'memberships', column: 'role_id', nullable: true },
    ],
  ),
  after: inv(
    [table('app', 'memberships')],
    [constraint('app', 'memberships', 'uq_member_role', ['role_id', 'member_id'], 'not-distinct')],
    [
      { schema: 'app', table: 'memberships', column: 'member_id', nullable: false },
      { schema: 'app', table: 'memberships', column: 'role_id', nullable: true },
    ],
  ),
  beforeSources: [beforeSource],
  afterSources: [afterSource],
});

describe('migration unique null semantics', () => {
  it('reports a retained composite key treatment change with key columns and both source locations', () => {
    expect(compareMigrationUniqueNullSemantics(base()).diagnostics).toEqual([
      {
        code: 'unique-null-semantics-changed',
        direction: 'distinct-to-not-distinct',
        schema: 'app',
        table: 'memberships',
        constraint: 'uq_member_role',
        columns: ['member_id', 'role_id'],
        nullableColumns: ['role_id'],
        beforeSources: [beforeSource],
        afterSources: [afterSource],
      },
    ]);
  });

  it('reports the reverse direction and treats renamed or changed key membership as unmatched', () => {
    const reverse = {
      ...base(),
      before: base().after,
      after: base().before,
    };
    expect(compareMigrationUniqueNullSemantics(reverse).diagnostics[0]).toMatchObject({
      direction: 'not-distinct-to-distinct',
      nullableColumns: ['role_id'],
    });
    const changed = {
      ...base(),
      after: inv(
        [table('app', 'memberships')],
        [constraint('app', 'memberships', 'other_name', ['member_id'], 'not-distinct')],
        [{ schema: 'app', table: 'memberships', column: 'member_id', nullable: false }],
      ),
    };
    expect(compareMigrationUniqueNullSemantics(changed).diagnostics).toEqual([]);
  });

  it('does not report fully non-null keys or keys with unknown nullability', () => {
    const fullyNonNull = {
      ...base(),
      before: inv(
        [table('app', 'memberships')],
        [constraint('app', 'memberships', 'uq_member_role', ['member_id', 'role_id'], 'distinct')],
        [
          { schema: 'app', table: 'memberships', column: 'member_id', nullable: false },
          { schema: 'app', table: 'memberships', column: 'role_id', nullable: false },
        ],
      ),
      after: inv(
        [table('app', 'memberships')],
        [
          constraint(
            'app',
            'memberships',
            'uq_member_role',
            ['member_id', 'role_id'],
            'not-distinct',
          ),
        ],
        [
          { schema: 'app', table: 'memberships', column: 'member_id', nullable: false },
          { schema: 'app', table: 'memberships', column: 'role_id', nullable: false },
        ],
      ),
    };
    const missing = {
      ...fullyNonNull,
      before: inv(
        [table('app', 'memberships')],
        [constraint('app', 'memberships', 'uq_member_role', ['member_id', 'role_id'], 'distinct')],
        [{ schema: 'app', table: 'memberships', column: 'member_id', nullable: false }],
      ),
      after: inv(
        [table('app', 'memberships')],
        [
          constraint(
            'app',
            'memberships',
            'uq_member_role',
            ['member_id', 'role_id'],
            'not-distinct',
          ),
        ],
        [{ schema: 'app', table: 'memberships', column: 'member_id', nullable: false }],
      ),
    };
    expect(compareMigrationUniqueNullSemantics(fullyNonNull).diagnostics).toEqual([]);
    expect(compareMigrationUniqueNullSemantics(missing).diagnostics).toEqual([]);
  });

  it('keeps same constraint names in different schemas separate', () => {
    const input = {
      ...base(),
      before: inv(
        [table('one', 'items'), table('two', 'items')],
        [
          constraint('one', 'items', 'uq_code', ['code'], 'distinct'),
          constraint('two', 'items', 'uq_code', ['code'], 'distinct'),
        ],
        [
          { schema: 'one', table: 'items', column: 'code', nullable: true },
          { schema: 'two', table: 'items', column: 'code', nullable: true },
        ],
      ),
      after: inv(
        [table('one', 'items'), table('two', 'items')],
        [
          constraint('one', 'items', 'uq_code', ['code'], 'not-distinct'),
          constraint('two', 'items', 'uq_code', ['code'], 'distinct'),
        ],
        [
          { schema: 'one', table: 'items', column: 'code', nullable: true },
          { schema: 'two', table: 'items', column: 'code', nullable: true },
        ],
      ),
    };
    expect(
      compareMigrationUniqueNullSemantics(input).diagnostics.map(
        (item) => item.code === 'unique-null-semantics-changed' && item.schema,
      ),
    ).toEqual(['one']);
  });

  it('leaves unresolved settings and incomplete inventories inconclusive', () => {
    const unresolved = {
      ...base(),
      after: inv(
        [table('app', 'memberships')],
        [constraint('app', 'memberships', 'uq_member_role', ['member_id', 'role_id'], 'unknown')],
        [
          { schema: 'app', table: 'memberships', column: 'member_id', nullable: false },
          { schema: 'app', table: 'memberships', column: 'role_id', nullable: true },
        ],
      ),
    };
    const incomplete = {
      ...base(),
      after: { ...base().after, complete: false },
    };
    expect(compareMigrationUniqueNullSemantics(unresolved).diagnostics).toEqual([]);
    const missingMetadata = {
      ...base(),
      after: {
        complete: true,
        tables: [table('app', 'memberships')],
        constraints: [
          {
            schema: 'app',
            table: 'memberships',
            name: 'uq_member_role',
            columns: ['member_id', 'role_id'],
          },
        ],
      },
    };
    expect(compareMigrationUniqueNullSemantics(missingMetadata).diagnostics).toEqual([]);
    expect(compareMigrationUniqueNullSemantics(incomplete).diagnostics).toEqual([
      { code: 'unique-null-semantics-inventory-incomplete', side: 'after' },
    ]);
  });

  it('validates bounded inventories and duplicate identities', () => {
    const tooMany = {
      ...base(),
      before: inv(
        Array.from({ length: 10001 }, (_, i) => table('app', `t${i}`)),
        [],
        [],
      ),
    };
    expect(() => compareMigrationUniqueNullSemantics(tooMany)).toThrow('invalid inventory');
    const duplicate = {
      ...base(),
      before: inv(
        [table('app', 'memberships')],
        [
          constraint('app', 'memberships', 'uq_member_role', ['member_id'], 'distinct'),
          constraint('app', 'memberships', 'uq_member_role', ['role_id'], 'distinct'),
        ],
        [],
      ),
    };
    expect(() => compareMigrationUniqueNullSemantics(duplicate)).toThrow('invalid inventory');
  });
});
