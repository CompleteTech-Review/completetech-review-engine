import { describe, expect, it } from 'vitest';
import { compareDbtColumnContracts } from '../src/dbt-column-contract-loss.js';

const loc = (path: string, line: number) => ({ path, line });

const column = (
  name: string,
  data_type: string | null | undefined,
  path = 'models/schema.yml',
  line = 10,
) => ({
  name,
  ...(data_type === undefined ? {} : { data_type }),
  source: loc(path, line),
});

const model = (
  unique_id: string,
  columns: readonly unknown[] | undefined,
  options: {
    readonly resource_type?: string;
    readonly enabled?: boolean;
    readonly contract_enforced?: boolean;
    readonly columns_complete?: boolean;
    readonly source?: { readonly path: string; readonly line: number };
  } = {},
) => ({
  unique_id,
  resource_type: options.resource_type ?? 'model',
  enabled: options.enabled ?? true,
  contract_enforced: options.contract_enforced ?? true,
  columns_complete: options.columns_complete ?? columns !== undefined,
  ...(columns === undefined ? {} : { columns }),
  ...(options.source === undefined ? {} : { source: options.source }),
});

const inventory = (
  nodes: readonly unknown[],
  project_id = 'project.shop',
  target_id = 'target.prod',
) => ({
  project_id,
  target_id,
  nodes,
});

const compare = (base: unknown, head: unknown) =>
  compareDbtColumnContracts({ base: base as never, head: head as never });

