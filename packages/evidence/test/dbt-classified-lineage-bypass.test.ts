import { describe, expect, it } from 'vitest';
import { projectDbtClassifiedLineageBypass } from '../src/dbt-classified-lineage-bypass.js';

const model = (unique_id: string, nodes?: string[]) => ({
  unique_id,
  resource_type: 'model',
  ...(nodes === undefined ? {} : { depends_on: { nodes } }),
});
const source = (unique_id: string) => ({ unique_id });
const classification = (sourceId: string, complete = true) => ({
  sourceId,
  classificationIds: ['restricted'],
  complete,
});
const run = (input: object) => projectDbtClassifiedLineageBypass(input as never);
const base = {
  modelId: 'model.pkg.out',
  sourceId: 'source.pkg.raw',
  acceptableIntermediateNodeIds: ['model.pkg.stage'],
};

describe('dbt classified lineage bypass', () => {
  it('reports a direct dependency added while source reachability stays unchanged', () => {
    const result = run({
      before: {
        nodes: [
          model(base.modelId, ['model.pkg.stage']),
          model('model.pkg.stage', [base.sourceId]),
        ],
        sources: [source(base.sourceId)],
      },
      head: {
        nodes: [
          model(base.modelId, ['model.pkg.stage', base.sourceId]),
          model('model.pkg.stage', [base.sourceId]),
        ],
        sources: [source(base.sourceId)],
      },
      requirements: [base],
      classifications: [classification(base.sourceId)],
    });
    expect(result.bypasses).toEqual([
      {
        modelId: base.modelId,
        sourceId: base.sourceId,
        nodeIds: [base.modelId, base.sourceId],
        acceptableIntermediateNodeIds: ['model.pkg.stage'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('finds the shortest alternate branch with stable lexicographic tie breaking', () => {
    const beforeNodes = [
      model(base.modelId, ['model.pkg.stage']),
      model('model.pkg.stage', [base.sourceId]),
    ];
    const headNodes = [
      model(base.modelId, ['model.pkg.z', 'model.pkg.a', 'model.pkg.stage']),
      model('model.pkg.stage', [base.sourceId]),
      model('model.pkg.z', [base.sourceId]),
      model('model.pkg.a', [base.sourceId]),
    ];
    const input = {
      before: { nodes: beforeNodes, sources: [source(base.sourceId)] },
      head: { nodes: headNodes, sources: [source(base.sourceId)] },
      requirements: [base],
      classifications: [classification(base.sourceId)],
    };
    expect(run(input).bypasses[0]?.nodeIds).toEqual([base.modelId, 'model.pkg.a', base.sourceId]);
    expect(
      run({
        ...input,
        head: { nodes: [...headNodes].reverse(), sources: [source(base.sourceId)] },
      }),
    ).toEqual(run(input));
  });

  it('accepts any listed intermediate and does not report a route using one of them', () => {
    const requirements = [
      { ...base, acceptableIntermediateNodeIds: ['model.pkg.stage', 'model.pkg.clean'] },
    ];
    const nodes = [
      model(base.modelId, ['model.pkg.stage', 'model.pkg.clean']),
      model('model.pkg.stage', [base.sourceId]),
      model('model.pkg.clean', [base.sourceId]),
    ];
    const result = run({
      before: { nodes, sources: [source(base.sourceId)] },
      head: { nodes, sources: [source(base.sourceId)] },
      requirements,
      classifications: [classification(base.sourceId)],
    });
    expect(result.bypasses).toEqual([]);
  });

  it('detects a route that omits every one of several acceptable intermediates', () => {
    const requirements = [
      { ...base, acceptableIntermediateNodeIds: ['model.pkg.stage', 'model.pkg.clean'] },
    ];
    const result = run({
      before: {
        nodes: [
          model(base.modelId, ['model.pkg.stage', 'model.pkg.clean']),
          model('model.pkg.stage', [base.sourceId]),
          model('model.pkg.clean', [base.sourceId]),
        ],
        sources: [source(base.sourceId)],
      },
      head: {
        nodes: [
          model(base.modelId, ['model.pkg.stage', 'model.pkg.clean', base.sourceId]),
          model('model.pkg.stage', [base.sourceId]),
          model('model.pkg.clean', [base.sourceId]),
        ],
        sources: [source(base.sourceId)],
      },
      requirements,
      classifications: [classification(base.sourceId)],
    });
    expect(result.bypasses[0]?.nodeIds).toEqual([base.modelId, base.sourceId]);
  });

  it('requires a previously reachable source and complete lineage on both sides', () => {
    const result = run({
      before: { nodes: [model(base.modelId)], sources: [source(base.sourceId)] },
      head: {
        nodes: [model(base.modelId, [base.sourceId])],
        sources: [source(base.sourceId)],
      },
      requirements: [base],
      classifications: [classification(base.sourceId)],
    });
    expect(result.bypasses).toEqual([]);

    const incomplete = run({
      before: {
        nodes: [
          model(base.modelId, ['model.pkg.stage']),
          model('model.pkg.stage', [base.sourceId]),
        ],
        sources: [source(base.sourceId)],
      },
      head: {
        nodes: [model(base.modelId), model('model.pkg.stage', [base.sourceId])],
        sources: [source(base.sourceId)],
      },
      requirements: [base],
      classifications: [classification(base.sourceId)],
    });
    expect(incomplete.bypasses).toEqual([]);
    expect(incomplete.diagnostics.map((item) => item.code)).toContain('incomplete-lineage');
  });

  it('does not report a bypass when the reachable source set changes', () => {
    const result = run({
      before: {
        nodes: [
          model(base.modelId, ['model.pkg.stage']),
          model('model.pkg.stage', [base.sourceId]),
        ],
        sources: [source(base.sourceId)],
      },
      head: {
        nodes: [
          model(base.modelId, ['model.pkg.stage', base.sourceId, 'source.pkg.other']),
          model('model.pkg.stage', [base.sourceId]),
        ],
        sources: [source(base.sourceId), source('source.pkg.other')],
      },
      requirements: [base],
      classifications: [classification(base.sourceId)],
    });
    expect(result.bypasses).toEqual([]);
  });

  it('withholds findings for cyclic lineage', () => {
    const beforeNodes = [
      model(base.modelId, ['model.pkg.stage']),
      model('model.pkg.stage', [base.sourceId]),
    ];
    const headNodes = [
      model(base.modelId, ['model.pkg.stage', base.sourceId, 'model.pkg.loop']),
      model('model.pkg.stage', [base.sourceId]),
      model('model.pkg.loop', [base.modelId]),
    ];
    const input = {
      before: { nodes: beforeNodes, sources: [source(base.sourceId)] },
      head: { nodes: headNodes, sources: [source(base.sourceId)] },
      requirements: [base],
      classifications: [classification(base.sourceId)],
    };
    const result = run(input);
    expect(result.bypasses).toEqual([]);
    expect(result.diagnostics).toContainEqual({
      modelId: base.modelId,
      sourceId: base.sourceId,
      code: 'incomplete-lineage',
      side: 'head',
    });
  });

  it('withholds findings for incomplete classifications', () => {
    const result = run({
      before: {
        nodes: [
          model(base.modelId, ['model.pkg.stage']),
          model('model.pkg.stage', [base.sourceId]),
        ],
        sources: [source(base.sourceId)],
      },
      head: {
        nodes: [
          model(base.modelId, ['model.pkg.stage', base.sourceId]),
          model('model.pkg.stage', [base.sourceId]),
        ],
        sources: [source(base.sourceId)],
      },
      requirements: [base],
      classifications: [classification(base.sourceId, false)],
    });
    expect(result.bypasses).toEqual([]);
    expect(result.diagnostics).toContainEqual({
      modelId: base.modelId,
      sourceId: base.sourceId,
      code: 'incomplete-classification',
    });
  });
});
