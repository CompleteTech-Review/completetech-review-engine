import { describe, expect, it } from 'vitest';
import { compareHelmResourceLoss } from '../src/helm-resource-loss.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '2.1.0' };
const resource = (documentIndex: number, name: string, namespace = 'demo') => ({
  documentIndex,
  apiVersion: 'v1',
  kind: 'Pod',
  name,
  namespace,
});
const project = (
  revision: string,
  documents: ReturnType<typeof resource>[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
  version = chart.version,
) =>
  projectHelmRenderInventory({
    chart: { ...chart, version },
    renderRevision: revision,
    completeness,
    templates: [{ path: 'templates/workloads.yaml', documents }],
    validation: {
      chart: { ...chart, version },
      renderRevision: revision,
      report: [],
    },
  });
const compare = (
  before: ReturnType<typeof project>,
  after: ReturnType<typeof project>,
  beforeContext = 'prod-values-v1',
  afterContext = beforeContext,
) =>
  compareHelmResourceLoss({
    before,
    after,
    renderContext: { before: beforeContext, after: afterContext },
  });

describe('Helm resource loss comparison', () => {
  it('reports absent identities with the original source and permits chart versions and revisions to change', () => {
    const result = compare(
      project('render-old', [resource(0, 'kept'), resource(1, 'removed')]),
      project('render-new', [resource(4, 'kept')], 'complete', '3.0.0'),
    );
    expect(result.losses).toEqual([
      {
        code: 'resource-absent',
        apiVersion: 'v1',
        kind: 'Pod',
        name: 'removed',
        namespace: 'demo',
        source: { templatePath: 'templates/workloads.yaml', documentIndex: 1 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('treats namespace changes as distinct identities', () => {
    const result = compare(
      project('render-old', [resource(0, 'api', 'blue')]),
      project('render-new', [resource(0, 'api', 'green')]),
    );
    expect(result.losses.map((loss) => [loss.name, loss.namespace])).toEqual([['api', 'blue']]);
  });

  it('ignores reordered documents and a retained resource at a different index', () => {
    const result = compare(
      project('render-old', [resource(0, 'api'), resource(1, 'worker')]),
      project('render-new', [resource(9, 'worker'), resource(3, 'api')]),
    );
    expect(result.losses).toEqual([]);
  });

  it('does not report losses from failed or incomplete renders', () => {
    const before = project('render-old', [resource(0, 'api')]);
    for (const completeness of ['failed', 'incomplete'] as const) {
      const result = compare(before, project('render-new', [], completeness));
      expect(result.losses).toEqual([]);
      expect(result.diagnostics).toEqual([
        { code: 'render-unavailable', evidenceLevel: 'static_tool' },
      ]);
    }
  });

  it('requires explicitly matching render contexts and chart names', () => {
    const before = project('render-old', [resource(0, 'api')]);
    expect(compare(before, project('render-new', []), 'context-a', 'context-b').losses).toEqual([]);
    expect(() =>
      compare(
        before,
        projectHelmRenderInventory({
          chart: { name: 'other', version: '2.1.0' },
          renderRevision: 'render-new',
          completeness: 'complete',
          templates: [],
          validation: {
            chart: { name: 'other', version: '2.1.0' },
            renderRevision: 'render-new',
            report: [],
          },
        }),
      ),
    ).toThrow();
  });

  it('rejects duplicate resource identities and inconsistent validation revisions', () => {
    const duplicate = project('render-old', [resource(0, 'api'), resource(1, 'api')]);
    expect(() => compare(duplicate, project('render-new', []))).toThrow();
    expect(() =>
      projectHelmRenderInventory({
        chart,
        renderRevision: 'render-old',
        completeness: 'complete',
        templates: [{ path: 'templates/workloads.yaml', documents: [resource(0, 'api')] }],
        validation: { chart, renderRevision: 'other-revision', report: [] },
      }),
    ).toThrow();
  });
});