describe('dbt column contract loss comparison', () => {
  it('detects removed declared columns and changed declared data types with preserved source locations', () => {
    const result = compare(
      inventory([
        model('model.shop.orders', [
          column('order_id', 'integer', 'models/orders.yml', 10),
          column('amount', 'numeric', 'models/orders.yml', 14),
          column('legacy_code', 'varchar', 'models/orders.yml', 18),
        ]),
      ]),
      inventory([
        model('model.shop.orders', [
          column('order_id', 'integer', 'models/orders.yml', 12),
          column('amount', 'decimal', 'models/orders.yml', 16),
        ]),
      ]),
    );

    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.truncated).toBe(false);
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toEqual([
      {
        code: 'changed-column-type',
        model_id: 'model.shop.orders',
        column_name: 'amount',
        previous_type: 'numeric',
        next_type: 'decimal',
        base_source: { path: 'models/orders.yml', line: 14 },
        head_source: { path: 'models/orders.yml', line: 16 },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'removed-column',
        model_id: 'model.shop.orders',
        column_name: 'legacy_code',
        previous_type: 'varchar',
        base_source: { path: 'models/orders.yml', line: 18 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not infer equivalence between adapter-specific types or treat type change as proof of data loss', () => {
    const result = compare(
      inventory([
        model('model.shop.events', [
          column('id', 'int64', 'models/events.yml', 5),
          column('payload', 'varchar', 'models/events.yml', 9),
          column('tag', 'STRING', 'models/events.yml', 13),
        ]),
      ]),
      inventory([
        model('model.shop.events', [
          column('id', 'bigint', 'models/events.yml', 5),
          column('payload', 'string', 'models/events.yml', 9),
          column('tag', 'string', 'models/events.yml', 13),
        ]),
      ]),
    );

    expect(result.findings).toHaveLength(3);
    expect(result.findings.map((finding) => finding.code)).toEqual([
      'changed-column-type',
      'changed-column-type',
      'changed-column-type',
    ]);
    for (const finding of result.findings) {
      expect('dataLoss' in finding).toBe(false);
      expect('data_loss' in finding).toBe(false);
      expect(finding.evidenceLevel).toBe('model_inferred');
    }
  });

  it('distinguishes unknown declared types from removed columns', () => {
    const result = compare(
      inventory([
        model('model.shop.users', [
          column('email', 'varchar', 'models/users.yml', 10),
          column('phone', undefined, 'models/users.yml', 14),
          column('region', null, 'models/users.yml', 18),
          column('deleted_col', null, 'models/users.yml', 22),
        ]),
      ]),
      inventory([
        model('model.shop.users', [
          column('email', null, 'models/users.yml', 11),
          column('phone', 'varchar', 'models/users.yml', 15),
          column('region', undefined, 'models/users.yml', 19),
        ]),
      ]),
    );

    expect(result.findings).toEqual([
      {
        code: 'removed-column',
        model_id: 'model.shop.users',
        column_name: 'deleted_col',
        previous_type: null,
        base_source: { path: 'models/users.yml', line: 22 },
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'unknown-column-type',
        model_id: 'model.shop.users',
        column_name: 'email',
        side: 'head',
        base_source: { path: 'models/users.yml', line: 10 },
        head_source: { path: 'models/users.yml', line: 11 },
      },
      {
        code: 'unknown-column-type',
        model_id: 'model.shop.users',
        column_name: 'phone',
        side: 'base',
        base_source: { path: 'models/users.yml', line: 14 },
        head_source: { path: 'models/users.yml', line: 15 },
      },
      {
        code: 'unknown-column-type',
        model_id: 'model.shop.users',
        column_name: 'region',
        side: 'both',
        base_source: { path: 'models/users.yml', line: 18 },
        head_source: { path: 'models/users.yml', line: 19 },
      },
    ]);
  });

  it('tracks multiple versions of a model independently by unique_id', () => {
    const result = compare(
      inventory([
        model('model.shop.orders.v1', [
          column('order_id', 'integer', 'models/orders_v1.yml', 4),
          column('deprecated_flag', 'boolean', 'models/orders_v1.yml', 8),
        ]),
        model('model.shop.orders.v2', [
          column('order_id', 'integer', 'models/orders_v2.yml', 4),
          column('currency', 'varchar', 'models/orders_v2.yml', 8),
        ]),
      ]),
      inventory([
        model('model.shop.orders.v1', [column('order_id', 'integer', 'models/orders_v1.yml', 4)]),
        model('model.shop.orders.v2', [
          column('order_id', 'integer', 'models/orders_v2.yml', 4),
          column('currency', 'varchar', 'models/orders_v2.yml', 8),
        ]),
      ]),
    );

    expect(result.findings).toEqual([
      {
        code: 'removed-column',
        model_id: 'model.shop.orders.v1',
        column_name: 'deprecated_flag',
        previous_type: 'boolean',
        base_source: { path: 'models/orders_v1.yml', line: 8 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps identical column names isolated across different models', () => {
    const result = compare(
      inventory([
        model('model.shop.customers', [
          column('id', 'integer', 'models/customers.yml', 3),
          column('status', 'varchar', 'models/customers.yml', 7),
        ]),
        model('model.shop.orders', [
          column('id', 'bigint', 'models/orders.yml', 3),
          column('status', 'varchar', 'models/orders.yml', 7),
        ]),
      ]),
      inventory([
        model('model.shop.customers', [column('id', 'integer', 'models/customers.yml', 3)]),
        model('model.shop.orders', [
          column('id', 'bigint', 'models/orders.yml', 3),
          column('status', 'varchar', 'models/orders.yml', 7),
        ]),
      ]),
    );

    expect(result.findings).toEqual([
      {
        code: 'removed-column',
        model_id: 'model.shop.customers',
        column_name: 'status',
        previous_type: 'varchar',
        base_source: { path: 'models/customers.yml', line: 7 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports incomplete metadata without emitting false column removals', () => {
    const result = compare(
      inventory([
        model('model.shop.partial_head', [column('id', 'integer', 'models/partial.yml', 2)]),
        model('model.shop.partial_base', [column('id', 'integer', 'models/partial.yml', 10)], {
          columns_complete: false,
        }),
        model('model.shop.missing_cols', undefined, {
          columns_complete: false,
          source: loc('models/missing.yml', 1),
        }),
      ]),
      inventory([
        model('model.shop.partial_head', [], {
          columns_complete: false,
          source: loc('models/partial.yml', 2),
        }),
        model('model.shop.partial_base', [column('id', 'integer', 'models/partial.yml', 10)]),
        model('model.shop.missing_cols', [column('id', 'integer', 'models/missing.yml', 4)]),
      ]),
    );

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'incomplete-column-metadata',
        model_id: 'model.shop.missing_cols',
        side: 'base',
        source: { path: 'models/missing.yml', line: 1 },
      },
      {
        code: 'incomplete-column-metadata',
        model_id: 'model.shop.partial_base',
        side: 'base',
      },
      {
        code: 'incomplete-column-metadata',
        model_id: 'model.shop.partial_head',
        side: 'head',
        source: { path: 'models/partial.yml', line: 2 },
      },
    ]);
  });

  it('skips disabled models, unenforced contracts, non-models and non-retained models', () => {
    const result = compare(
      inventory([
        model('model.shop.disabled_base', [column('a', 'integer')], { enabled: false }),
        model('model.shop.disabled_head', [column('a', 'integer')], { enabled: true }),
        model('model.shop.unenforced_base', [column('a', 'integer')], {
          contract_enforced: false,
        }),
        model('model.shop.unenforced_head', [column('a', 'integer')], {
          contract_enforced: true,
        }),
        model('model.shop.removed_model', [column('a', 'integer')]),
        model('seed.shop.lookup', [column('a', 'integer')], { resource_type: 'seed' }),
      ]),
      inventory([
        model('model.shop.disabled_base', [], { enabled: true }),
        model('model.shop.disabled_head', [], { enabled: false }),
        model('model.shop.unenforced_base', [], { contract_enforced: true }),
        model('model.shop.unenforced_head', [], { contract_enforced: false }),
        model('model.shop.added_model', [column('b', 'varchar')]),
        model('seed.shop.lookup', [column('a', 'text')], { resource_type: 'seed' }),
      ]),
    );

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('produces no findings and identical ordering for unchanged reordered declarations', () => {
    const unchanged = compare(
      inventory([
        model('model.shop.z', [
          column('b', 'varchar', 'models/z.yml', 8),
          column('a', 'integer', 'models/z.yml', 4),
        ]),
        model('model.shop.a', [
          column('y', 'boolean', 'models/a.yml', 8),
          column('x', 'date', 'models/a.yml', 4),
        ]),
      ]),
      inventory([
        model('model.shop.a', [
          column('x', 'date', 'models/a.yml', 20),
          column('y', 'boolean', 'models/a.yml', 24),
        ]),
        model('model.shop.z', [
          column('a', 'integer', 'models/z.yml', 12),
          column('b', 'varchar', 'models/z.yml', 16),
        ]),
      ]),
    );

    expect(unchanged.findings).toEqual([]);
    expect(unchanged.diagnostics).toEqual([]);

    const orderA = compare(
      inventory([
        model('model.shop.b', [column('c2', 'int'), column('c1', 'int')]),
        model('model.shop.a', [column('z', 'int'), column('a', 'int')]),
      ]),
      inventory([model('model.shop.a', []), model('model.shop.b', [])]),
    );
    const orderB = compare(
      inventory([
        model('model.shop.a', [column('a', 'int'), column('z', 'int')]),
        model('model.shop.b', [column('c1', 'int'), column('c2', 'int')]),
      ]),
      inventory([model('model.shop.b', []), model('model.shop.a', [])]),
    );
    expect(orderA).toEqual(orderB);
  });

  it('rejects mismatched contexts, duplicate identities, invalid types and bad source locations', () => {
    expect(() => compare(inventory([]), inventory([], 'project.other'))).toThrow(
      'dbt inventories must share project and target context',
    );
    expect(() => compare(inventory([]), inventory([], 'project.shop', 'target.dev'))).toThrow(
      'dbt inventories must share project and target context',
    );
    expect(() =>
      compare(
        inventory([model('model.shop.x', [column('id', 'int'), column('id', 'int')])]),
        inventory([model('model.shop.x', [])]),
      ),
    ).toThrow('invalid dbt column-contract input');
    expect(() =>
      compare(
        inventory([model('model.shop.x', [column('id', '  ')])]),
        inventory([model('model.shop.x', [])]),
      ),
    ).toThrow('invalid dbt column-contract input');
    expect(() =>
      compare(
        inventory([model('model.shop.x', [column('id', 'int', '../escape.yml', 1)])]),
        inventory([model('model.shop.x', [])]),
      ),
    ).toThrow('invalid dbt column-contract input');
    expect(() =>
      compare(
        inventory([model('model.shop.x', [column('id', 'int', 'models/x.yml', 0)])]),
        inventory([model('model.shop.x', [])]),
      ),
    ).toThrow('invalid dbt column-contract input');
    expect(() =>
      compare(
        inventory([model('model.shop.x', [])]),
        inventory([model('model.shop.x', [], { resource_type: 'seed' })]),
      ),
    ).toThrow('invalid dbt column-contract input');
    expect(() =>
      compare(
        inventory([model('model.shop.x', undefined, { columns_complete: true })]),
        inventory([model('model.shop.x', [])]),
      ),
    ).toThrow('invalid dbt column-contract input');
  });

  it('bounds returned findings deterministically when exceeding the output limit', () => {
    const manyModels = Array.from({ length: 10 }, (_, modelIndex) =>
      model(
        `model.shop.m${String(modelIndex).padStart(2, '0')}`,
        Array.from({ length: 600 }, (_, colIndex) =>
          column(
            `c${String(colIndex).padStart(3, '0')}`,
            'integer',
            'models/bulk.yml',
            colIndex + 1,
          ),
        ),
      ),
    );
    const emptyModels = manyModels.map((node) => model(node.unique_id, []));

    const result = compare(inventory(manyModels), inventory(emptyModels));
    expect(result.findings).toHaveLength(5000);
    expect(result.totalFindings).toBe(6000);
    expect(result.truncated).toBe(true);
    expect(result.findings[0]?.model_id).toBe('model.shop.m00');
    expect(result.findings[0]?.column_name).toBe('c000');
  });
});
