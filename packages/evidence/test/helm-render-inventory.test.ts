import { describe, expect, it } from 'vitest';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '2.1.0' };
const resource = (documentIndex: number, name: string, namespace = 'demo') => ({
  documentIndex,
  apiVersion: 'v1',
  kind: 'Pod',
  name,
  namespace,
});
const input = () => ({
  chart,
  renderRevision: 'render-42',
  completeness: 'complete' as const,
  templates: [
    {
      path: 'templates/workloads.yaml',
      documents: [resource(0, 'api', 'blue'), resource(1, 'api', 'green')],
    },
    { path: 'templates/config.yaml', documents: [resource(0, 'settings')] },
  ],
  validation: {
    chart,
    renderRevision: 'render-42',
    report: [
      { path: 'templates/workloads.yaml', ...resource(0, 'api', 'blue'), status: 'valid' as const },
      {
        path: 'templates/workloads.yaml',
        ...resource(1, 'api', 'green'),
        status: 'unsupported-schema' as const,
      },
    ],
  },
});

describe('Helm render inventory projection', () => {
  it('associates validation with chart and render revision and preserves per-document sources', () => {
    const result = projectHelmRenderInventory(input());
    expect(result.completeness).toBe('complete');
    expect(result.chart).toEqual(chart);
    expect(
      result.resources.map((entry) => [entry.name, entry.namespace, entry.status, entry.source]),
    ).toEqual([
      ['settings', 'demo', 'unknown', { templatePath: 'templates/config.yaml', documentIndex: 0 }],
      ['api', 'blue', 'valid', { templatePath: 'templates/workloads.yaml', documentIndex: 0 }],
      [
        'api',
        'green',
        'unsupported-schema',
        { templatePath: 'templates/workloads.yaml', documentIndex: 1 },
      ],
    ]);
    expect(result.resources.every((entry) => entry.evidenceLevel === 'static_tool')).toBe(true);
  });

  it('surfaces incomplete and failed renders independently of schema outcomes', () => {
    const data = input();
    expect(projectHelmRenderInventory({ ...data, completeness: 'incomplete' }).completeness).toBe(
      'incomplete',
    );
    expect(projectHelmRenderInventory({ ...data, completeness: 'failed' }).completeness).toBe(
      'failed',
    );
  });

  it('rejects validation from another revision or chart before projecting it', () => {
    const data = input();
    expect(() =>
      projectHelmRenderInventory({
        ...data,
        validation: { ...data.validation, renderRevision: 'render-41' },
      }),
    ).toThrow();
    expect(() =>
      projectHelmRenderInventory({
        ...data,
        validation: { ...data.validation, chart: { ...chart, version: '2.0.0' } },
      }),
    ).toThrow();
  });

  it('rejects conflicting identities for one template document', () => {
    const data = input();
    expect(() =>
      projectHelmRenderInventory({
        ...data,
        validation: {
          ...data.validation,
          report: [
            ...data.validation.report,
            {
              path: 'templates/workloads.yaml',
              ...resource(0, 'different', 'blue'),
              status: 'valid',
            },
          ],
        },
      }),
    ).toThrow();
  });

  it('bounds input and returns only normalized observations and references', () => {
    const data = input();
    const result = projectHelmRenderInventory({
      ...data,
      chart: Object.assign({ ...chart }, { privateNote: 'sensitive chart metadata' }),
      validation: {
        ...data.validation,
        report: data.validation.report.map((entry) => ({
          ...entry,
          body: 'raw rendered manifest',
        })),
      },
    });
    expect(JSON.stringify(result)).not.toMatch(/sensitive chart metadata|raw rendered manifest/);
    expect(() =>
      projectHelmRenderInventory({ ...data, templates: Array(10001).fill(data.templates[0]) }),
    ).toThrow();
    expect(() =>
      projectHelmRenderInventory({
        ...data,
        validation: { ...data.validation, report: Array(10001).fill(data.validation.report[0]) },
      }),
    ).toThrow();
  });
});
