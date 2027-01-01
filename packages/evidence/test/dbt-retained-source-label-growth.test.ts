import { describe, expect, it } from 'vitest';
import { projectDbtRetainedSourceLabelGrowth } from '../src/dbt-retained-source-label-growth.js';

const model = (unique_id: string, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});
const source = (unique_id: string) => ({ unique_id });
const run = (input: object) => projectDbtRetainedSourceLabelGrowth(input as never);

const base = {
  beforeInventoryId: 'inventory.before',
  headInventoryId: 'inventory.head',
  changedModelIds: ['model.pkg.out'],
};
const labels = (inventoryId: string, sourceId: string, values: string[]) => ({
  inventoryId,
  sourceId,
  labels: values,
});
const observed = (inventoryId: string, modelId: string, values: string[]) => ({
  inventoryId,
  modelId,
  labels: values,
});

describe('dbt retained source label growth', () => {
  it('reports new missing obligations on a stable retained path with a witness', () => {
    const manifest = {
      nodes: [
        model('model.pkg.out', ['model.pkg.stage']),
        model('model.pkg.stage', ['source.pkg.raw']),
      ],
      sources: [source('source.pkg.raw')],
    };
    const result = run({
      ...base,
      before: manifest,
      head: manifest,
      beforeRequiredLabelsBySource: [labels('inventory.before', 'source.pkg.raw', ['public'])],
      headRequiredLabelsBySource: [labels('inventory.head', 'source.pkg.raw', ['public', 'pii'])],
      beforeObservedLabelsByModel: [observed('inventory.before', 'model.pkg.out', ['public'])],
      headObservedLabelsByModel: [observed('inventory.head', 'model.pkg.out', ['public'])],
    });
    expect(result.models[0]?.missingLabels).toEqual([
      {
        label: 'pii',
        witnesses: [
          {
            sourceId: 'source.pkg.raw',
            nodeIds: ['model.pkg.out', 'model.pkg.stage', 'source.pkg.raw'],
          },
        ],
        sourceIds: ['source.pkg.raw'],
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.models[0]?.lineageCertain).toBe(true);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('keeps a retained source across a reroute and attributes shared labels to all sources', () => {
    const before = {
      nodes: [
        model('model.pkg.out', ['model.pkg.old']),
        model('model.pkg.old', ['source.pkg.a', 'source.pkg.b']),
      ],
      sources: [source('source.pkg.a'), source('source.pkg.b')],
    };
    const head = {
      nodes: [
        model('model.pkg.out', ['model.pkg.new']),
        model('model.pkg.new', ['source.pkg.b', 'source.pkg.a']),
      ],
      sources: [source('source.pkg.a'), source('source.pkg.b')],
    };
    const result = run({
      ...base,
      before,
      head,
      beforeRequiredLabelsBySource: [
        labels('inventory.before', 'source.pkg.a', []),
        labels('inventory.before', 'source.pkg.b', []),
      ],
      headRequiredLabelsBySource: [
        labels('inventory.head', 'source.pkg.a', ['pii']),
        labels('inventory.head', 'source.pkg.b', ['pii']),
      ],
      beforeObservedLabelsByModel: [observed('inventory.before', 'model.pkg.out', [])],
      headObservedLabelsByModel: [observed('inventory.head', 'model.pkg.out', [])],
    });
    expect(result.models[0]?.missingLabels).toEqual([
      {
        label: 'pii',
        witnesses: [
          { sourceId: 'source.pkg.a', nodeIds: ['model.pkg.out', 'model.pkg.new', 'source.pkg.a'] },
          { sourceId: 'source.pkg.b', nodeIds: ['model.pkg.out', 'model.pkg.new', 'source.pkg.b'] },
        ],
        sourceIds: ['source.pkg.a', 'source.pkg.b'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('suppresses claims covered by simultaneous model updates and ignores new sources', () => {
    const before = {
      nodes: [model('model.pkg.out', ['source.pkg.kept'])],
      sources: [source('source.pkg.kept')],
    };
    const head = {
      nodes: [model('model.pkg.out', ['source.pkg.kept', 'source.pkg.new'])],
      sources: [source('source.pkg.kept'), source('source.pkg.new')],
    };
    const result = run({
      ...base,
      before,
      head,
      beforeRequiredLabelsBySource: [labels('inventory.before', 'source.pkg.kept', [])],
      headRequiredLabelsBySource: [
        labels('inventory.head', 'source.pkg.kept', ['pii']),
        labels('inventory.head', 'source.pkg.new', ['secret']),
      ],
      beforeObservedLabelsByModel: [observed('inventory.before', 'model.pkg.out', [])],
      headObservedLabelsByModel: [observed('inventory.head', 'model.pkg.out', ['pii'])],
    });
    expect(result.models[0]?.missingLabels).toEqual([]);
  });

  it('suppresses findings when either source or model metadata is missing', () => {
    const manifest = {
      nodes: [model('model.pkg.out', ['source.pkg.raw'])],
      sources: [source('source.pkg.raw')],
    };
    const result = run({
      ...base,
      before: manifest,
      head: manifest,
      beforeRequiredLabelsBySource: [],
      headRequiredLabelsBySource: [labels('inventory.head', 'source.pkg.raw', ['pii'])],
      beforeObservedLabelsByModel: [observed('inventory.before', 'model.pkg.out', [])],
      headObservedLabelsByModel: [],
    });
    expect(result.models[0]?.missingLabels).toEqual([]);
    expect(result.models[0]?.lineageCertain).toBe(false);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      'unknown-source-metadata',
    );
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      'unknown-model-metadata',
    );
  });

  it('suppresses claims when either revision has a cycle or incomplete lineage', () => {
    const manifest = {
      nodes: [
        model('model.pkg.out', ['model.pkg.loop']),
        model('model.pkg.loop', ['model.pkg.out']),
      ],
      sources: [source('source.pkg.raw')],
    };
    const result = run({
      ...base,
      before: manifest,
      head: manifest,
      beforeRequiredLabelsBySource: [labels('inventory.before', 'source.pkg.raw', [])],
      headRequiredLabelsBySource: [labels('inventory.head', 'source.pkg.raw', ['pii'])],
      beforeObservedLabelsByModel: [observed('inventory.before', 'model.pkg.out', [])],
      headObservedLabelsByModel: [observed('inventory.head', 'model.pkg.out', [])],
    });
    expect(result.models[0]?.missingLabels).toEqual([]);
    expect(result.models[0]?.lineageCertain).toBe(false);
    expect(result.diagnostics.some((diagnostic) => diagnostic.code === 'cycle')).toBe(true);
  });
});
