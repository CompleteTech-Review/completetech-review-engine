import { describe, expect, it } from 'vitest';
import {
  compareMigrationForeignKeyValidation,
  type ForeignKeyValidationDefinition,
} from '../src/migration-foreign-key-validation.js';

const source = { path: 'migrations/008.sql', line: 19 };
const fk = (
  overrides: Partial<ForeignKeyValidationDefinition> = {},
): ForeignKeyValidationDefinition => ({
  schema: 'sales',
  table: 'orders',
  name: 'orders_customer_fk',
  sourceColumns: ['tenant_id', 'customer_id'],
  target: { schema: 'crm', table: 'customers' },
  targetColumns: ['tenant_id', 'id'],
  validation: 'validated',
  ...overrides,
});
const base = () => ({
  before: { complete: true, constraints: [fk()] },
  after: { complete: true, constraints: [fk({ validation: 'unvalidated' })] },
  sources: [source],
});

describe('migration foreign key validation', () => {
  it('reports validated to explicitly unvalidated for the same ordered composite binding', () => {
    expect(compareMigrationForeignKeyValidation(base()).diagnostics).toEqual([
      {
        code: 'foreign-key-validation-lost',
        foreignKey: fk({ validation: 'unvalidated' }),
        sources: [source],
      },
    ]);
  });

  it('qualifies constraint identity by schema and distinguishes unknown validation', () => {
    const input = base();
    input.after.constraints = [
      fk({ schema: 'archive', validation: 'unvalidated' }),
      fk({ validation: 'unknown' }),
    ];
    expect(compareMigrationForeignKeyValidation(input).diagnostics).toEqual([
      {
        code: 'foreign-key-validation-unknown',
        foreignKey: fk({ validation: 'unknown' }),
        sources: [source],
      },
    ]);
  });

  it('ignores revalidation, additions, drops, renames and changed bindings', () => {
    const input = base();
    input.before.constraints = [fk({ validation: 'unvalidated' })];
    input.after.constraints = [fk()];
    expect(compareMigrationForeignKeyValidation(input).diagnostics).toEqual([]);
    input.before.constraints = [fk()];
    input.after.constraints = [fk({ name: 'renamed', validation: 'unvalidated' })];
    expect(compareMigrationForeignKeyValidation(input).diagnostics).toEqual([]);
    input.after.constraints = [
      fk({ target: { schema: 'legacy', table: 'customers' }, validation: 'unvalidated' }),
    ];
    expect(compareMigrationForeignKeyValidation(input).diagnostics).toEqual([]);
    input.after.constraints = [];
    expect(compareMigrationForeignKeyValidation(input).diagnostics).toEqual([]);
  });

  it('does not infer transitions from partial inventories or unknown prior state', () => {
    const input = base();
    input.before.constraints = [fk({ validation: 'unknown' })];
    expect(compareMigrationForeignKeyValidation(input).diagnostics).toEqual([
      {
        code: 'foreign-key-validation-unknown',
        foreignKey: fk({ validation: 'unvalidated' }),
        sources: [source],
      },
    ]);
    input.before.complete = false;
    expect(compareMigrationForeignKeyValidation(input)).toMatchObject({
      conclusive: false,
      diagnostics: [],
    });
  });

  it('rejects duplicate identities and malformed or excessive inventories', () => {
    const input = base();
    expect(() =>
      compareMigrationForeignKeyValidation({
        ...input,
        before: { complete: true, constraints: [fk(), fk({ validation: 'unvalidated' })] },
      }),
    ).toThrow();
    expect(() =>
      compareMigrationForeignKeyValidation({
        ...input,
        before: { complete: true, constraints: [fk({ sourceColumns: ['a', 'a'] })] },
      }),
    ).toThrow();
    expect(() =>
      compareMigrationForeignKeyValidation({
        ...input,
        before: { complete: true, constraints: Array(10001).fill(fk()) },
      }),
    ).toThrow();
    expect(() => compareMigrationForeignKeyValidation({ ...input, sources: [] })).toThrow();
  });
});
