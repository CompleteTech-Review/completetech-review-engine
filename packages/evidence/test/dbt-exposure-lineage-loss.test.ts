import { describe, expect, it } from 'vitest';
import { projectDbtExposureLineageLoss } from '../src/dbt-exposure-lineage-loss.js';

const model = (unique_id: string, nodes: string[] = []) => ({
  unique_id,
  resource_type: 'model',
  depends_on: { nodes },
});
const exposure = (unique_id: string, nodes: string[]) => ({
  unique_id,
  resource_type: 'exposure',
  depends_on: { nodes },
});
const source = (unique_id: string) => ({ unique_id });
const manifest = (nodes: unknown[], sources: unknown[]) => ({ nodes, sources });
const project = (before: ReturnType<typeof manifest>, after: ReturnType<typeof manifest>, exposureIds: string[]) =>
  projectDbtExposureLineageLoss({ before, after, exposureIds } as never);

describe('dbt exposure lineage loss', () => {
  it('does not report a source lost when one route in a diamond remains', () => {
    const before = manifest([
      exposure('exposure.pkg.report', ['model.pkg.left', 'model.pkg.right']),
      model('model.pkg.left', ['source.pkg.raw']),
      model('model.pkg.right', ['source.pkg.raw']),
    ], [source('source.pkg.raw')]);
    const after = manifest([
      exposure('exposure.pkg.report', ['model.pkg.left', 'model.pkg.right']),
      model('model.pkg.left'),
      model('model.pkg.right', ['source.pkg.raw']),
    ], [source('source.pkg.raw')]);
    expect(project(before, after, ['exposure.pkg.report']).exposures[0]?.lostSources).toEqual([]);
  });

  it('reports a redirected intermediate model with an example prior path and qualified IDs', () => {
    const before = manifest([
      exposure('exposure.pkg.report', ['model.pkg.parent']),
      model('model.pkg.parent', ['model.pkg.stage']),
      model('model.pkg.stage', ['source.alpha.orders']),
    ], [source('source.alpha.orders'), source('source.beta.orders')]);
    const after = manifest([
      exposure('exposure.pkg.report', ['model.pkg.parent']),
      model('model.pkg.parent', ['model.pkg.stage']),
      model('model.pkg.stage', ['source.beta.orders']),
    ], [source('source.alpha.orders'), source('source.beta.orders')]);
    expect(project(before, after, ['exposure.pkg.report']).exposures[0]?.lostSources).toEqual([{
      source_id: 'source.alpha.orders',
      exposure_id: 'exposure.pkg.report',
      prior_path: ['exposure.pkg.report', 'model.pkg.parent', 'model.pkg.stage', 'source.alpha.orders'],
      evidenceLevel: 'model_inferred',
    }]);
  });

  it('compares package-qualified source IDs when names are the same', () => {
    const before = manifest([
      exposure('exposure.pkg.report', ['model.pkg.parent']),
      model('model.pkg.parent', ['source.alpha.orders']),
    ], [source('source.alpha.orders'), source('source.beta.orders')]);
    const after = manifest([
      exposure('exposure.pkg.report', ['model.pkg.parent']),
      model('model.pkg.parent', ['source.beta.orders']),
    ], [source('source.alpha.orders'), source('source.beta.orders')]);
    expect(project(before, after, ['exposure.pkg.report']).exposures[0]?.lostSources[0]?.source_id)
      .toBe('source.alpha.orders');
  });

  it('does not assert loss when a cycle, missing node, or incomplete dependency makes traversal uncertain', () => {
    const before = manifest([
      exposure('exposure.pkg.report', ['model.pkg.parent']),
      model('model.pkg.parent', ['source.pkg.raw']),
    ], [source('source.pkg.raw')]);
    for (const parentNodes of [['model.pkg.absent'], ['model.pkg.loop']]) {
      const after = manifest([
        exposure('exposure.pkg.report', ['model.pkg.parent']),
        model('model.pkg.parent', parentNodes),
        ...(parentNodes[0] === 'model.pkg.loop' ? [model('model.pkg.loop', ['model.pkg.parent'])] : []),
      ], []);
      const result = project(before, after, ['exposure.pkg.report']);
      expect(result.exposures[0]?.lostSources).toEqual([]);
      expect(result.exposures[0]?.complete).toBe(false);
    }
    const incomplete = manifest([
      exposure('exposure.pkg.report', ['model.pkg.parent']),
      { unique_id: 'model.pkg.parent', resource_type: 'model' },
    ], []);
    expect(project(before, incomplete, ['exposure.pkg.report']).exposures[0]?.lostSources).toEqual([]);
  });

  it('does not report loss when traversal reaches its bound', () => {
    const branches = Array.from({ length: 1000 }, (_, i) => `model.pkg.branch-${i}`);
    const leaves = Array.from({ length: 10 }, (_, i) => `model.pkg.leaf-${i}`);
    const before = manifest([
      exposure('exposure.pkg.report', ['model.pkg.parent']),
      model('model.pkg.parent', ['source.pkg.raw']),
    ], [source('source.pkg.raw')]);
    const after = manifest([
      exposure('exposure.pkg.report', branches),
      ...branches.map((id) => model(id, leaves)),
      ...leaves.map((id) => model(id)),
    ], []);
    const result = project(before, after, ['exposure.pkg.report']);
    expect(result.exposures[0]?.complete).toBe(false);
    expect(result.exposures[0]?.lostSources).toEqual([]);
    expect(result.exposures[0]?.diagnostics.some((item) => item.code === 'traversal-limit')).toBe(true);
  });
});
