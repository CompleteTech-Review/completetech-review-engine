import { describe, expect, it } from 'vitest';
import { projectDbtRetentionMaterializationPaths } from '../src/dbt-retention-materialization-paths.js';

const model = (unique_id: string, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});
const source = (unique_id: string) => ({ unique_id });
const run = (input: object) => projectDbtRetentionMaterializationPaths(input as never);
const base = {
  inventoryId: 'inventory.head',
  nodes: [
    model('model.pkg.out', ['model.pkg.stage']),
    model('model.pkg.stage', ['source.pkg.raw']),
  ],
  sources: [source('source.pkg.raw')],
  changedModelIds: ['model.pkg.out'],
  materializations: [
    {
      inventoryId: 'inventory.head',
      modelId: 'model.pkg.stage',
      before: 'ephemeral',
      after: 'table',
    },
  ],
  sourceClassifications: [
    { inventoryId: 'inventory.head', sourceId: 'source.pkg.raw', classificationIds: ['pii'] },
  ],
};

describe('dbt retention materialization paths', () => {
  it('reports a classified source witness for an ephemeral to table transition', () => {
    expect(run(base).witnesses).toEqual([
      {
        changedModelId: 'model.pkg.out',
        intermediateModelId: 'model.pkg.stage',
        sourceId: 'source.pkg.raw',
        nodeIds: ['model.pkg.out', 'model.pkg.stage', 'source.pkg.raw'],
        classificationIds: ['pii'],
        classificationInventoryId: 'inventory.head',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('accepts incremental transitions and excludes views, existing tables, and ephemeral results', () => {
    const nodes = [
      model('model.pkg.out', ['model.pkg.inc', 'model.pkg.view', 'model.pkg.same']),
      model('model.pkg.inc', ['source.pkg.raw']),
      model('model.pkg.view', ['source.pkg.raw']),
      model('model.pkg.same', ['source.pkg.raw']),
      model('model.pkg.ephemeral', ['source.pkg.raw']),
    ];
    const result = run({
      ...base,
      nodes,
      materializations: [
        {
          inventoryId: base.inventoryId,
          modelId: 'model.pkg.inc',
          before: 'ephemeral',
          after: 'incremental',
        },
        {
          inventoryId: base.inventoryId,
          modelId: 'model.pkg.view',
          before: 'ephemeral',
          after: 'view',
        },
        {
          inventoryId: base.inventoryId,
          modelId: 'model.pkg.same',
          before: 'table',
          after: 'table',
        },
        {
          inventoryId: base.inventoryId,
          modelId: 'model.pkg.ephemeral',
          before: 'ephemeral',
          after: 'ephemeral',
        },
      ],
    });
    expect(result.witnesses.map((witness) => witness.intermediateModelId)).toEqual([
      'model.pkg.inc',
    ]);
  });

  it('keeps multiple source classifications and picks one stable witness for shared branches', () => {
    const nodes = [
      model('model.pkg.out', ['model.pkg.z', 'model.pkg.a']),
      model('model.pkg.z', ['model.pkg.shared']),
      model('model.pkg.a', ['model.pkg.shared']),
      model('model.pkg.shared', ['source.pkg.one', 'source.pkg.two']),
    ];
    const input = {
      ...base,
      nodes,
      sources: [source('source.pkg.one'), source('source.pkg.two')],
      materializations: [
        {
          inventoryId: base.inventoryId,
          modelId: 'model.pkg.shared',
          before: 'ephemeral',
          after: 'table',
        },
      ],
      sourceClassifications: [
        {
          inventoryId: base.inventoryId,
          sourceId: 'source.pkg.two',
          classificationIds: ['restricted', 'pii'],
        },
        {
          inventoryId: base.inventoryId,
          sourceId: 'source.pkg.one',
          classificationIds: ['internal'],
        },
      ],
    };
    const result = run(input);
    expect(result.witnesses).toHaveLength(2);
    expect(result.witnesses.map((witness) => witness.nodeIds)).toEqual([
      ['model.pkg.out', 'model.pkg.a', 'model.pkg.shared', 'source.pkg.one'],
      ['model.pkg.out', 'model.pkg.a', 'model.pkg.shared', 'source.pkg.two'],
    ]);
    expect(result.witnesses[1]?.classificationIds).toEqual(['pii', 'restricted']);
    expect(run({ ...input, nodes: [...nodes].reverse() })).toEqual(result);
  });

  it('uses unique IDs across packages and includes only persistent intermediates on source paths', () => {
    const result = run({
      ...base,
      nodes: [
        model('model.pkg.out', ['model.alpha.stage', 'model.beta.stage']),
        model('model.alpha.stage', ['source.pkg.raw']),
        model('model.beta.stage', ['source.pkg.raw']),
      ],
      materializations: [
        {
          inventoryId: base.inventoryId,
          modelId: 'model.beta.stage',
          before: 'ephemeral',
          after: 'incremental',
        },
      ],
    });
    expect(result.witnesses.map((witness) => witness.intermediateModelId)).toEqual([
      'model.beta.stage',
    ]);
  });

  it('preserves lineage diagnostics and does not invent paths for missing metadata or unresolved edges', () => {
    const result = run({
      ...base,
      nodes: [
        model('model.pkg.out', ['model.pkg.stage', 'model.pkg.absent']),
        { unique_id: 'model.pkg.stage', resource_type: 'model' },
      ],
      sources: [],
      materializations: [
        {
          inventoryId: base.inventoryId,
          modelId: 'model.pkg.stage',
          before: 'ephemeral',
          after: 'table',
        },
      ],
    });
    expect(result.witnesses).toEqual([]);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      'incomplete-input',
      'unresolved-node',
    ]);
  });

  it('rejects duplicate and cross-inventory observations and oversized records', () => {
    expect(() =>
      run({ ...base, materializations: [...base.materializations, ...base.materializations] }),
    ).toThrow();
    expect(() =>
      run({
        ...base,
        sourceClassifications: [{ ...base.sourceClassifications[0], inventoryId: 'other' }],
      }),
    ).toThrow();
    expect(() =>
      run({
        ...base,
        materializations: Array.from({ length: 5001 }, (_, i) => ({
          inventoryId: base.inventoryId,
          modelId: `model.pkg.${i}`,
          before: 'ephemeral',
          after: 'table',
        })),
      }),
    ).toThrow();
  });
});
