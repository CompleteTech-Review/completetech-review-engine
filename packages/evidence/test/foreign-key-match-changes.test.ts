import { describe, expect, it } from 'vitest';
import {
  compareForeignKeyMatchChanges,
  type ForeignKeyMatchDefinition,
} from '../src/foreign-key-match-changes.js';

const source = { path: 'migrations/009.sql', line: 27 };
const fk = (overrides: Partial<ForeignKeyMatchDefinition> = {}): ForeignKeyMatchDefinition => ({
  schema: 'sales',
  table: 'orders',
  name: 'orders_customer_fk',
  sourceColumns: ['tenant_id', 'customer_id'],
  target: { schema: 'crm', table: 'customers' },
  targetColumns: ['tenant_id', 'id'],
  match: 'FULL',
  ...overrides,
});
const input = () => ({
  before: { complete: true, constraints: [fk()] },
  after: { complete: true, constraints: [fk({ match: 'SIMPLE' })] },
  sources: [source],
});

describe('foreign key match changes', () => {
  it('reports FULL to SIMPLE and SIMPLE to FULL with both modes and sources', () => {
    expect(compareForeignKeyMatchChanges(input()).diagnostics).toEqual([
      {
        code: 'foreign-key-match-full-to-simple',
        foreignKey: fk({ match: 'SIMPLE' }),
        before: 'FULL',
        after: 'SIMPLE',
        sources: [source],
      },
    ]);
    const reverse = input();
    reverse.before.constraints = [fk({ match: 'SIMPLE' })];
    reverse.after.constraints = [fk()];
    expect(compareForeignKeyMatchChanges(reverse).diagnostics).toEqual([
      {
        code: 'foreign-key-match-simple-to-full',
        foreignKey: fk(),
        before: 'SIMPLE',
        after: 'FULL',
        sources: [source],
      },
    ]);
  });

  it('ignores unchanged modes and single-column mode changes', () => {
    const same = input();
    same.after.constraints = [fk()];
    expect(compareForeignKeyMatchChanges(same).diagnostics).toEqual([]);
    const single = input();
    single.before.constraints = [fk({ sourceColumns: ['customer_id'], targetColumns: ['id'] })];
    single.after.constraints = [
      fk({ sourceColumns: ['customer_id'], targetColumns: ['id'], match: 'SIMPLE' }),
    ];
    expect(compareForeignKeyMatchChanges(single).diagnostics).toEqual([]);
  });

  it('requires the same schema-qualified identity and ordered binding', () => {
    const changed = input();
    changed.after.constraints = [fk({ schema: 'archive', match: 'SIMPLE' })];
    expect(compareForeignKeyMatchChanges(changed).diagnostics).toEqual([]);
    changed.after.constraints = [
      fk({ sourceColumns: ['customer_id', 'tenant_id'], match: 'SIMPLE' }),
    ];
    expect(compareForeignKeyMatchChanges(changed).diagnostics).toEqual([]);
    changed.after.constraints = [fk({ targetColumns: ['id', 'tenant_id'], match: 'SIMPLE' })];
    expect(compareForeignKeyMatchChanges(changed).diagnostics).toEqual([]);
  });

  it('marks unknown modes and suppresses diagnostics for incomplete inventories', () => {
    const unknown = input();
    unknown.before.constraints = [fk({ match: 'unknown' })];
    expect(compareForeignKeyMatchChanges(unknown).diagnostics).toEqual([
      {
        code: 'foreign-key-match-unknown',
        foreignKey: fk({ match: 'SIMPLE' }),
        before: 'unknown',
        after: 'SIMPLE',
        sources: [source],
      },
    ]);
    unknown.before.complete = false;
    expect(compareForeignKeyMatchChanges(unknown)).toMatchObject({
      conclusive: false,
      diagnostics: [],
    });
  });

  it('rejects malformed or ambiguous input and is stable under reordered inventories', () => {
    const duplicate = input();
    duplicate.before.constraints = [fk(), fk({ match: 'SIMPLE' })];
    expect(() => compareForeignKeyMatchChanges(duplicate)).toThrow();
    const invalid = input();
    invalid.after.constraints = [fk({ match: 'PARTIAL' as 'FULL' })];
    expect(() => compareForeignKeyMatchChanges(invalid)).toThrow();
    const many = input();
    many.before.constraints = Array.from({ length: 10001 }, (_, index) =>
      fk({ name: `fk_${index}` }),
    );
    expect(() => compareForeignKeyMatchChanges(many)).toThrow();

    const stable = input();
    const extraBefore = fk({ schema: 'archive', table: 'items', name: 'items_fk' });
    const extraAfter = fk({ schema: 'archive', table: 'items', name: 'items_fk', match: 'SIMPLE' });
    stable.before.constraints = [extraBefore, fk()];
    stable.after.constraints = [fk({ match: 'SIMPLE' }), extraAfter];
    const expected = compareForeignKeyMatchChanges(stable);
    stable.before.constraints.reverse();
    stable.after.constraints.reverse();
    stable.sources.reverse();
    expect(compareForeignKeyMatchChanges(stable)).toEqual(expected);
  });
});
