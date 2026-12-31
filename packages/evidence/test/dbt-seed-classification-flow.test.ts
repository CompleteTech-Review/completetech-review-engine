import { describe, expect, it } from 'vitest';
import { projectDbtSeedClassificationFlow } from '../src/dbt-seed-classification-flow.js';

const seed = (unique_id: string) => ({ unique_id, resource_type: 'seed' });
const model = (unique_id: string, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});
const exposure = (unique_id: string, model_ids: string[]) => ({ unique_id, model_ids });
const classification = (seed_id: string, column_name: string, classification_id = 'pii') => ({
  seed_id,
  column_name,
  classification_id,
});
const edge = (
  from_model_id: string,
  from_column_name: string,
  to_model_id: string,
  to_column_name: string,
) => ({ from_model_id, from_column_name, to_model_id, to_column_name, resolved: true as const });
const inventory = (nodes: object[], exposures: object[], edges: object[], complete = true) => ({
  complete,
  nodes,
  exposures,
  column_edges: edges,
});
const project = (
  base: object,
  head: object,
  base_classifications: object[],
  head_classifications: object[],
) =>
  projectDbtSeedClassificationFlow({
    base: base as never,
    head: head as never,
    base_classifications: base_classifications as never,
    head_classifications: head_classifications as never,
  });

