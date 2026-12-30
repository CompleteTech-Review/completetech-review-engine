import { describe, expect, it } from 'vitest';
import { projectDbtExposureClassification } from '../src/dbt-exposure-classification.js';

const model = (unique_id: string, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});
const source = (unique_id: string) => ({ unique_id });
const project = (input: object) => projectDbtExposureClassification(input as never);

const base = {
  inventoryId: 'inventory.a',
  nodes: [
    model('model.pkg.upstream', ['source.pkg.customer']),
    model('model.pkg.left', ['model.pkg.upstream']),
    model('model.pkg.right', ['model.pkg.upstream']),
    model('model.pkg.downstream', ['model.pkg.left', 'model.pkg.right']),
  ],
  sources: [source('source.pkg.customer')],
  requiredLabelsBySource: [
    { inventoryId: 'inventory.a', sourceId: 'source.pkg.customer', labels: ['pii'] },
  ],
  observedLabelsByModel: [
    { inventoryId: 'inventory.a', modelId: 'model.pkg.upstream', labels: [] },
    { inventoryId: 'inventory.a', modelId: 'model.pkg.left', labels: [] },
    { inventoryId: 'inventory.a', modelId: 'model.pkg.right', labels: [] },
    { inventoryId: 'inventory.a', modelId: 'model.pkg.downstream', labels: [] },
  ],
};

