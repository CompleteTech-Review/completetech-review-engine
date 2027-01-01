import { describe, expect, it } from 'vitest';
import {
  compareMigrationDeferredConstraints,
  type DeferredConstraintDefinition,
} from '../src/migration-deferred-constraints.js';

const source = { path: 'migrations/009.sql', line: 14 };
const constraint = (
  overrides: Partial<DeferredConstraintDefinition> = {},
): DeferredConstraintDefinition => ({
  schema: 'sales',
  table: 'orders',
  name: 'orders_tenant_key',
  kind: 'unique',
  columns: ['tenant_id', 'order_id'],
  deferrable: true,
  initiallyDeferred: false,
  ...overrides,
});
const input = () => ({
  before: { complete: true, constraints: [constraint()] },
  after: { complete: true, constraints: [constraint({ initiallyDeferred: true })] },
  sources: [source],
});

describe('migration deferred constraints', () => {
  it('reports a retained constraint default timing change and both states', () => {
    expect(compareMigrationDeferredConstraints(input()).diagnostics).toEqual([
      {
        code: 'constraint-default-timing-changed',
        constraint: constraint({ initiallyDeferred: true }),
        before: { deferrable: true, initiallyDeferred: false },
        after: { deferrable: true, initiallyDeferred: true },
        sources: [source],
      },
    ]);
  });

  it('reports loss or gain of deferral capability separately from default timing', () => {
    const data = input();
    data.after.constraints = [constraint({ deferrable: false })];
    expect(compareMigrationDeferredConstraints(data).diagnostics).toMatchObject([
      {
        code: 'constraint-deferrability-changed',
        before: { deferrable: true },
        after: { deferrable: false },
      },
    ]);
    data.before.constraints = [constraint({ deferrable: false })];
    data.after.constraints = [constraint()];
    expect(compareMigrationDeferredConstraints(data).diagnostics[0]?.code).toBe(
      'constraint-deferrability-changed',
    );
  });

  it('matches by schema, table, name and kind with exact composite bindings', () => {
    const data = input();
    data.before.constraints = [
      constraint(),
      constraint({ schema: 'archive' }),
      constraint({ table: 'items' }),
    ];
    data.after.constraints = [
      constraint({ schema: 'archive', initiallyDeferred: true }),
      constraint({ table: 'items', initiallyDeferred: true }),
      constraint({ initiallyDeferred: true }),
    ];
    const result = compareMigrationDeferredConstraints(data);
    expect(result.diagnostics).toHaveLength(3);
    expect(
      compareMigrationDeferredConstraints({
        ...data,
        before: { ...data.before, constraints: [...data.before.constraints].reverse() },
        after: { ...data.after, constraints: [...data.after.constraints].reverse() },
      }),
    ).toEqual(result);
    data.after.constraints[0] = constraint({
      kind: 'foreign-key',
      target: { schema: 'crm', table: 'accounts', columns: ['tenant_id', 'id'] },
      initiallyDeferred: true,
    });
    expect(compareMigrationDeferredConstraints(data).diagnostics).toHaveLength(2);
  });

  it('compares foreign keys only when the referenced composite binding is unchanged', () => {
    const foreignKey = constraint({
      kind: 'foreign-key',
      target: { schema: 'crm', table: 'accounts', columns: ['tenant_id', 'id'] },
    });
    const data = {
      before: { complete: true, constraints: [foreignKey] },
      after: { complete: true, constraints: [{ ...foreignKey, initiallyDeferred: true }] },
      sources: [source],
    };
    expect(compareMigrationDeferredConstraints(data).diagnostics[0]?.code).toBe(
      'constraint-default-timing-changed',
    );
    data.after.constraints = [
      {
        ...foreignKey,
        target: { ...foreignKey.target!, table: 'legacy_accounts' },
        initiallyDeferred: true,
      },
    ];
    expect(compareMigrationDeferredConstraints(data).diagnostics).toEqual([]);
  });

  it('ignores changed bindings and additions or removals', () => {
    const data = input();
    data.after.constraints = [
      constraint({ columns: ['order_id', 'tenant_id'], initiallyDeferred: true }),
    ];
    expect(compareMigrationDeferredConstraints(data).diagnostics).toEqual([]);
  });

  it('returns no inferred results for incomplete snapshots', () => {
    const data = input();
    data.after.complete = false;
    expect(compareMigrationDeferredConstraints(data)).toMatchObject({
      conclusive: false,
      diagnostics: [],
    });
  });

  it('rejects contradictory flags, duplicate identities and incomplete bindings', () => {
    const data = input();
    for (const flags of [
      { deferrable: false, initiallyDeferred: true },
      { deferrable: true, initiallyDeferred: undefined },
      { deferrable: undefined, initiallyDeferred: false },
    ]) {
      expect(() =>
        compareMigrationDeferredConstraints({
          ...data,
          before: {
            complete: true,
            constraints: [constraint(flags as Partial<DeferredConstraintDefinition>)],
          },
        }),
      ).toThrow();
    }
    expect(() =>
      compareMigrationDeferredConstraints({
        ...data,
        before: { complete: true, constraints: [constraint(), constraint()] },
      }),
    ).toThrow();
    expect(() =>
      compareMigrationDeferredConstraints({
        ...data,
        before: { complete: true, constraints: [constraint({ columns: [] })] },
      }),
    ).toThrow();
  });
});
