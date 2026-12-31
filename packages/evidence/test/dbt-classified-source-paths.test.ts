import { describe, expect, it } from 'vitest';
import { projectDbtClassifiedSourcePaths } from '../src/dbt-classified-source-paths.js';

const model = (unique_id: string, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});
const source = (unique_id: string) => ({ unique_id });
const run = (input: object) => projectDbtClassifiedSourcePaths(input as never);

describe('dbt classified source paths', () => {
  it('joins source additions and head coverage, attributing missing labels to added paths', () => {
    const result = run({
      inventoryId: 'inventory.head',
      before: {
        nodes: [model('model.pkg.out', ['source.pkg.old'])],
        sources: [source('source.pkg.old')],
      },
      head: {
        nodes: [model('model.pkg.out', ['source.pkg.old', 'source.pkg.new'])],
        sources: [source('source.pkg.old'), source('source.pkg.new')],
      },
      changedModelIds: ['model.pkg.out'],
      requiredLabelsBySource: [
        { inventoryId: 'inventory.head', sourceId: 'source.pkg.old', labels: ['restricted'] },
        { inventoryId: 'inventory.head', sourceId: 'source.pkg.new', labels: ['restricted'] },
      ],
      observedLabelsByModel: [
        { inventoryId: 'inventory.head', modelId: 'model.pkg.out', labels: [] },
      ],
    });

    expect(result.models[0]).toEqual({
      modelId: 'model.pkg.out',
      addedSources: [
        {
          sourceId: 'source.pkg.new',
          nodeIds: ['model.pkg.out', 'source.pkg.new'],
          labels: ['restricted'],
          evidenceLevel: 'model_inferred',
        },
      ],
      missingLabels: [{ label: 'restricted', sourceIds: ['source.pkg.new'] }],
      missingClassificationSourceIds: [],
      unknownModelClassification: false,
      lineageCertain: true,
      evidenceLevel: 'model_inferred',
    });
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('keeps a deterministic witness in a diamond and ignores reroutes to retained sources', () => {
    const result = run({
      inventoryId: 'i',
      before: {
        nodes: [model('model.pkg.out', ['source.pkg.kept'])],
        sources: [source('source.pkg.kept')],
      },
      head: {
        nodes: [
          model('model.pkg.out', ['model.pkg.z', 'model.pkg.a']),
          model('model.pkg.z', ['source.pkg.kept', 'source.pkg.new']),
          model('model.pkg.a', ['source.pkg.new', 'source.pkg.kept']),
        ],
        sources: [source('source.pkg.kept'), source('source.pkg.new')],
      },
      changedModelIds: ['model.pkg.out'],
      requiredLabelsBySource: [
        { inventoryId: 'i', sourceId: 'source.pkg.new', labels: ['pii'] },
        { inventoryId: 'i', sourceId: 'source.pkg.kept', labels: ['legacy'] },
      ],
      observedLabelsByModel: [{ inventoryId: 'i', modelId: 'model.pkg.out', labels: [] }],
    });

    expect(result.models[0]?.addedSources).toEqual([
      {
        sourceId: 'source.pkg.new',
        nodeIds: ['model.pkg.out', 'model.pkg.a', 'source.pkg.new'],
        labels: ['pii'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.models[0]?.missingLabels).toEqual([
      { label: 'pii', sourceIds: ['source.pkg.new'] },
    ]);
  });

  it('separates absent source classifications and unknown model metadata', () => {
    const result = run({
      inventoryId: 'i',
      before: { nodes: [model('model.pkg.out')], sources: [] },
      head: {
        nodes: [model('model.pkg.out', ['source.one.raw', 'source.two.raw'])],
        sources: [source('source.one.raw'), source('source.two.raw')],
      },
      changedModelIds: ['model.pkg.out'],
      requiredLabelsBySource: [{ inventoryId: 'i', sourceId: 'source.two.raw', labels: ['pii'] }],
      observedLabelsByModel: [],
    });

    expect(result.models[0]).toMatchObject({
      addedSources: [
        { sourceId: 'source.one.raw', labels: [] },
        { sourceId: 'source.two.raw', labels: ['pii'] },
      ],
      missingLabels: [],
      missingClassificationSourceIds: ['source.one.raw'],
      unknownModelClassification: true,
    });
    expect(result.diagnostics.map((item) => item.code)).toEqual(['unknown-model-metadata']);
  });

  it('keeps package scoped identities distinct and output stable when nodes are reordered', () => {
    const base = {
      inventoryId: 'i',
      before: {
        nodes: [model('model.pkg.out')],
        sources: [],
      },
      changedModelIds: ['model.pkg.out'],
      requiredLabelsBySource: [
        { inventoryId: 'i', sourceId: 'source.alpha.raw', labels: ['alpha'] },
        { inventoryId: 'i', sourceId: 'source.beta.raw', labels: ['beta'] },
      ],
      observedLabelsByModel: [{ inventoryId: 'i', modelId: 'model.pkg.out', labels: [] }],
    };
    const headNodes = [
      model('model.pkg.out', ['model.beta.stage', 'model.alpha.stage']),
      model('model.beta.stage', ['source.beta.raw']),
      model('model.alpha.stage', ['source.alpha.raw']),
    ];
    const invoke = (nodes: typeof headNodes) =>
      run({
        ...base,
        head: { nodes, sources: [source('source.beta.raw'), source('source.alpha.raw')] },
      });

    expect(invoke(headNodes)).toEqual(invoke([...headNodes].reverse()));
    expect(
      invoke(headNodes).models[0]?.addedSources.map(
        (entry: { sourceId: string }) => entry.sourceId,
      ),
    ).toEqual(['source.alpha.raw', 'source.beta.raw']);
  });

  it('suppresses absence claims when head lineage is cyclic, unresolved, or partial', () => {
    const cases = [
      [model('model.pkg.out', ['model.pkg.loop']), model('model.pkg.loop', ['model.pkg.out'])],
      [model('model.pkg.out', ['model.pkg.absent'])],
      [{ unique_id: 'model.pkg.out', resource_type: 'model' }],
    ];
    for (const nodes of cases) {
      const result = run({
        inventoryId: 'i',
        before: { nodes: [model('model.pkg.out')], sources: [] },
        head: { nodes, sources: [] },
        changedModelIds: ['model.pkg.out'],
        requiredLabelsBySource: [],
        observedLabelsByModel: [{ inventoryId: 'i', modelId: 'model.pkg.out', labels: [] }],
      });
      expect(result.models[0]?.addedSources).toEqual([]);
      expect(result.models[0]?.missingLabels).toEqual([]);
      expect(result.models[0]?.missingClassificationSourceIds).toEqual([]);
      expect(result.models[0]?.lineageCertain).toBe(false);
    }
  });
});