describe('dbt exposure classification', () => {
  it('deduplicates a shared model while retaining distinct exposures and provenance', () => {
    const result = project({
      ...base,
      exposures: [
        {
          inventoryId: 'inventory.a',
          exposureId: 'exposure.pkg.one',
          modelIds: ['model.pkg.downstream'],
        },
        {
          inventoryId: 'inventory.a',
          exposureId: 'exposure.pkg.two',
          modelIds: ['model.pkg.downstream'],
        },
      ],
    });
    expect(result.exposures.map((exposure) => exposure.exposureId)).toEqual([
      'exposure.pkg.one',
      'exposure.pkg.two',
    ]);
    expect(result.exposures[0]?.models.map((entry) => entry.modelId)).toEqual([
      'model.pkg.downstream',
      'model.pkg.left',
      'model.pkg.right',
      'model.pkg.upstream',
    ]);
    expect(result.exposures[0]?.models[1]?.missingLabels).toEqual([
      { label: 'pii', sourceIds: ['source.pkg.customer'] },
    ]);
    expect(result.exposures[0]?.affected).toBe(true);
  });

  it('reports a fully covered upstream chain as clean', () => {
    const result = project({
      ...base,
      observedLabelsByModel: base.observedLabelsByModel.map((record) => ({
        ...record,
        labels: ['pii'],
      })),
      exposures: [
        {
          inventoryId: 'inventory.a',
          exposureId: 'exposure.pkg.report',
          modelIds: ['model.pkg.downstream'],
        },
      ],
    });
    expect(result.exposures[0]?.affected).toBe(false);
    expect(result.exposures[0]?.models.every((entry) => entry.clean)).toBe(true);
  });

  it('follows snapshots and seeds to upstream models when projecting exposure coverage', () => {
    const result = project({
      inventoryId: 'inventory.a',
      nodes: [
        model('model.pkg.mart', ['snapshot.pkg.snapshot']),
        {
          unique_id: 'snapshot.pkg.snapshot',
          resource_type: 'snapshot',
          depends_on: { nodes: ['seed.pkg.seed'] },
        },
        {
          unique_id: 'seed.pkg.seed',
          resource_type: 'seed',
          depends_on: { nodes: ['model.pkg.staging'] },
        },
        model('model.pkg.staging', ['source.pkg.customer']),
      ],
      sources: [source('source.pkg.customer')],
      exposures: [
        {
          inventoryId: 'inventory.a',
          exposureId: 'exposure.pkg.report',
          modelIds: ['model.pkg.mart'],
        },
      ],
      requiredLabelsBySource: [
        { inventoryId: 'inventory.a', sourceId: 'source.pkg.customer', labels: ['pii'] },
      ],
      observedLabelsByModel: [
        { inventoryId: 'inventory.a', modelId: 'model.pkg.mart', labels: ['pii'] },
      ],
    });

    expect(result.exposures[0]?.models.map((entry) => entry.modelId)).toEqual([
      'model.pkg.mart',
      'model.pkg.staging',
    ]);
    expect(result.exposures[0]?.models[1]?.missingLabels).toEqual([
      { label: 'pii', sourceIds: ['source.pkg.customer'] },
    ]);
    expect(result.exposures[0]?.affected).toBe(true);
  });

  it('marks direct source and snapshot dependencies unresolved while traversing snapshots', () => {
    const result = project({
      inventoryId: 'inventory.a',
      nodes: [
        {
          unique_id: 'snapshot.pkg.snapshot',
          resource_type: 'snapshot',
          depends_on: { nodes: ['model.pkg.upstream'] },
        },
        model('model.pkg.upstream', ['source.pkg.customer']),
      ],
      sources: [source('source.pkg.customer')],
      exposures: [
        {
          inventoryId: 'inventory.a',
          exposureId: 'exposure.pkg.snapshot',
          modelIds: ['snapshot.pkg.snapshot'],
        },
        {
          inventoryId: 'inventory.a',
          exposureId: 'exposure.pkg.source',
          modelIds: ['source.pkg.customer'],
        },
      ],
      requiredLabelsBySource: [
        { inventoryId: 'inventory.a', sourceId: 'source.pkg.customer', labels: ['pii'] },
      ],
      observedLabelsByModel: [
        { inventoryId: 'inventory.a', modelId: 'model.pkg.upstream', labels: [] },
      ],
    });

    expect(result.exposures.map((exposure) => exposure.affected)).toEqual([true, true]);
    expect(result.exposures[0]?.models.map((entry) => entry.modelId)).toEqual([
      'model.pkg.upstream',
    ]);
    expect(result.exposures[0]?.models[0]?.missingLabels).toEqual([
      { label: 'pii', sourceIds: ['source.pkg.customer'] },
    ]);
    expect(result.exposures.map((exposure) => exposure.diagnostics)).toEqual([
      [
        {
          code: 'unresolved-node',
          exposureId: 'exposure.pkg.snapshot',
          modelId: 'snapshot.pkg.snapshot',
          nodeId: 'snapshot.pkg.snapshot',
        },
      ],
      [
        {
          code: 'unresolved-node',
          exposureId: 'exposure.pkg.source',
          modelId: 'source.pkg.customer',
          nodeId: 'source.pkg.customer',
        },
      ],
    ]);
  });

  it('normalizes and sorts forwarded unresolved node diagnostics', () => {
    const result = project({
      inventoryId: 'i',
      nodes: [model('model.x.a', ['model.x.z', 'model.x.b'])],
      sources: [],
      exposures: [{ inventoryId: 'i', exposureId: 'exposure.x.app', modelIds: ['model.x.a'] }],
      requiredLabelsBySource: [],
      observedLabelsByModel: [{ inventoryId: 'i', modelId: 'model.x.a', labels: [] }],
    });

    expect(result.exposures[0]?.diagnostics).toEqual([
      {
        code: 'unresolved-node',
        exposureId: 'exposure.x.app',
        modelId: 'model.x.a',
        nodeId: 'model.x.b',
      },
      {
        code: 'unresolved-node',
        exposureId: 'exposure.x.app',
        modelId: 'model.x.a',
        nodeId: 'model.x.z',
      },
      {
        code: 'unresolved-node',
        exposureId: 'exposure.x.app',
        modelId: 'model.x.b',
        nodeId: 'model.x.b',
      },
      {
        code: 'unresolved-node',
        exposureId: 'exposure.x.app',
        modelId: 'model.x.z',
        nodeId: 'model.x.z',
      },
    ]);
  });

  it('preserves unknown model, cycle, and incomplete classification uncertainty', () => {
    const result = project({
      inventoryId: 'i',
      nodes: [
        model('model.x.a', ['model.x.b']),
        model('model.x.b', ['model.x.a']),
        model('model.x.unknown', []),
      ],
      sources: [],
      exposures: [
        {
          inventoryId: 'i',
          exposureId: 'exposure.x.app',
          modelIds: ['model.x.a', 'model.x.unknown', 'model.x.missing'],
        },
      ],
      requiredLabelsBySource: [],
      observedLabelsByModel: [{ inventoryId: 'i', modelId: 'model.x.a', labels: [] }],
    });
    expect(result.exposures[0]?.affected).toBe(true);
    expect(result.exposures[0]?.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      'cycle',
      'cycle',
      'unknown-model-metadata',
      'unresolved-node',
      'unknown-model-metadata',
    ]);
  });

  it('rejects exposure metadata bound to a different inventory', () => {
    expect(() =>
      project({
        ...base,
        exposures: [
          {
            inventoryId: 'other',
            exposureId: 'exposure.pkg.report',
            modelIds: ['model.pkg.downstream'],
          },
        ],
      }),
    ).toThrow();
  });
});
