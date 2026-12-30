import { describe, expect, it } from 'vitest';
import { compareDbtLineageCycles } from '../src/dbt-lineage-cycles.js';

const model = (unique_id: string, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});
const seed = (unique_id: string, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'seed',
  depends_on: { nodes },
});
const source = (unique_id: string) => ({ unique_id });
const manifest = (nodes: unknown[], sources: unknown[] = []) => ({ nodes, sources });
const compare = (base: unknown, head: unknown) =>
  compareDbtLineageCycles({ base: base as never, head: head as never });

describe('dbt lineage cycle comparison', () => {
  it('detects a newly introduced self-reference and keeps model_inferred evidence', () => {
    const base = manifest([model('model.pkg.self', [])]);
    const head = manifest([model('model.pkg.self', ['model.pkg.self'])]);

    const result = compare(base, head);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.cycles).toEqual([
      {
        key: 'model.pkg.self',
        status: 'new',
        node_ids: ['model.pkg.self'],
        model_ids: ['model.pkg.self'],
        dependent_model_ids: [],
        witness: ['model.pkg.self', 'model.pkg.self'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.newCycles).toEqual(result.cycles);
    expect(result.newlyCyclicModelIds).toEqual(['model.pkg.self']);
    expect(result.dependentModelIds).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('groups equivalent observations of a shared multi-model cycle and separates downstream dependents', () => {
    const base = manifest([
      model('model.pkg.a', ['model.pkg.b']),
      model('model.pkg.b', ['model.pkg.c']),
      model('model.pkg.c', []),
      model('model.pkg.down', ['model.pkg.a']),
    ]);
    const head = manifest([
      model('model.pkg.a', ['model.pkg.b']),
      model('model.pkg.b', ['model.pkg.c']),
      model('model.pkg.c', ['model.pkg.a']),
      model('model.pkg.down', ['model.pkg.a']),
    ]);

    const result = compare(base, head);
    expect(result.cycles).toEqual([
      {
        key: 'model.pkg.a|model.pkg.b|model.pkg.c',
        status: 'new',
        node_ids: ['model.pkg.a', 'model.pkg.b', 'model.pkg.c'],
        model_ids: ['model.pkg.a', 'model.pkg.b', 'model.pkg.c'],
        dependent_model_ids: ['model.pkg.down'],
        witness: ['model.pkg.a', 'model.pkg.b', 'model.pkg.c', 'model.pkg.a'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.newlyCyclicModelIds).toEqual(['model.pkg.a', 'model.pkg.b', 'model.pkg.c']);
    expect(result.dependentModelIds).toEqual(['model.pkg.down']);
  });

  it('marks an already-cyclic group existing and does not flag a newly dependent downstream model as newly cyclic', () => {
    const base = manifest([
      model('model.pkg.a', ['model.pkg.b']),
      model('model.pkg.b', ['model.pkg.a']),
      model('model.pkg.down', []),
    ]);
    const head = manifest([
      model('model.pkg.a', ['model.pkg.b']),
      model('model.pkg.b', ['model.pkg.a']),
      model('model.pkg.down', ['model.pkg.b']),
    ]);

    const result = compare(base, head);
    expect(result.cycles).toHaveLength(1);
    expect(result.cycles[0]?.status).toBe('existing');
    expect(result.cycles[0]?.dependent_model_ids).toEqual(['model.pkg.down']);
    expect(result.newCycles).toEqual([]);
    expect(result.newlyCyclicModelIds).toEqual([]);
    expect(result.dependentModelIds).toEqual(['model.pkg.down']);
  });

  it('handles disconnected graphs and orders cycles deterministically', () => {
    const base = manifest([
      model('model.pkg.x', []),
      model('model.pkg.y', []),
      model('model.pkg.a', []),
      model('model.pkg.b', []),
    ]);
    const head = manifest([
      model('model.pkg.y', ['model.pkg.x']),
      model('model.pkg.x', ['model.pkg.y']),
      model('model.pkg.b', ['model.pkg.a']),
      model('model.pkg.a', ['model.pkg.b']),
    ]);

    const result = compare(base, head);
    expect(result.cycles.map((c) => c.key)).toEqual([
      'model.pkg.a|model.pkg.b',
      'model.pkg.x|model.pkg.y',
    ]);
    expect(result.newCycles.map((c) => c.key)).toEqual([
      'model.pkg.a|model.pkg.b',
      'model.pkg.x|model.pkg.y',
    ]);
    expect(result.newlyCyclicModelIds).toEqual([
      'model.pkg.a',
      'model.pkg.b',
      'model.pkg.x',
      'model.pkg.y',
    ]);
  });

  it('deduplicates repeated paths to the same cycle and stays invariant under input reordering', () => {
    const base = manifest([
      model('model.pkg.root', ['model.pkg.left', 'model.pkg.right']),
      model('model.pkg.left', ['model.pkg.b']),
      model('model.pkg.right', ['model.pkg.c']),
      model('model.pkg.a', ['model.pkg.b']),
      model('model.pkg.b', ['model.pkg.c']),
      model('model.pkg.c', []),
    ]);
    const headOrderOne = manifest([
      model('model.pkg.root', ['model.pkg.left', 'model.pkg.right']),
      model('model.pkg.left', ['model.pkg.b']),
      model('model.pkg.right', ['model.pkg.c']),
      model('model.pkg.a', ['model.pkg.b']),
      model('model.pkg.b', ['model.pkg.c']),
      model('model.pkg.c', ['model.pkg.a']),
    ]);
    const headOrderTwo = manifest([
      model('model.pkg.c', ['model.pkg.a']),
      model('model.pkg.right', ['model.pkg.c']),
      model('model.pkg.b', ['model.pkg.c']),
      model('model.pkg.root', ['model.pkg.right', 'model.pkg.left']),
      model('model.pkg.a', ['model.pkg.b']),
      model('model.pkg.left', ['model.pkg.b']),
    ]);

    const first = compare(base, headOrderOne);
    const second = compare(base, headOrderTwo);
    expect(first).toEqual(second);
    expect(first.cycles).toHaveLength(1);
    expect(first.cycles[0]?.dependent_model_ids).toEqual([
      'model.pkg.left',
      'model.pkg.right',
      'model.pkg.root',
    ]);
    expect(first.cycles[0]?.witness).toEqual([
      'model.pkg.a',
      'model.pkg.b',
      'model.pkg.c',
      'model.pkg.a',
    ]);
  });

  it('does not assert a new cycle when prior lineage had an unresolved parent', () => {
    const base = manifest([
      model('model.pkg.a', ['model.pkg.missing']),
      model('model.pkg.b', ['model.pkg.a']),
    ]);
    const head = manifest([
      model('model.pkg.a', ['model.pkg.b']),
      model('model.pkg.b', ['model.pkg.a']),
    ]);

    const result = compare(base, head);
    expect(result.cycles).toHaveLength(1);
    expect(result.cycles[0]?.status).toBe('uncertain');
    expect(result.newCycles).toEqual([]);
    expect(result.newlyCyclicModelIds).toEqual([]);
    expect(result.diagnostics).toContainEqual({
      side: 'base',
      code: 'unresolved-node',
      model_id: 'model.pkg.a',
      node_id: 'model.pkg.missing',
    });
  });

  it('does not assert a new cycle when prior lineage had incomplete input', () => {
    const base = manifest([
      { unique_id: 'model.pkg.a', resource_type: 'model' },
      model('model.pkg.b', ['model.pkg.a']),
    ]);
    const head = manifest([
      model('model.pkg.a', ['model.pkg.b']),
      model('model.pkg.b', ['model.pkg.a']),
    ]);

    const result = compare(base, head);
    expect(result.cycles).toHaveLength(1);
    expect(result.cycles[0]?.status).toBe('uncertain');
    expect(result.newCycles).toEqual([]);
    expect(result.newlyCyclicModelIds).toEqual([]);
    expect(result.diagnostics).toContainEqual({
      side: 'base',
      code: 'incomplete-input',
      model_id: 'model.pkg.a',
      node_id: 'model.pkg.a',
    });
  });

  it('does not assert a new cycle when prior traversal stopped at the traversal limit', () => {
    const baseNodes: unknown[] = [];
    for (let level = 0; level < 15; level++) {
      const count = level === 0 ? 1 : 2;
      for (let index = 0; index < count; index++) {
        const id = `model.pkg.${level}.${index}`;
        const next =
          level === 14
            ? ['source.pkg.raw']
            : [`model.pkg.${level + 1}.0`, `model.pkg.${level + 1}.1`];
        baseNodes.push(model(id, next));
      }
    }
    const base = manifest(baseNodes, [source('source.pkg.raw')]);
    const headNodes = baseNodes.map((node) => {
      const typed = node as { unique_id: string };
      return typed.unique_id === 'model.pkg.0.0'
        ? model('model.pkg.0.0', ['model.pkg.0.0', 'model.pkg.1.0', 'model.pkg.1.1'])
        : node;
    });
    const head = manifest(headNodes, [source('source.pkg.raw')]);

    const result = compare(base, head);
    expect(result.diagnostics.some((d) => d.side === 'base' && d.code === 'traversal-limit')).toBe(
      true,
    );
    const selfCycle = result.cycles.find((c) => c.key === 'model.pkg.0.0');
    expect(selfCycle?.status).toBe('uncertain');
    expect(result.newCycles).toEqual([]);
    expect(result.newlyCyclicModelIds).toEqual([]);
  });

  it('retains non-model node IDs inside a cycle while separating model IDs and dependent model IDs', () => {
    const base = manifest([model('model.pkg.entry', ['seed.pkg.s']), seed('seed.pkg.s', [])]);
    const head = manifest([
      model('model.pkg.entry', ['seed.pkg.s']),
      seed('seed.pkg.s', ['seed.pkg.s']),
    ]);

    const result = compare(base, head);
    expect(result.cycles).toEqual([
      {
        key: 'seed.pkg.s',
        status: 'new',
        node_ids: ['seed.pkg.s'],
        model_ids: [],
        dependent_model_ids: ['model.pkg.entry'],
        witness: ['seed.pkg.s', 'seed.pkg.s'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.newlyCyclicModelIds).toEqual([]);
    expect(result.dependentModelIds).toEqual(['model.pkg.entry']);
  });

  it('rejects invalid manifest envelopes and delegates ID validation to projectDbtModelLineage', () => {
    expect(() => compare(null, manifest([]))).toThrow('invalid dbt manifest input');
    expect(() => compare(manifest([]), { nodes: 'bad', sources: [] })).toThrow(
      'invalid dbt manifest input',
    );
    expect(() => compare(manifest([model('bad id')]), manifest([]))).toThrow(
      'invalid dbt manifest input',
    );
  });
});
