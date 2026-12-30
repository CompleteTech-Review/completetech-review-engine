import { describe, expect, it } from 'vitest';
import { compareDbtUnitTestInputs } from '../src/dbt-unit-test-inputs.js';

const model = (id: string, nodes: string[] = []) => ({
  unique_id: id,
  resource_type: 'model',
  depends_on: { nodes },
});
const source = (id: string) => ({ unique_id: id });
const unitTest = (id: string, modelId: string, given: { input: string; format?: string }[]) => ({
  unique_id: id,
  resource_type: 'unit_test',
  package_name: id.split('.')[1],
  model: modelId,
  given,
});
const snap = (nodes: object[], sources: object[], unitTests: object[]) => ({
  nodes,
  sources,
  unitTests,
});
const compare = (before: ReturnType<typeof snap>, after: ReturnType<typeof snap>) =>
  compareDbtUnitTestInputs({ before: before as never, after: after as never });

describe('dbt unit test input comparison', () => {
  it('reports a newly added direct model dependency missing from a retained fixture', () => {
    const result = compare(
      snap(
        [model('model.shop.orders')],
        [],
        [unitTest('unit_test.shop.orders_case', 'model.shop.orders', [])],
      ),
      snap(
        [model('model.shop.orders', ['model.shop.customers']), model('model.shop.customers')],
        [],
        [unitTest('unit_test.shop.orders_case', 'model.shop.orders', [])],
      ),
    );
    expect(result.findings).toEqual([
      expect.objectContaining({
        unitTestId: 'unit_test.shop.orders_case',
        dependencyId: 'model.shop.customers',
      }),
    ]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('accepts self-contained fixtures and retains multiple tests independently', () => {
    const tests = [
      unitTest('unit_test.shop.orders_a', 'model.shop.orders', [
        { input: "ref('customers')", format: 'dict' },
      ]),
      unitTest('unit_test.shop.orders_b', 'model.shop.orders', []),
    ];
    const before = snap([model('model.shop.orders')], [], tests);
    const after = snap(
      [model('model.shop.orders', ['model.shop.customers']), model('model.shop.customers')],
      [],
      tests,
    );
    const result = compare(before, after);
    expect(result.findings.map((f) => f.unitTestId)).toEqual(['unit_test.shop.orders_b']);
  });

  it('matches package-qualified model and source inputs and ignores indirect dependencies', () => {
    const before = snap(
      [
        model('model.app.orders', ['model.shared.customers']),
        model('model.shared.customers', ['source.raw.crm.customers']),
      ],
      [source('source.raw.crm.customers')],
      [unitTest('unit_test.app.orders_case', 'model.app.orders', [])],
    );
    const after = snap(
      [
        model('model.app.orders', ['model.shared.customers', 'source.raw.shop.orders']),
        model('model.shared.customers', ['source.raw.crm.customers']),
      ],
      [source('source.raw.crm.customers'), source('source.raw.shop.orders')],
      [
        unitTest('unit_test.app.orders_case', 'model.app.orders', [
          { input: "source('raw','shop','orders')", format: 'dict' },
        ]),
      ],
    );
    expect(compare(before, after).findings).toEqual([]);
  });

  it('matches renamed fixture declarations by resolved identity', () => {
    const before = snap(
      [model('model.app.m')],
      [],
      [unitTest('unit_test.app.t', 'model.app.m', [{ input: "ref('old')" }])],
    );
    const after = snap(
      [model('model.app.m', ['model.app.new']), model('model.app.new')],
      [],
      [unitTest('unit_test.app.t', 'model.app.m', [{ input: "ref('renamed')" }])],
    );
    expect(compare(before, after).findings).toEqual([]);
  });

  it('marks unsupported inputs, partial dependency snapshots, and unresolved targets uncertain', () => {
    const before = snap(
      [model('model.app.m')],
      [],
      [unitTest('unit_test.app.t', 'model.app.m', [])],
    );
    const after = snap(
      [
        { unique_id: 'model.app.m', resource_type: 'model' },
        model('model.app.dep'),
        { unique_id: 'model.app.x', resource_type: 'seed', depends_on: { nodes: [] } },
      ],
      [],
      [unitTest('unit_test.app.t', 'model.app.m', [{ input: 'this' }])],
    );
    const result = compare(before, after);
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((d) => d.code)).toContain('incomplete-input');
    const unsupported = compare(
      before,
      snap(
        [model('model.app.m', ['model.app.dep']), model('model.app.dep')],
        [],
        [unitTest('unit_test.app.t', 'model.app.m', [{ input: 'this' }])],
      ),
    );
    expect(unsupported.findings).toEqual([]);
    expect(unsupported.diagnostics.map((d) => d.code)).toContain('unsupported-input');
  });

  it('rejects duplicate IDs and is stable under input ordering', () => {
    const test = unitTest('unit_test.app.t', 'model.app.m', []);
    const a = compare(
      snap([model('model.app.m')], [], [test]),
      snap(
        [model('model.app.m', ['model.app.a', 'source.raw.s']), model('model.app.a')],
        [source('source.raw.s')],
        [test],
      ),
    );
    const b = compare(
      snap([model('model.app.m')], [], [test]),
      snap(
        [model('model.app.a'), model('model.app.m', ['source.raw.s', 'model.app.a'])],
        [source('source.raw.s')],
        [test],
      ),
    );
    expect(a).toEqual(b);
    expect(() =>
      compare(
        snap([model('model.app.m'), model('model.app.m')], [], [test]),
        snap([model('model.app.m')], [], [test]),
      ),
    ).toThrow('invalid dbt unit test input');
  });
});
