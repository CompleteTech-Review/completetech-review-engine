import { describe, expect, it } from 'vitest';
import { compareDbtTestColumnScope } from '../src/dbt-test-column-scope.js';

const attachment = (
  testId: string,
  logicalTestId: string,
  modelId: string,
  scope: { kind: 'column'; columnName: string } | { kind: 'model' },
  options: { enabled?: boolean; equivalenceKey?: string; resolved?: boolean } = {},
) => ({
  testId,
  logicalTestId,
  modelId,
  scope,
  enabled: options.enabled ?? true,
  resolved: options.resolved ?? true,
  ...(options.equivalenceKey === undefined ? {} : { equivalenceKey: options.equivalenceKey }),
});
const inventory = (attachments: ReturnType<typeof attachment>[], complete = true) => ({
  complete,
  attachments,
});
const compare = (base: unknown, head: unknown) =>
  compareDbtTestColumnScope({ base: base as never, head: head as never });
const col = (columnName: string) => ({ kind: 'column' as const, columnName });
const modelScope = { kind: 'model' as const };

describe('dbt test column scope', () => {
  it('finds retargeting and model-wide conversion by stable logical identity', () => {
    const result = compare(
      inventory([
        attachment('test.old_path.unique', 'logical.unique', 'model.shop.orders', col('email')),
        attachment(
          'test.shop.not_null_orders_email',
          'logical.not_null',
          'model.shop.orders',
          col('email'),
        ),
      ]),
      inventory([
        attachment('test.new_path.unique', 'logical.unique', 'model.shop.orders', col('phone')),
        attachment(
          'test.shop.not_null_orders_email',
          'logical.not_null',
          'model.shop.orders',
          modelScope,
        ),
      ]),
    );
    expect(result.changes).toEqual([
      {
        logicalTestId: 'logical.not_null',
        modelId: 'model.shop.orders',
        originalColumn: 'email',
        change: 'model-wide',
      },
      {
        logicalTestId: 'logical.unique',
        modelId: 'model.shop.orders',
        originalColumn: 'email',
        change: 'retargeted',
      },
    ]);
    expect(result.uncomparable).toEqual([]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('uses model identity to keep equal column names on different models separate', () => {
    const result = compare(
      inventory([
        attachment('test.a', 'logical.a', 'model.shop.a', col('email')),
        attachment('test.b', 'logical.b', 'model.shop.b', col('email')),
      ]),
      inventory([
        attachment('test.a', 'logical.a', 'model.shop.a', col('other')),
        attachment('test.b', 'logical.b', 'model.shop.b', col('email')),
      ]),
    );
    expect(result.changes).toEqual([
      {
        logicalTestId: 'logical.a',
        modelId: 'model.shop.a',
        originalColumn: 'email',
        change: 'retargeted',
      },
    ]);
  });

  it('reports a disabled test moved to another model as removed from the original model', () => {
    const result = compare(
      inventory([
        attachment('test.unique_email', 'logical.unique_email', 'model.shop.orders', col('email')),
      ]),
      inventory([
        attachment(
          'test.unique_email',
          'logical.unique_email',
          'model.shop.customers',
          col('email'),
          { enabled: false },
        ),
      ]),
    );
    expect(result.changes).toEqual([
      {
        logicalTestId: 'logical.unique_email',
        modelId: 'model.shop.orders',
        originalColumn: 'email',
        change: 'removed',
      },
    ]);
  });

  it('does not report lost coverage when an enabled equivalent replacement protects the column', () => {
    const result = compare(
      inventory([
        attachment('test.old', 'logical.old', 'model.shop.orders', col('email'), {
          equivalenceKey: 'semantic.unique.email',
        }),
      ]),
      inventory([
        attachment('test.new', 'logical.replacement', 'model.shop.orders', col('email'), {
          equivalenceKey: 'semantic.unique.email',
        }),
      ]),
    );
    expect(result.changes).toEqual([]);
    expect(result.uncomparable).toEqual([]);
  });

  it('does not treat disabled or wrong-model equivalents as protection', () => {
    const result = compare(
      inventory([
        attachment('test.old', 'logical.old', 'model.shop.orders', col('email'), {
          equivalenceKey: 'semantic.unique.email',
        }),
      ]),
      inventory([
        attachment('test.new', 'logical.replacement', 'model.shop.orders', col('email'), {
          equivalenceKey: 'semantic.unique.email',
          enabled: false,
        }),
        attachment('test.other', 'logical.other', 'model.shop.customers', col('email'), {
          equivalenceKey: 'semantic.unique.email',
        }),
      ]),
    );
    expect(result.changes).toEqual([
      {
        logicalTestId: 'logical.old',
        modelId: 'model.shop.orders',
        originalColumn: 'email',
        change: 'removed',
      },
    ]);
  });

  it('ignores pure file moves and unchanged scopes', () => {
    const result = compare(
      inventory([
        attachment('test.old_path.unique', 'logical.unique', 'model.shop.orders', col('email')),
      ]),
      inventory([
        attachment('test.new_path.unique', 'logical.unique', 'model.shop.orders', col('email')),
      ]),
    );
    expect(result.changes).toEqual([]);
  });

  it('returns unknown when an attachment is unresolved or inventory coverage is incomplete', () => {
    const unresolved = compare(
      inventory([attachment('test.old', 'logical.old', 'model.shop.orders', col('email'))]),
      inventory([
        attachment('test.old', 'logical.old', 'model.shop.orders', col('email'), {
          resolved: false,
        }),
      ]),
    );
    expect(unresolved.changes).toEqual([]);
    expect(unresolved.uncomparable).toEqual([
      {
        logicalTestId: 'logical.old',
        modelId: 'model.shop.orders',
        reason: 'unresolved-attachment',
      },
    ]);
    const incomplete = compare(
      inventory([attachment('test.old', 'logical.old', 'model.shop.orders', col('email'))]),
      inventory([], false),
    );
    expect(incomplete.changes).toEqual([]);
    expect(incomplete.uncomparable).toEqual([{ reason: 'incomplete-head-inventory' }]);
  });

  it('requires explicit equivalence keys for replacements and rejects duplicate identities', () => {
    const replacement = compare(
      inventory([
        attachment('test.old', 'logical.old', 'model.shop.orders', col('email'), {
          equivalenceKey: 'semantic.unique.email',
        }),
      ]),
      inventory([attachment('test.new', 'logical.new', 'model.shop.orders', col('email'))]),
    );
    expect(replacement.changes).toHaveLength(1);
    expect(() =>
      compare(
        inventory([
          attachment('test.same', 'logical.same', 'model.shop.orders', col('email')),
          attachment('test.same', 'logical.same', 'model.shop.orders', col('phone')),
        ]),
        inventory([]),
      ),
    ).toThrow('invalid dbt test column-scope inventory');
  });
});