describe('dbt seed classification flow', () => {
  it('reports newly classified retained seed columns and shortest stable exposure witnesses', () => {
    const base = inventory(
      [seed('seed.pkg.users'), model('model.pkg.a'), model('model.pkg.b'), model('model.pkg.out')],
      [exposure('exposure.pkg.dashboard', ['model.pkg.out'])],
      [],
    );
    const head = inventory(
      [seed('seed.pkg.users'), model('model.pkg.a'), model('model.pkg.b'), model('model.pkg.out')],
      [exposure('exposure.pkg.dashboard', ['model.pkg.out'])],
      [
        edge('seed.pkg.users', 'email', 'model.pkg.b', 'email'),
        edge('model.pkg.b', 'email', 'model.pkg.out', 'email'),
        edge('seed.pkg.users', 'email', 'model.pkg.a', 'email'),
        edge('model.pkg.a', 'email', 'model.pkg.out', 'email'),
      ],
    );
    const result = project(base, head, [], [classification('seed.pkg.users', 'email')]);
    expect(result.findings).toEqual([
      {
        seed_id: 'seed.pkg.users',
        column_name: 'email',
        exposure_id: 'exposure.pkg.dashboard',
        classification_changes: [{ classification_id: 'pii', change: 'newly-classified-seed' }],
        witness: [
          'seed.pkg.users.email',
          'model.pkg.a.email',
          'model.pkg.out.email',
          'exposure.pkg.dashboard',
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports new paths for existing classifications and does not confuse identical column names', () => {
    const nodes = [seed('seed.pkg.a'), seed('seed.pkg.b'), model('model.pkg.m')];
    const base = inventory(nodes, [exposure('exposure.pkg.e', ['model.pkg.m'])], [], true);
    const head = inventory(
      nodes,
      [exposure('exposure.pkg.e', ['model.pkg.m'])],
      [
        edge('seed.pkg.a', 'id', 'model.pkg.m', 'id'),
        edge('seed.pkg.b', 'name', 'model.pkg.m', 'name'),
      ],
    );
    const result = project(
      base,
      head,
      [classification('seed.pkg.a', 'id'), classification('seed.pkg.b', 'name')],
      [classification('seed.pkg.a', 'id'), classification('seed.pkg.b', 'name')],
    );
    expect(
      result.findings.map((finding) => [
        finding.seed_id,
        finding.column_name,
        finding.classification_changes,
      ]),
    ).toEqual([
      ['seed.pkg.a', 'id', [{ classification_id: 'pii', change: 'new-path' }]],
      ['seed.pkg.b', 'name', [{ classification_id: 'pii', change: 'new-path' }]],
    ]);
  });

  it('keeps missing column lineage inconclusive, handles cycles, and ignores unrelated exposures', () => {
    const nodes = [
      seed('seed.pkg.s'),
      model('model.pkg.loop', ['model.pkg.loop', 'seed.pkg.s']),
      model('model.pkg.out', ['seed.pkg.s']),
      model('model.pkg.unrelated'),
    ];
    const exposures = [
      exposure('exposure.pkg.other', ['model.pkg.loop']),
      exposure('exposure.pkg.unrelated', ['model.pkg.unrelated']),
    ];
    const base = inventory(nodes, exposures, []);
    const head = inventory(nodes, exposures, []);
    const result = project(
      base,
      head,
      [classification('seed.pkg.s', 'email')],
      [classification('seed.pkg.s', 'email')],
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toContainEqual({
      code: 'incomplete-column-lineage',
      seed_id: 'seed.pkg.s',
      column_name: 'email',
      exposure_id: 'exposure.pkg.other',
    });
  });

  it('collapses duplicate paths, validates malformed and incomplete inputs, and is permutation stable', () => {
    const nodes = [seed('seed.pkg.s'), model('model.pkg.m')];
    const exposures = [exposure('exposure.pkg.e', ['model.pkg.m'])];
    const edges = [edge('seed.pkg.s', 'email', 'model.pkg.m', 'email')];
    const classifications = [classification('seed.pkg.s', 'email')];
    const completeBase = inventory(nodes, exposures, []);
    const completeHead = inventory(nodes, exposures, [...edges, ...edges]);
    const expected = project(completeBase, completeHead, classifications, classifications);
    expect(
      project(
        completeBase,
        inventory([...nodes].reverse(), exposures, edges),
        classifications,
        classifications,
      ),
    ).toEqual(expected);
    expect(expected.findings).toHaveLength(1);
    expect(
      project(
        inventory(nodes, exposures, [], false),
        completeHead,
        classifications,
        classifications,
      ).findings,
    ).toEqual([]);
    expect(() =>
      project(completeBase, completeHead, [], [classification('seed.pkg.s', 'email', 'bad label')]),
    ).toThrow();
    expect(() =>
      project(completeBase, completeHead, [], [classification('seed.pkg.missing', 'email')]),
    ).toThrow();
  });

  it('does not call a path new when it already existed', () => {
    const nodes = [seed('seed.pkg.s'), model('model.pkg.m')];
    const exp = [exposure('exposure.pkg.e', ['model.pkg.m'])];
    const edges = [edge('seed.pkg.s', 'email', 'model.pkg.m', 'email')];
    const result = project(
      inventory(nodes, exp, edges),
      inventory(nodes, exp, edges),
      [classification('seed.pkg.s', 'email')],
      [classification('seed.pkg.s', 'email')],
    );
    expect(result.findings).toEqual([]);
  });

  it('rejects an exposure linked directly to a seed', () => {
    const nodes = [seed('seed.pkg.s')];
    const invalidExposure = inventory(nodes, [exposure('exposure.pkg.e', ['seed.pkg.s'])], []);

    expect(() =>
      project(invalidExposure, invalidExposure, [], [classification('seed.pkg.s', 'email')]),
    ).toThrow();
  });

  it('accepts the classification evidence ceiling and rejects one beyond it', () => {
    const nodes = [seed('seed.pkg.s')];
    const empty = inventory(nodes, [], []);
    const atLimit = Array.from({ length: 20000 }, (_, index) =>
      classification('seed.pkg.s', `column_${index}`, `label_${index}`),
    );
    expect(() => project(empty, empty, atLimit, [])).not.toThrow();
    expect(() =>
      project(empty, empty, [...atLimit, classification('seed.pkg.s', 'extra', 'extra')], []),
    ).toThrow();
  });
});
