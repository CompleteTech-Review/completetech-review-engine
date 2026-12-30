import { describe, expect, it } from 'vitest';
import { projectDbtClassificationCoverage } from '../src/dbt-classification-coverage.js';

const model = (unique_id: string, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});
const source = (unique_id: string) => ({ unique_id });
const project = (input: object) => projectDbtClassificationCoverage(input as never);

describe('dbt classification coverage', () => {
  it('aggregates obligations across convergent paths and retains source provenance', () => {
    const result = project({
      inventoryId: 'inventory.a',
      nodes: [
        model('model.pkg.out', ['model.pkg.left', 'model.pkg.right']),
        model('model.pkg.left', ['model.pkg.join']),
        model('model.pkg.right', ['model.pkg.join']),
        model('model.pkg.join', ['source.pkg.a', 'source.pkg.b']),
      ],
      sources: [source('source.pkg.a'), source('source.pkg.b')],
      changedModelIds: ['model.pkg.out'],
      requiredLabelsBySource: [
        { inventoryId: 'inventory.a', sourceId: 'source.pkg.a', labels: ['pii'] },
        { inventoryId: 'inventory.a', sourceId: 'source.pkg.b', labels: ['sensitive'] },
      ],
      observedLabelsByModel: [
        { inventoryId: 'inventory.a', modelId: 'model.pkg.out', labels: ['pii', 'sensitive'] },
      ],
    });
    expect(result.models[0]?.missingLabels).toEqual([]);
    expect(result.models[0]?.clean).toBe(true);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('keeps both contributing source IDs when sources require the same label', () => {
    const result = project({
      inventoryId: 'i',
      nodes: [model('model.x.m', ['source.x.a', 'source.x.b'])],
      sources: [source('source.x.a'), source('source.x.b')],
      changedModelIds: ['model.x.m'],
      requiredLabelsBySource: [
        { inventoryId: 'i', sourceId: 'source.x.a', labels: ['restricted'] },
        { inventoryId: 'i', sourceId: 'source.x.b', labels: ['restricted'] },
      ],
      observedLabelsByModel: [{ inventoryId: 'i', modelId: 'model.x.m', labels: [] }],
    });
    expect(result.models[0]?.missingLabels).toEqual([
      { label: 'restricted', sourceIds: ['source.x.a', 'source.x.b'] },
    ]);
  });

  it('reports only the label absent from model metadata', () => {
    const result = project({
      inventoryId: 'i',
      nodes: [model('model.x.m', ['source.x.a'])],
      sources: [source('source.x.a')],
      changedModelIds: ['model.x.m'],
      requiredLabelsBySource: [
        { inventoryId: 'i', sourceId: 'source.x.a', labels: ['pii', 'financial'] },
      ],
      observedLabelsByModel: [{ inventoryId: 'i', modelId: 'model.x.m', labels: ['pii'] }],
    });
    expect(result.models[0]?.missingLabels).toEqual([
      { label: 'financial', sourceIds: ['source.x.a'] },
    ]);
    expect(result.models[0]?.clean).toBe(false);
  });

  it('marks unknown model metadata inconclusive and preserves lineage diagnostics', () => {
    const result = project({
      inventoryId: 'i',
      nodes: [
        model('model.x.unknown'),
        model('model.x.cycle', ['model.x.loop']),
        model('model.x.loop', ['model.x.cycle']),
      ],
      sources: [],
      changedModelIds: ['model.x.unknown', 'model.x.cycle'],
      requiredLabelsBySource: [],
      observedLabelsByModel: [],
    });
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'cycle',
      'unknown-model-metadata',
      'unknown-model-metadata',
    ]);
    expect(result.models.every((m) => !m.clean)).toBe(true);
  });

  it('rejects identities outside the selected inventory and malformed or unbounded labels', () => {
    const base = {
      inventoryId: 'i',
      nodes: [model('model.x.m', ['source.x.a'])],
      sources: [source('source.x.a')],
      changedModelIds: ['model.x.m'],
      requiredLabelsBySource: [],
      observedLabelsByModel: [{ inventoryId: 'i', modelId: 'model.x.m', labels: [] }],
    };
    expect(() =>
      project({
        ...base,
        observedLabelsByModel: [{ inventoryId: 'other', modelId: 'model.x.m', labels: [] }],
      }),
    ).toThrow();
    expect(() =>
      project({
        ...base,
        requiredLabelsBySource: [
          { inventoryId: 'i', sourceId: 'source.x.a', labels: ['bad label'] },
        ],
      }),
    ).toThrow();
    expect(() =>
      project({
        ...base,
        observedLabelsByModel: [
          { inventoryId: 'i', modelId: 'model.x.m', labels: Array(101).fill('label') },
        ],
      }),
    ).toThrow();
  });
});
