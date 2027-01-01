import { describe, expect, it } from 'vitest';
import { projectDbtDownstreamExposures } from '../src/dbt-downstream-exposures.js';

const model = (unique_id: string, nodes?: string[], enabled = true) => ({
  unique_id,
  resource_type: 'model',
  enabled,
  ...(nodes === undefined ? {} : { depends_on: { nodes } }),
});
const source = (unique_id: string) => ({ unique_id });
const exposure = (unique_id: string, nodes: string[]) => ({ unique_id, depends_on: { nodes } });
const project = (
  nodes: unknown[],
  sources: unknown[],
  exposures: unknown[],
  changedSourceIds: string[],
) => projectDbtDownstreamExposures({ nodes, sources, exposures, changedSourceIds } as never);

describe('dbt downstream exposure projection', () => {
  it('preserves exposure and changed source IDs through a shared model', () => {
    const result = project(
      [model('model.pkg.shared', ['source.pkg.changed'])],
      [source('source.pkg.changed')],
      [
        exposure('exposure.pkg.a', ['model.pkg.shared']),
        exposure('exposure.pkg.b', ['model.pkg.shared']),
      ],
      ['source.pkg.changed'],
    );
    expect(result.paths.map((path) => [path.exposure_id, path.source_id, path.node_ids])).toEqual([
      [
        'exposure.pkg.a',
        'source.pkg.changed',
        ['exposure.pkg.a', 'model.pkg.shared', 'source.pkg.changed'],
      ],
      [
        'exposure.pkg.b',
        'source.pkg.changed',
        ['exposure.pkg.b', 'model.pkg.shared', 'source.pkg.changed'],
      ],
    ]);
    expect(result.paths.every((path) => path.evidenceLevel === 'model_inferred')).toBe(true);
    expect(result.complete).toBe(true);
  });

  it('chooses the same lexicographically first witness for equivalent diamond routes', () => {
    const nodes = [
      model('model.pkg.root', ['model.pkg.z', 'model.pkg.a']),
      model('model.pkg.z', ['source.pkg.changed']),
      model('model.pkg.a', ['source.pkg.changed']),
    ];
    const args = [
      nodes,
      [source('source.pkg.changed')],
      [exposure('exposure.pkg.dashboard', ['model.pkg.root'])],
      ['source.pkg.changed'],
    ];
    expect(project(...args).paths[0]?.node_ids).toEqual([
      'exposure.pkg.dashboard',
      'model.pkg.root',
      'model.pkg.a',
      'source.pkg.changed',
    ]);
    expect(
      project([...nodes].reverse(), [...args[1]].reverse(), [...args[2]].reverse(), [...args[3]])
        .paths,
    ).toEqual(project(...args).paths);
  });

  it('ignores unrelated changed sources and exposures', () => {
    const result = project(
      [model('model.pkg.used', ['source.pkg.used'])],
      [source('source.pkg.used'), source('source.pkg.other')],
      [exposure('exposure.pkg.dashboard', ['model.pkg.used'])],
      ['source.pkg.other'],
    );
    expect(result.paths).toEqual([]);
  });

  it('marks missing, disabled, unresolved, cyclic and incomplete branches as incomplete', () => {
    const result = project(
      [
        model('model.pkg.disabled', ['source.pkg.changed'], false),
        model('model.pkg.cycle', ['model.pkg.cycle']),
        model('model.pkg.unknown'),
      ],
      [source('source.pkg.changed')],
      [
        exposure('exposure.pkg.dashboard', [
          'model.pkg.disabled',
          'model.pkg.cycle',
          'model.pkg.unknown',
          'model.pkg.absent',
        ]),
      ],
      ['source.pkg.changed'],
    );
    expect(result.diagnostics.map((d) => d.code).sort()).toEqual([
      'cycle',
      'disabled-node',
      'incomplete-input',
      'unresolved-node',
    ]);
    expect(result.complete).toBe(false);
    expect(result.paths).toEqual([]);
  });

  it('rejects invalid explicit source IDs and bounds manifest records', () => {
    expect(() => project([], [], [], ['source.pkg.missing'])).toThrow(
      'invalid dbt downstream exposure input',
    );
    expect(() =>
      project(
        Array.from({ length: 5001 }, (_, i) => model(`model.pkg.${i}`, [])),
        [],
        [],
        [],
      ),
    ).toThrow('invalid dbt downstream exposure input');
  });

  it('caps projected relationship counts and reports incomplete output', () => {
    const result = project(
      [],
      [source('source.pkg.changed')],
      Array.from({ length: 2001 }, (_, i) =>
        exposure(`exposure.pkg.${i.toString().padStart(4, '0')}`, ['source.pkg.changed']),
      ),
      ['source.pkg.changed'],
    );
    expect(result.paths).toHaveLength(2000);
    expect(result.diagnostics).toEqual([
      { code: 'result-limit', exposure_id: 'exposure.pkg.2000' },
    ]);
    expect(result.complete).toBe(false);
  });
});
