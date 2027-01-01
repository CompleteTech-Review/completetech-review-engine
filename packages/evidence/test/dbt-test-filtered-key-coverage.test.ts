import { describe, expect, it } from 'vitest';
import {
  DBT_TEST_FILTERED_KEY_COVERAGE_VERSION,
  compareDbtFilteredKeyCoverage,
} from '../src/dbt-test-filtered-key-coverage.js';

const model = (
  unique_id: string,
  unique_key: string[] | string | null | undefined,
  extra: { materialized?: string | null; unique_key_resolved?: boolean } = {},
) => ({
  unique_id,
  materialized: extra.materialized === undefined ? 'incremental' : extra.materialized,
  unique_key,
  ...(extra.unique_key_resolved === undefined
    ? {}
    : { unique_key_resolved: extra.unique_key_resolved }),
});

const manifest = (...models: ReturnType<typeof model>[]) => ({ models });

const partition = (modelId: string, partitionId: string) => ({ modelId, partitionId });
const partitions = (items: ReturnType<typeof partition>[], complete = true) => ({
  complete,
  partitions: items,
});

const test = (
  testId: string,
  logicalTestId: string,
  modelId: string,
  columns: string[] | null,
  coveredPartitionIds: string[] | null,
  extra: {
    kind?: 'unique_combination' | 'unique' | 'other';
    enabled?: boolean;
    resolved?: boolean;
    equivalenceKey?: string;
  } = {},
) => ({
  testId,
  logicalTestId,
  modelId,
  columns,
  coveredPartitionIds,
  kind: extra.kind ?? 'unique_combination',
  enabled: extra.enabled ?? true,
  resolved: extra.resolved ?? true,
  ...(extra.equivalenceKey === undefined ? {} : { equivalenceKey: extra.equivalenceKey }),
});

const testInventory = (tests: ReturnType<typeof test>[], complete = true) => ({
  complete,
  tests,
});

const compare = (
  base: unknown,
  head: unknown,
  basePartitions: unknown,
  headPartitions: unknown,
  baseTests: unknown,
  headTests: unknown,
) =>
  compareDbtFilteredKeyCoverage({
    base: base as never,
    head: head as never,
    basePartitions: basePartitions as never,
    headPartitions: headPartitions as never,
    baseTests: baseTests as never,
    headTests: headTests as never,
  });

const ID = 'model.shop.orders';
const OTHER_ID = 'model.shop.invoices';

