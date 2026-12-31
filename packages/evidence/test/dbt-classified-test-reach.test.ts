import { describe, expect, it } from 'vitest';
import { compareDbtClassifiedTestReach } from '../src/dbt-classified-test-reach.js';

const model = (unique_id: string, nodes: string[], name = unique_id) => ({
  unique_id,
  resource_type: 'model',
  name,
  depends_on: { nodes },
});
const test = (unique_id: string, nodes: string[]) => ({
  unique_id,
  resource_type: 'test',
  depends_on: { nodes },
});
const snapshot = (nodes: unknown[], inventoryComplete = true) => ({
  inventoryComplete,
  nodes,
  sources: [],
});
const compare = (before: unknown, after: unknown, classifiedModelIds = ['model.pkg.classified']) =>
  compareDbtClassifiedTestReach({
    before: before as never,
    after: after as never,
    classifiedModelIds,
  });

describe('dbt classified model test reachability', () => {
  it('preserves indirect reachability through a diamond when one route remains', () => {
    const before = snapshot([
      model('model.pkg.classified', []),
      model('model.pkg.left', ['model.pkg.classified']),
      model('model.pkg.right', ['model.pkg.classified']),
      model('model.pkg.downstream', ['model.pkg.left', 'model.pkg.right']),
      test('test.pkg.downstream', ['model.pkg.downstream']),
    ]);
    const after = snapshot([
      model('model.pkg.classified', []),
      model('model.pkg.left', []),
      model('model.pkg.right', ['model.pkg.classified']),
      model('model.pkg.downstream', ['model.pkg.left', 'model.pkg.right']),
      test('test.pkg.downstream', ['model.pkg.downstream']),
    ]);
    expect(compare(before, after).losses).toEqual([]);
  });

  it('reports a surviving downstream test after its model is fully detached', () => {
    const before = snapshot([
      model('model.pkg.classified', []),
      model('model.pkg.downstream', ['model.pkg.classified']),
      test('test.pkg.retained', ['model.pkg.downstream']),
    ]);
    const after = snapshot([
      model('model.pkg.classified', []),
      model('model.pkg.downstream', []),
      test('test.pkg.retained', ['model.pkg.downstream']),
    ]);
    expect(compare(before, after).losses).toEqual([
      {
        classified_model_id: 'model.pkg.classified',
        test_id: 'test.pkg.retained',
        previous_kind: 'indirect',
        previous_dependency_path: [
          'model.pkg.classified',
          'model.pkg.downstream',
          'test.pkg.retained',
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('joins by stable IDs despite renamed display labels and selects a deterministic diamond witness', () => {
    const before = snapshot([
      model('model.pkg.classified', [], 'Old label'),
      model('model.pkg.a', ['model.pkg.classified'], 'Left'),
      model('model.pkg.b', ['model.pkg.classified'], 'Right'),
      model('model.pkg.downstream', ['model.pkg.a', 'model.pkg.b'], 'Consumer'),
      test('test.pkg.retained', ['model.pkg.downstream']),
    ]);
    const after = snapshot([
      model('model.pkg.classified', [], 'New label'),
      model('model.pkg.a', [], 'Renamed left'),
      model('model.pkg.b', [], 'Renamed right'),
      model('model.pkg.downstream', [], 'Renamed consumer'),
      test('test.pkg.retained', ['model.pkg.downstream']),
    ]);
    expect(compare(before, after).losses[0]?.previous_dependency_path).toEqual([
      'model.pkg.classified',
      'model.pkg.a',
      'model.pkg.downstream',
      'test.pkg.retained',
    ]);
  });

  it('preserves direct versus indirect classification and ignores unchanged direct tests', () => {
    const before = snapshot([
      model('model.pkg.classified', []),
      model('model.pkg.downstream', ['model.pkg.classified']),
      test('test.pkg.direct', ['model.pkg.classified']),
      test('test.pkg.indirect', ['model.pkg.downstream']),
    ]);
    const after = snapshot([
      model('model.pkg.classified', []),
      model('model.pkg.downstream', []),
      test('test.pkg.direct', ['model.pkg.classified']),
      test('test.pkg.indirect', ['model.pkg.downstream']),
    ]);
    expect(compare(before, after).losses).toMatchObject([
      { test_id: 'test.pkg.indirect', previous_kind: 'indirect' },
    ]);
  });

  it('suppresses claims when dependencies or inventory completeness are uncertain', () => {
    const before = snapshot([
      model('model.pkg.classified', []),
      model('model.pkg.downstream', ['model.pkg.classified']),
      test('test.pkg.retained', ['model.pkg.downstream']),
    ]);
    const incomplete = snapshot([
      model('model.pkg.classified', []),
      { unique_id: 'model.pkg.downstream', resource_type: 'model' },
      test('test.pkg.retained', ['model.pkg.downstream']),
    ]);
    expect(compare(before, incomplete).losses).toEqual([]);
    expect(compare(before, incomplete).diagnostics).toContainEqual(
      expect.objectContaining({ side: 'after', code: 'incomplete-input' }),
    );
    const unresolved = snapshot([
      model('model.pkg.classified', []),
      model('model.pkg.downstream', ['model.pkg.missing']),
      test('test.pkg.retained', ['model.pkg.downstream']),
    ]);
    expect(compare(before, unresolved).losses).toEqual([]);
    expect(compare(before, unresolved).diagnostics).toContainEqual(
      expect.objectContaining({ side: 'after', code: 'unresolved-node' }),
    );
    expect(compare(before, { ...before, inventoryComplete: false }).losses).toEqual([]);
  });

  it('handles cycles and does not depend on display names', () => {
    const before = snapshot([
      model('model.pkg.classified', ['model.pkg.loop']),
      model('model.pkg.loop', ['model.pkg.classified', 'model.pkg.downstream']),
      model('model.pkg.downstream', ['model.pkg.loop']),
      test('test.pkg.retained', ['model.pkg.downstream']),
    ]);
    const after = snapshot([
      model('model.pkg.classified', []),
      model('model.pkg.loop', []),
      model('model.pkg.downstream', []),
      test('test.pkg.retained', ['model.pkg.downstream']),
    ]);
    expect(compare(before, after).losses[0]?.previous_kind).toBe('indirect');
  });

  it('stops at the graph work bound and suppresses partial losses', () => {
    const nodes: unknown[] = Array.from({ length: 500 }, (_, index) =>
      model(`model.pkg.m${index}`, index === 0 ? [] : [`model.pkg.m${index - 1}`]),
    );
    nodes.push(model('model.pkg.tail', ['model.pkg.m499']));
    nodes.push(test('test.pkg.tail', ['model.pkg.tail']));
    const inventory = snapshot(nodes);
    const classified = Array.from({ length: 500 }, (_, index) => `model.pkg.m${index}`);
    const result = compare(inventory, inventory, classified);
    expect(result.losses).toEqual([]);
    expect(result.diagnostics).toContainEqual({ side: 'after', code: 'traversal-limit' });
  });
});
