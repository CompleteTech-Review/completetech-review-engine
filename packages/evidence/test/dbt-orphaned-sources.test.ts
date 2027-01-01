import { describe, expect, it } from 'vitest';
import { compareDbtOrphanedSources } from '../src/dbt-orphaned-sources.js';

const model = (unique_id: string, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});
const source = (unique_id: string) => ({ unique_id });
const manifest = (nodes: unknown[], sources: unknown[]) => ({ nodes, sources });
const classification = (sourceId: string, classification = 'restricted') => ({
  sourceId,
  classification,
});
const compare = (
  before: ReturnType<typeof manifest>,
  after: ReturnType<typeof manifest>,
  inScopeModelIds: string[],
  classifications: ReturnType<typeof classification>[],
) => compareDbtOrphanedSources({ before, after, inScopeModelIds, classifications } as never);

describe('dbt classified source lineage regressions', () => {
  it('reports direct and indirect losses with one bounded prior witness per source', () => {
    const before = manifest(
      [
        model('model.pkg.root', ['source.pkg.direct', 'model.pkg.stage']),
        model('model.pkg.stage', ['source.pkg.indirect']),
      ],
      [source('source.pkg.direct'), source('source.pkg.indirect')],
    );
    const after = manifest(
      [model('model.pkg.root')],
      [source('source.pkg.direct'), source('source.pkg.indirect')],
    );
    const result = compare(
      before,
      after,
      ['model.pkg.root'],
      [classification('source.pkg.direct'), classification('source.pkg.indirect')],
    );
    expect(result.regressions).toEqual([
      expect.objectContaining({
        source_id: 'source.pkg.direct',
        cause: 'dependency-changed',
        prior_path: ['model.pkg.root', 'source.pkg.direct'],
        evidenceLevel: 'model_inferred',
      }),
      expect.objectContaining({
        source_id: 'source.pkg.indirect',
        cause: 'dependency-changed',
        prior_path: ['model.pkg.root', 'model.pkg.stage', 'source.pkg.indirect'],
      }),
    ]);
  });

  it('keeps a classified source when an alternate route survives', () => {
    const before = manifest(
      [
        model('model.pkg.root', ['model.pkg.left', 'model.pkg.right']),
        model('model.pkg.left', ['source.pkg.s']),
        model('model.pkg.right', ['source.pkg.s']),
      ],
      [source('source.pkg.s')],
    );
    const after = manifest(
      [
        model('model.pkg.root', ['model.pkg.left', 'model.pkg.right']),
        model('model.pkg.left'),
        model('model.pkg.right', ['source.pkg.s']),
      ],
      [source('source.pkg.s')],
    );
    expect(
      compare(before, after, ['model.pkg.root'], [classification('source.pkg.s')]).regressions,
    ).toEqual([]);
  });

  it('matches the declared cohort by unique ID and distinguishes a lost cohort from dependency change', () => {
    const before = manifest(
      [model('model.pkg.old_name', ['source.pkg.s'])],
      [source('source.pkg.s')],
    );
    const renamed = manifest([model('model.pkg.new_name')], [source('source.pkg.s')]);
    const result = compare(
      before,
      renamed,
      ['model.pkg.old_name'],
      [classification('source.pkg.s')],
    );
    expect(result.regressions).toEqual([
      expect.objectContaining({ source_id: 'source.pkg.s', cause: 'cohort-lost' }),
    ]);
  });

  it('keeps the cohort model when its display name changes but its unique ID is retained', () => {
    const before = manifest(
      [{ ...model('model.pkg.stable', ['source.pkg.s']), name: 'old_name' }],
      [source('source.pkg.s')],
    );
    const after = manifest(
      [{ ...model('model.pkg.stable'), name: 'new_name' }],
      [source('source.pkg.s')],
    );
    expect(
      compare(before, after, ['model.pkg.stable'], [classification('source.pkg.s')]).regressions,
    ).toEqual([expect.objectContaining({ cause: 'dependency-changed' })]);
  });

  it('caps a retained prior route and marks that its tail was truncated', () => {
    const chain = Array.from({ length: 140 }, (_, index) => `model.pkg.chain-${index}`);
    const before = manifest(
      chain.map((id, index) =>
        model(id, index === chain.length - 1 ? ['source.pkg.s'] : [chain[index + 1]!]),
      ),
      [source('source.pkg.s')],
    );
    const after = manifest([model(chain[0]!)], [source('source.pkg.s')]);
    const regression = compare(before, after, [chain[0]!], [classification('source.pkg.s')])
      .regressions[0];
    expect(regression?.prior_path).toHaveLength(128);
    expect(regression?.prior_path_truncated).toBe(true);
  });

  it('does not conclude absence for unresolved nodes, incomplete nodes, cycles, or traversal limits', () => {
    const before = manifest([model('model.pkg.root', ['source.pkg.s'])], [source('source.pkg.s')]);
    for (const after of [
      manifest([model('model.pkg.root', ['model.pkg.absent'])], [source('source.pkg.s')]),
      manifest([{ unique_id: 'model.pkg.root', resource_type: 'model' }], [source('source.pkg.s')]),
      manifest(
        [model('model.pkg.root', ['model.pkg.loop']), model('model.pkg.loop', ['model.pkg.root'])],
        [source('source.pkg.s')],
      ),
    ]) {
      const result = compare(before, after, ['model.pkg.root'], [classification('source.pkg.s')]);
      expect(result.regressions).toEqual([]);
      expect(result.diagnostics.length).toBeGreaterThan(0);
    }

    const branches = Array.from({ length: 4000 }, (_, index) => `model.pkg.branch-${index}`);
    const leaves = [model('model.pkg.leaf-a'), model('model.pkg.leaf-b')];
    const limited = manifest(
      [
        model('model.pkg.root', branches),
        ...branches.map((id) => model(id, ['model.pkg.leaf-a', 'model.pkg.leaf-b'])),
        ...leaves,
      ],
      [source('source.pkg.s')],
    );
    const result = compare(before, limited, ['model.pkg.root'], [classification('source.pkg.s')]);
    expect(result.regressions).toEqual([]);
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ side: 'after', code: 'traversal-limit' }),
    );
  });

  it('rejects duplicate classification records and ignores unclassified sources', () => {
    const before = manifest(
      [model('model.pkg.root', ['source.pkg.s', 'source.pkg.other'])],
      [source('source.pkg.s'), source('source.pkg.other')],
    );
    const after = manifest(
      [model('model.pkg.root')],
      [source('source.pkg.s'), source('source.pkg.other')],
    );
    expect(() =>
      compare(
        before,
        after,
        ['model.pkg.root'],
        [classification('source.pkg.s'), classification('source.pkg.s', 'internal')],
      ),
    ).toThrow('invalid dbt orphaned sources input');
    expect(
      compare(before, after, ['model.pkg.root'], [classification('source.pkg.s')]).regressions.map(
        (item) => item.source_id,
      ),
    ).toEqual(['source.pkg.s']);
  });
});
