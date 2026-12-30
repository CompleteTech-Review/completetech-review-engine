import { describe, expect, it } from 'vitest';
import { compareDbtSourceReachability } from '../src/dbt-source-reachability.js';

const model = (unique_id: string, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});
const source = (unique_id: string) => ({ unique_id });
const compare = (base: unknown, head: unknown) =>
  compareDbtSourceReachability({ base: base as never, head: head as never });
const manifest = (nodes: unknown[], sources: unknown[]) => ({ nodes, sources });

describe('dbt source reachability comparison', () => {
  it('finds a newly reachable source through a changed intermediate model in a diamond', () => {
    const base = manifest(
      [
        model('model.pkg.root', ['model.pkg.left', 'model.pkg.right']),
        model('model.pkg.left', ['model.pkg.join']),
        model('model.pkg.right', ['model.pkg.join']),
        model('model.pkg.join', ['source.pkg.old']),
      ],
      [source('source.pkg.old'), source('source.pkg.new')],
    );
    const head = manifest(
      [
        model('model.pkg.root', ['model.pkg.left', 'model.pkg.right']),
        model('model.pkg.left', ['model.pkg.join']),
        model('model.pkg.right', ['model.pkg.join']),
        model('model.pkg.join', ['source.pkg.old', 'source.pkg.new']),
      ],
      [source('source.pkg.old'), source('source.pkg.new')],
    );
    const result = compare(base, head);
    expect(result.addedRelationships).toEqual([
      {
        model_id: 'model.pkg.join',
        source_id: 'source.pkg.new',
        node_ids: ['model.pkg.join', 'source.pkg.new'],
        evidenceLevel: 'model_inferred',
      },
      {
        model_id: 'model.pkg.left',
        source_id: 'source.pkg.new',
        node_ids: ['model.pkg.left', 'model.pkg.join', 'source.pkg.new'],
        evidenceLevel: 'model_inferred',
      },
      {
        model_id: 'model.pkg.right',
        source_id: 'source.pkg.new',
        node_ids: ['model.pkg.right', 'model.pkg.join', 'source.pkg.new'],
        evidenceLevel: 'model_inferred',
      },
      {
        model_id: 'model.pkg.root',
        source_id: 'source.pkg.new',
        node_ids: ['model.pkg.root', 'model.pkg.left', 'model.pkg.join', 'source.pkg.new'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('uses a deterministic head witness and does not duplicate an existing relationship reached by another path', () => {
    const base = manifest(
      [model('model.pkg.root', ['model.pkg.left']), model('model.pkg.left', ['source.pkg.s'])],
      [source('source.pkg.s')],
    );
    const head = manifest(
      [
        model('model.pkg.root', ['model.pkg.right', 'model.pkg.left']),
        model('model.pkg.left', ['source.pkg.s']),
        model('model.pkg.right', ['source.pkg.s']),
      ],
      [source('source.pkg.s')],
    );
    expect(compare(base, head).addedRelationships).toEqual([]);
    const witness = compare(
      manifest([model('model.pkg.root', [])], [source('source.pkg.s')]),
      head,
    ).addedRelationships.find((entry) => entry.model_id === 'model.pkg.root');
    expect(witness?.node_ids).toEqual(['model.pkg.root', 'model.pkg.left', 'source.pkg.s']);
  });

  it('separates source declaration changes and ignores unrelated new models', () => {
    const result = compare(
      manifest([model('model.pkg.keep', ['source.pkg.same'])], [source('source.pkg.same')]),
      manifest(
        [
          model('model.pkg.keep', ['source.pkg.same']),
          model('model.pkg.new', ['source.pkg.added']),
        ],
        [source('source.pkg.same'), source('source.pkg.added')],
      ),
    );
    expect(result.addedRelationships).toEqual([]);
    expect(result.sourceDeclarationChanges).toEqual({ added: ['source.pkg.added'], removed: [] });
  });

  it('reports redirected intermediate dependencies as newly reachable relationships', () => {
    const result = compare(
      manifest(
        [model('model.pkg.root', ['model.pkg.mid']), model('model.pkg.mid', ['source.pkg.a'])],
        [source('source.pkg.a'), source('source.pkg.b')],
      ),
      manifest(
        [model('model.pkg.root', ['model.pkg.mid']), model('model.pkg.mid', ['source.pkg.b'])],
        [source('source.pkg.a'), source('source.pkg.b')],
      ),
    );
    expect(
      result.addedRelationships.map(({ model_id, source_id }) => [model_id, source_id]),
    ).toEqual([
      ['model.pkg.mid', 'source.pkg.b'],
      ['model.pkg.root', 'source.pkg.b'],
    ]);
  });

  it('marks incomplete inventories uncertain and rejects invalid dependency inventories', () => {
    const result = compare(
      manifest([{ unique_id: 'model.pkg.keep', resource_type: 'model' }], [source('source.pkg.s')]),
      manifest([model('model.pkg.keep', ['source.pkg.s'])], [source('source.pkg.s')]),
    );
    expect(result.addedRelationships).toEqual([]);
    expect(result.diagnostics).toContainEqual({
      side: 'base',
      code: 'incomplete-input',
      model_id: 'model.pkg.keep',
      node_id: 'model.pkg.keep',
    });
    expect(() =>
      compare(
        manifest([model('model.pkg.keep', ['bad id'])], []),
        manifest([model('model.pkg.keep')], []),
      ),
    ).toThrow('invalid dbt manifest input');
  });
});
