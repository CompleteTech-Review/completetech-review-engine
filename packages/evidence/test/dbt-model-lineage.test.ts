import { describe, expect, it } from 'vitest';
import { projectDbtModelLineage } from '../src/dbt-model-lineage.js';

const model = (unique_id: string, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});
const source = (unique_id: string) => ({ unique_id });
const project = (nodes: unknown[], sources: unknown[], changedModelIds: string[]) =>
  projectDbtModelLineage({ nodes, sources, changedModelIds } as never);

describe('dbt model lineage projection', () => {
  it('projects all source routes through a diamond and keeps model_inferred evidence', () => {
    const r = project(
      [
        model('model.pkg.root', ['model.pkg.left', 'model.pkg.right']),
        model('model.pkg.left', ['model.pkg.join']),
        model('model.pkg.right', ['model.pkg.join']),
        model('model.pkg.join', ['source.pkg.raw']),
      ],
      [source('source.pkg.raw')],
      ['model.pkg.root'],
    );
    expect(r.paths.map((p) => p.node_ids)).toEqual([
      ['model.pkg.root', 'model.pkg.left', 'model.pkg.join', 'source.pkg.raw'],
      ['model.pkg.root', 'model.pkg.right', 'model.pkg.join', 'source.pkg.raw'],
    ]);
    expect(r.paths.every((p) => p.evidenceLevel === 'model_inferred')).toBe(true);
    expect(r.diagnostics).toEqual([]);
  });
  it('uses unique IDs when model names repeat in different packages', () => {
    const r = project(
      [model('model.alpha.orders'), model('model.beta.orders', ['source.beta.orders'])],
      [source('source.alpha.orders'), source('source.beta.orders')],
      ['model.beta.orders'],
    );
    expect(r.paths.map((p) => p.source_id)).toEqual(['source.beta.orders']);
  });
  it('distinguishes an unresolved source reference from missing dependency input and empty dependencies', () => {
    const r = project(
      [
        model('model.pkg.missing', ['source.pkg.absent']),
        { unique_id: 'model.pkg.unknown', resource_type: 'model' },
        model('model.pkg.empty'),
      ],
      [],
      ['model.pkg.missing', 'model.pkg.unknown', 'model.pkg.empty'],
    );
    expect(r.diagnostics.map((d) => d.code)).toEqual(['unresolved-node', 'incomplete-input']);
    expect(r.paths).toEqual([]);
  });
  it('reports cycles while returning source paths reachable outside the cycle', () => {
    const r = project(
      [
        model('model.pkg.a', ['model.pkg.b', 'source.pkg.s']),
        model('model.pkg.b', ['model.pkg.a']),
      ],
      [source('source.pkg.s')],
      ['model.pkg.a'],
    );
    expect(r.diagnostics.map((d) => d.code)).toEqual(['cycle']);
    expect(r.paths.map((p) => p.source_id)).toEqual(['source.pkg.s']);
  });
  it('rejects malformed, duplicate and oversized inputs', () => {
    expect(() =>
      project([model('model.pkg.a'), model('model.pkg.a')], [], ['model.pkg.a']),
    ).toThrow('invalid dbt manifest input');
    expect(() => project([model('model.pkg.a', ['bad id'])], [], ['model.pkg.a'])).toThrow(
      'invalid dbt manifest input',
    );
    expect(() =>
      project(
        Array.from({ length: 5001 }, (_, i) => model(`model.pkg.${i}`)),
        [],
        [],
      ),
    ).toThrow('invalid dbt manifest input');
  });
  it('bounds traversal and does not expose SQL or row data', () => {
    const nodes = Array.from({ length: 15 }, (_, level) =>
      Array.from({ length: level === 0 ? 1 : 2 }, (_, index) => {
        const id = `model.pkg.${level}.${index}`;
        const next =
          level === 14
            ? ['source.pkg.secret']
            : [`model.pkg.${level + 1}.0`, `model.pkg.${level + 1}.1`];
        return model(id, next);
      }),
    ).flat();
    const r = project(nodes, [source('source.pkg.secret')], ['model.pkg.0.0']);
    expect(r.diagnostics.some((d) => d.code === 'traversal-limit')).toBe(true);
    expect(JSON.stringify(r)).not.toMatch(/select|row data/i);
  });
  it('walks a chain near the record cap without using the JavaScript call stack', () => {
    const count = 4999;
    const nodes = Array.from({ length: count }, (_, index) =>
      model(
        `model.pkg.chain-${index}`,
        index === count - 1 ? ['source.pkg.end'] : [`model.pkg.chain-${index + 1}`],
      ),
    );
    const r = project(nodes, [source('source.pkg.end')], ['model.pkg.chain-0']);
    expect(r.paths).toHaveLength(1);
    expect(r.paths[0]?.node_ids).toHaveLength(count + 1);
    expect(r.paths[0]?.source_id).toBe('source.pkg.end');
    expect(r.diagnostics).toEqual([]);
  });
});
