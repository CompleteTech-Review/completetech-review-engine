import { describe, expect, it } from 'vitest';
import { projectDbtModelSourceDelta } from '../src/dbt-source-delta.js';

const model = (unique_id: string, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});
const source = (unique_id: string) => ({ unique_id });
const manifest = (nodes: unknown[], sources: unknown[]) => ({ nodes, sources });
const project = (
  before: ReturnType<typeof manifest>,
  after: ReturnType<typeof manifest>,
  modelIds: string[],
) => projectDbtModelSourceDelta({ before, after, modelIds } as never);

describe('dbt model source delta projection', () => {
  it('compares unique reachable sources across a diamond and keeps inferred evidence', () => {
    const before = manifest(
      [
        model('model.pkg.root', ['model.pkg.left', 'model.pkg.right']),
        model('model.pkg.left', ['model.pkg.join']),
        model('model.pkg.right', ['model.pkg.join']),
        model('model.pkg.join', ['source.pkg.old']),
      ],
      [source('source.pkg.old')],
    );
    const after = manifest(
      [
        model('model.pkg.root', ['model.pkg.left', 'model.pkg.right']),
        model('model.pkg.left', ['model.pkg.join']),
        model('model.pkg.right', ['model.pkg.join']),
        model('model.pkg.join', ['source.pkg.new']),
      ],
      [source('source.pkg.new')],
    );
    const result = project(before, after, ['model.pkg.root']);
    expect(result.models[0]?.added.map((change) => change.source_id)).toEqual(['source.pkg.new']);
    expect(result.models[0]?.removed.map((change) => change.source_id)).toEqual(['source.pkg.old']);
    expect(result.models[0]?.added[0]?.node_ids).toEqual([
      'model.pkg.root',
      'model.pkg.left',
      'model.pkg.join',
      'source.pkg.new',
    ]);
    expect(result.models[0]?.evidenceLevel).toBe('model_inferred');
    expect(result.diagnostics).toEqual([]);
  });

  it('detects an indirectly introduced source', () => {
    const before = manifest(
      [model('model.pkg.root', ['model.pkg.stage']), model('model.pkg.stage')],
      [],
    );
    const after = manifest(
      [model('model.pkg.root', ['model.pkg.stage']), model('model.pkg.stage', ['source.pkg.raw'])],
      [source('source.pkg.raw')],
    );
    expect(project(before, after, ['model.pkg.root']).models[0]?.added).toEqual([
      expect.objectContaining({
        source_id: 'source.pkg.raw',
        node_ids: ['model.pkg.root', 'model.pkg.stage', 'source.pkg.raw'],
      }),
    ]);
  });

  it('does not report a change when the same source is rerouted', () => {
    const before = manifest(
      [model('model.pkg.root', ['model.pkg.left']), model('model.pkg.left', ['source.pkg.s'])],
      [source('source.pkg.s')],
    );
    const after = manifest(
      [model('model.pkg.root', ['model.pkg.right']), model('model.pkg.right', ['source.pkg.s'])],
      [source('source.pkg.s')],
    );
    const result = project(before, after, ['model.pkg.root']);
    expect(result.models[0]?.added).toEqual([]);
    expect(result.models[0]?.removed).toEqual([]);
  });

  it('preserves uncertainty and does not assert a removal when a dependency is missing', () => {
    const before = manifest(
      [model('model.pkg.root', ['source.pkg.old'])],
      [source('source.pkg.old')],
    );
    const after = manifest([model('model.pkg.root', ['model.pkg.absent'])], []);
    const result = project(before, after, ['model.pkg.root']);
    expect(result.models[0]?.added).toEqual([]);
    expect(result.models[0]?.removed).toEqual([]);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        side: 'after',
        code: 'unresolved-node',
        model_id: 'model.pkg.root',
      }),
    ]);
  });

  it('keeps unrelated models complete when another requested model is uncertain', () => {
    const before = manifest(
      [
        model('model.pkg.uncertain', ['source.pkg.old']),
        model('model.pkg.complete', ['source.pkg.same']),
      ],
      [source('source.pkg.old'), source('source.pkg.same')],
    );
    const after = manifest(
      [
        model('model.pkg.uncertain', ['model.pkg.missing']),
        model('model.pkg.complete', ['source.pkg.same']),
      ],
      [source('source.pkg.same')],
    );
    const result = project(before, after, ['model.pkg.uncertain', 'model.pkg.complete']);
    expect(result.models.find((entry) => entry.model_id === 'model.pkg.complete')).toMatchObject({
      added: [],
      removed: [],
    });
    expect(result.diagnostics).toHaveLength(1);
  });

  it('keeps a later model complete when an earlier model exhausts its traversal budget', () => {
    const branches = Array.from({ length: 3000 }, (_, i) => `model.pkg.branch-${i}`);
    const sharedSources = ['source.pkg.one', 'source.pkg.two', 'source.pkg.three'];
    const largeGraph = [
      model('model.pkg.expensive', branches),
      ...branches.map((id) => model(id, sharedSources)),
    ];
    const before = manifest(
      [...largeGraph, model('model.pkg.later')],
      sharedSources.map(source).concat(source('source.pkg.added')),
    );
    const after = manifest(
      [...largeGraph, model('model.pkg.later', ['source.pkg.added'])],
      sharedSources.map(source).concat(source('source.pkg.added')),
    );

    const result = project(before, after, ['model.pkg.expensive', 'model.pkg.later']);

    expect(
      result.diagnostics.filter((diagnostic) => diagnostic.model_id === 'model.pkg.expensive'),
    ).toEqual([
      expect.objectContaining({ side: 'before', code: 'traversal-limit' }),
      expect.objectContaining({ side: 'after', code: 'traversal-limit' }),
    ]);
    expect(result.diagnostics.some((diagnostic) => diagnostic.model_id === 'model.pkg.later')).toBe(
      false,
    );
    expect(result.models.find((entry) => entry.model_id === 'model.pkg.later')?.added).toEqual([
      expect.objectContaining({ source_id: 'source.pkg.added' }),
    ]);
  });
});
