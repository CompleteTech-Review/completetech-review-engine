import { describe, expect, it } from 'vitest';
import { compareDbtClassifiedTestStorage } from '../src/dbt-classified-test-storage.js';

const model = (unique_id: string, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});
const test = (
  unique_id: string,
  nodes: string[],
  state: 'enabled' | 'disabled' | 'unavailable' = 'disabled',
  enabled = true,
) => ({
  unique_id,
  resource_type: 'test',
  enabled,
  depends_on: { nodes },
  failureStorage: state === 'enabled' ? { state, identity: 'schema.test_failures' } : { state },
});
const manifest = (nodes: unknown[], sources: unknown[] = []) => ({ nodes, sources });
const compare = (base: unknown, head: unknown, classifiedIds: string[]) =>
  compareDbtClassifiedTestStorage({ base: base as never, head: head as never, classifiedIds });

describe('dbt classified test failure storage', () => {
  it('reports indirect classified dependencies with the deterministic path on a storage transition', () => {
    const base = manifest([
      model('model.p.classified'),
      model('model.p.mid', ['model.p.classified']),
      test('test.p.t', ['model.p.mid']),
    ]);
    const head = manifest([
      model('model.p.classified'),
      model('model.p.mid', ['model.p.classified']),
      test('test.p.t', ['model.p.mid'], 'enabled'),
    ]);
    expect(compare(base, head, ['model.p.classified']).findings).toEqual([
      {
        test_id: 'test.p.t',
        classified_dependency_id: 'model.p.classified',
        node_ids: ['test.p.t', 'model.p.mid', 'model.p.classified'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports a classified source through a test dependency and selects the lexicographically first path', () => {
    const nodes = [
      model('model.p.a', ['source.p.raw.orders']),
      model('model.p.b', ['source.p.raw.orders']),
      test('test.p.t', ['model.p.b', 'model.p.a']),
    ];
    const result = compare(
      manifest(
        nodes.map((n) =>
          n.resource_type === 'test' ? test(n.unique_id, ['model.p.b', 'model.p.a']) : n,
        ),
      ),
      manifest(
        nodes.map((n) =>
          n.resource_type === 'test' ? test(n.unique_id, ['model.p.b', 'model.p.a'], 'enabled') : n,
        ),
        [{ unique_id: 'source.p.raw.orders' }],
      ),
      ['source.p.raw.orders'],
    );
    expect(result.findings[0]?.node_ids).toEqual(['test.p.t', 'model.p.a', 'source.p.raw.orders']);
  });

  it('omits unchanged enabled storage, unclassified tests and disabled tests', () => {
    const result = compare(
      manifest([
        model('model.p.c'),
        test('test.p.same', ['model.p.c'], 'enabled'),
        test('test.p.off', ['model.p.c']),
      ]),
      manifest([
        model('model.p.c'),
        test('test.p.same', ['model.p.c'], 'enabled'),
        test('test.p.off', ['model.p.c'], 'enabled', false),
        test('test.p.other', ['model.p.c'], 'enabled'),
      ]),
      ['model.p.c'],
    );
    expect(result.findings).toEqual([]);
  });

  it('keeps unavailable settings and graph uncertainty visible without findings', () => {
    const result = compare(
      manifest([model('model.p.c'), test('test.p.t', ['model.p.c'], 'unavailable')]),
      manifest([model('model.p.c'), test('test.p.t', ['model.p.c'], 'enabled')]),
      ['model.p.c'],
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toContainEqual({
      side: 'base',
      code: 'incomplete-input',
      model_id: 'test.p.t',
      node_id: 'test.p.t',
    });
    const cycle = compare(
      manifest([model('model.p.c'), test('test.p.t', ['model.p.mid'])]),
      manifest([
        model('model.p.c'),
        model('model.p.mid', ['model.p.mid']),
        test('test.p.t', ['model.p.mid'], 'enabled'),
      ]),
      ['model.p.c'],
    );
    expect(cycle.diagnostics).toContainEqual(
      expect.objectContaining({ side: 'head', code: 'cycle' }),
    );
    expect(cycle.findings).toEqual([]);
  });
});