describe('dbt test filtered key coverage', () => {
  it('keeps complementary filtered tests covering disjoint partitions green', () => {
    const declared = partitions([partition(ID, 'p_2025'), partition(ID, 'p_2026')]);
    const result = compare(
      manifest(model(ID, ['tenant_id', 'order_id'])),
      manifest(model(ID, ['tenant_id', 'order_id'])),
      declared,
      declared,
      testInventory([
        test(
          'test.orders.p2025',
          'logical.orders.p2025',
          ID,
          ['tenant_id', 'order_id'],
          ['p_2025'],
        ),
        test(
          'test.orders.p2026',
          'logical.orders.p2026',
          ID,
          ['tenant_id', 'order_id'],
          ['p_2026'],
        ),
      ]),
      testInventory([
        test(
          'test.orders.p2025',
          'logical.orders.p2025',
          ID,
          ['tenant_id', 'order_id'],
          ['p_2025'],
        ),
        test(
          'test.orders.p2026',
          'logical.orders.p2026',
          ID,
          ['tenant_id', 'order_id'],
          ['p_2026'],
        ),
      ]),
    );
    expect(result.validatorVersion).toBe(DBT_TEST_FILTERED_KEY_COVERAGE_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.conclusive).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('finds one uncovered partition hidden by equal total test counts', () => {
    const declared = partitions([partition(ID, 'p_2025'), partition(ID, 'p_2026')]);
    const result = compare(
      manifest(model(ID, ['tenant_id', 'order_id'])),
      manifest(model(ID, ['tenant_id', 'order_id'])),
      declared,
      declared,
      testInventory([
        test('test.orders.a', 'logical.orders.a', ID, ['tenant_id', 'order_id'], ['p_2025']),
        test('test.orders.b', 'logical.orders.b', ID, ['tenant_id', 'order_id'], ['p_2026']),
      ]),
      testInventory([
        test('test.orders.a', 'logical.orders.a', ID, ['tenant_id', 'order_id'], ['p_2025']),
        test('test.orders.c', 'logical.orders.c', ID, ['tenant_id', 'order_id'], ['p_2025']),
      ]),
    );
    expect(result.conclusive).toBe(true);
    expect(result.findings).toEqual([
      {
        modelId: ID,
        baseColumns: ['order_id', 'tenant_id'],
        headColumns: ['order_id', 'tenant_id'],
        partitionId: 'p_2026',
        baseLogicalTestIds: ['logical.orders.b'],
        baseTestIds: ['test.orders.b'],
        disabledInHeadLogicalTestIds: [],
        code: 'partition-key-coverage-lost',
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('accepts a renamed test with the same logical ID or an equivalent replacement', () => {
    const declared = partitions([partition(ID, 'p_2025'), partition(ID, 'p_2026')]);
    const result = compare(
      manifest(model(ID, ['tenant_id', 'order_id'])),
      manifest(model(ID, ['tenant_id', 'order_id'])),
      declared,
      declared,
      testInventory([
        test(
          'test.old_dir.p2025',
          'logical.orders.p2025',
          ID,
          ['tenant_id', 'order_id'],
          ['p_2025'],
        ),
        test(
          'test.old_dir.p2026',
          'logical.orders.p2026',
          ID,
          ['tenant_id', 'order_id'],
          ['p_2026'],
          { equivalenceKey: 'eq.orders.p2026' },
        ),
      ]),
      testInventory([
        test(
          'test.new_dir.p2025_renamed',
          'logical.orders.p2025',
          ID,
          ['order_id', 'tenant_id'],
          ['p_2025'],
        ),
        test(
          'test.replacement.p2026',
          'logical.orders.p2026_v2',
          ID,
          ['tenant_id', 'order_id'],
          ['p_2026'],
          { equivalenceKey: 'eq.orders.p2026' },
        ),
      ]),
    );
    expect(result.conclusive).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('treats reordered and repeated composite key columns as the same effective key set', () => {
    const declared = partitions([partition(ID, 'p_2025')]);
    const result = compare(
      manifest(model(ID, ['tenant_id', 'order_id'])),
      manifest(model(ID, ['order_id', 'tenant_id', 'tenant_id'])),
      declared,
      declared,
      testInventory([
        test('test.orders.key', 'logical.orders.key', ID, ['order_id', 'tenant_id'], ['p_2025']),
      ]),
      testInventory([
        test('test.orders.key', 'logical.orders.key', ID, ['tenant_id', 'order_id'], ['p_2025']),
      ]),
    );
    expect(result.conclusive).toBe(true);
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports incomplete partition inventory as inconclusive with no loss findings', () => {
    const result = compare(
      manifest(model(ID, ['tenant_id', 'order_id'])),
      manifest(model(ID, ['tenant_id', 'order_id'])),
      partitions([partition(ID, 'p_2025')], true),
      partitions([partition(ID, 'p_2025')], false),
      testInventory([
        test('test.orders.key', 'logical.orders.key', ID, ['tenant_id', 'order_id'], ['p_2025']),
      ]),
      testInventory([]),
    );
    expect(result.conclusive).toBe(false);
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([{ code: 'incomplete-partition-inventory', side: 'head' }]);
  });

  it('detects a newly disabled test and rejects disabled replacements', () => {
    const declared = partitions([partition(ID, 'p_2025'), partition(ID, 'p_2026')]);
    const result = compare(
      manifest(model(ID, ['tenant_id', 'order_id'])),
      manifest(model(ID, ['tenant_id', 'order_id'])),
      declared,
      declared,
      testInventory([
        test(
          'test.orders.p2025',
          'logical.orders.p2025',
          ID,
          ['tenant_id', 'order_id'],
          ['p_2025'],
        ),
        test(
          'test.orders.p2026',
          'logical.orders.p2026',
          ID,
          ['tenant_id', 'order_id'],
          ['p_2026'],
          { equivalenceKey: 'eq.orders.p2026' },
        ),
      ]),
      testInventory([
        test(
          'test.orders.p2025',
          'logical.orders.p2025',
          ID,
          ['tenant_id', 'order_id'],
          ['p_2025'],
          { enabled: false },
        ),
        test(
          'test.orders.p2026_repl',
          'logical.orders.p2026_repl',
          ID,
          ['tenant_id', 'order_id'],
          ['p_2026'],
          { enabled: false, equivalenceKey: 'eq.orders.p2026' },
        ),
      ]),
    );
    expect(result.conclusive).toBe(true);
    expect(result.findings).toEqual([
      {
        modelId: ID,
        baseColumns: ['order_id', 'tenant_id'],
        headColumns: ['order_id', 'tenant_id'],
        partitionId: 'p_2025',
        baseLogicalTestIds: ['logical.orders.p2025'],
        baseTestIds: ['test.orders.p2025'],
        disabledInHeadLogicalTestIds: ['logical.orders.p2025'],
        code: 'partition-key-coverage-lost',
        evidenceLevel: 'model_inferred',
      },
      {
        modelId: ID,
        baseColumns: ['order_id', 'tenant_id'],
        headColumns: ['order_id', 'tenant_id'],
        partitionId: 'p_2026',
        baseLogicalTestIds: ['logical.orders.p2026'],
        baseTestIds: ['test.orders.p2026'],
        disabledInHeadLogicalTestIds: [],
        code: 'partition-key-coverage-lost',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores non-incremental models, wrong-model tests, and per-column unique tests', () => {
    const viewId = 'model.shop.orders_view';
    const declared = partitions([partition(ID, 'p_2025'), partition(viewId, 'p_2025')]);
    const result = compare(
      manifest(model(ID, ['a', 'b']), model(viewId, ['a', 'b'], { materialized: 'view' })),
      manifest(model(ID, ['a', 'b']), model(viewId, ['a', 'b'], { materialized: 'view' })),
      declared,
      declared,
      testInventory([
        test('test.orders.ab', 'logical.orders.ab', ID, ['a', 'b'], ['p_2025']),
        test('test.view.ab', 'logical.view.ab', viewId, ['a', 'b'], ['p_2025']),
      ]),
      testInventory([
        test('test.orders.a', 'logical.orders.a', ID, ['a'], ['p_2025'], { kind: 'unique' }),
        test('test.orders.b', 'logical.orders.b', ID, ['b'], ['p_2025'], { kind: 'unique' }),
        test('test.other.ab', 'logical.other.ab', OTHER_ID, ['a', 'b'], ['p_2025']),
      ]),
    );
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.modelId).toBe(ID);
    expect(result.findings[0]?.partitionId).toBe('p_2025');
  });

  it('reports unresolved tests, undeclared partitions, and expression keys as diagnostics without false loss findings', () => {
    const declared = partitions([partition(ID, 'p_2025')]);
    const exprId = 'model.shop.expr';
    const unresolvedResult = compare(
      manifest(model(ID, ['a', 'b']), model(exprId, ['a', 'b'])),
      manifest(model(ID, ['a', 'b']), model(exprId, ['a', 'concat(b)'])),
      declared,
      declared,
      testInventory([test('test.orders.ab', 'logical.orders.ab', ID, ['a', 'b'], ['p_2025'])]),
      testInventory([
        test('test.orders.unknown', 'logical.orders.unknown', ID, null, null, { resolved: false }),
        test('test.orders.extra', 'logical.orders.extra', ID, ['a', 'b'], ['p_undeclared']),
      ]),
    );
    expect(unresolvedResult.conclusive).toBe(false);
    expect(unresolvedResult.findings).toEqual([]);
    expect(unresolvedResult.diagnostics).toContainEqual({
      code: 'unsupported-key-expression',
      modelId: exprId,
      side: 'head',
    });
    expect(unresolvedResult.diagnostics).toContainEqual({
      code: 'unresolved-test',
      modelId: ID,
      testId: 'test.orders.unknown',
      logicalTestId: 'logical.orders.unknown',
      side: 'head',
    });
    expect(unresolvedResult.diagnostics).toContainEqual({
      code: 'undeclared-partition',
      modelId: ID,
      testId: 'test.orders.extra',
      logicalTestId: 'logical.orders.extra',
      partitionId: 'p_undeclared',
      side: 'head',
    });
  });

  it('rejects malformed, duplicate, and oversized inputs', () => {
    const declared = partitions([partition(ID, 'p_2025')]);
    const okManifest = manifest(model(ID, ['a', 'b']));
    const okTests = testInventory([]);

    // Resolved test with null partition membership
    expect(() =>
      compare(
        okManifest,
        okManifest,
        declared,
        declared,
        testInventory([test('test.a', 'logical.a', ID, ['a', 'b'], null, { resolved: true })]),
        okTests,
      ),
    ).toThrow('invalid dbt filtered key coverage input');

    // Duplicate logical test identity
    expect(() =>
      compare(
        okManifest,
        okManifest,
        declared,
        declared,
        testInventory([
          test('test.a', 'logical.same', ID, ['a', 'b'], ['p_2025']),
          test('test.b', 'logical.same', ID, ['a', 'b'], ['p_2025']),
        ]),
        okTests,
      ),
    ).toThrow('invalid dbt filtered key coverage input');

    // Duplicate declared partition for the same model
    expect(() =>
      compare(
        okManifest,
        okManifest,
        partitions([partition(ID, 'p_2025'), partition(ID, 'p_2025')]),
        declared,
        okTests,
        okTests,
      ),
    ).toThrow('invalid dbt filtered key coverage input');

    // Oversized model manifest
    expect(() =>
      compare(
        manifest(...Array.from({ length: 5001 }, (_, i) => model(`model.shop.m${i}`, ['a']))),
        manifest(),
        partitions([]),
        partitions([]),
        okTests,
        okTests,
      ),
    ).toThrow('invalid dbt filtered key coverage input');
  });

  it('returns deterministic ordering regardless of input order', () => {
    const declaredA = partitions([
      partition(OTHER_ID, 'p_2'),
      partition(ID, 'p_b'),
      partition(ID, 'p_a'),
    ]);
    const declaredB = partitions([
      partition(ID, 'p_a'),
      partition(ID, 'p_b'),
      partition(OTHER_ID, 'p_2'),
    ]);
    const mA = manifest(model(OTHER_ID, ['x', 'y']), model(ID, ['b', 'a']));
    const mB = manifest(model(ID, ['a', 'b']), model(OTHER_ID, ['y', 'x']));
    const tA = testInventory([
      test('test.z', 'logical.z', OTHER_ID, ['x', 'y'], ['p_2']),
      test('test.b', 'logical.b', ID, ['a', 'b'], ['p_b']),
      test('test.a', 'logical.a', ID, ['b', 'a'], ['p_a']),
    ]);
    const tB = testInventory([
      test('test.a', 'logical.a', ID, ['a', 'b'], ['p_a']),
      test('test.b', 'logical.b', ID, ['b', 'a'], ['p_b']),
      test('test.z', 'logical.z', OTHER_ID, ['y', 'x'], ['p_2']),
    ]);
    const first = compare(mA, mA, declaredA, declaredA, tA, testInventory([]));
    const second = compare(mB, mB, declaredB, declaredB, tB, testInventory([]));
    expect(first).toEqual(second);
    expect(first.findings.map((f) => `${f.modelId}:${f.partitionId}`)).toEqual([
      `${OTHER_ID}:p_2`,
      `${ID}:p_a`,
      `${ID}:p_b`,
    ]);
  });
});
