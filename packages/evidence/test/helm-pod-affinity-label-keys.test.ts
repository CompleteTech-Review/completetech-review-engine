import { describe, expect, it } from 'vitest';
import { inspectHelmPodAffinityLabelKeys } from '../src/helm-pod-affinity-label-keys.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '2.1.0' };
const project = (documents: { kind: string; name: string; documentIndex: number }[]) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: 'render-1',
    completeness: 'complete',
    templates: [
      {
        path: 'templates/workloads.yaml',
        documents: documents.map((d) => ({ ...d, apiVersion: 'apps/v1', namespace: 'demo' })),
      },
    ],
    validation: { chart, renderRevision: 'render-1', report: [] },
  });

const terms = [
  {
    relation: 'podAffinity' as const,
    requirement: 'required' as const,
    matchLabelKeys: ['present', 'empty', 'missing'],
    mismatchLabelKeys: ['other'],
  },
  {
    relation: 'podAntiAffinity' as const,
    requirement: 'preferred' as const,
    matchLabelKeys: ['shared', 'missing'],
    mismatchLabelKeys: ['shared'],
  },
];
const workload = (
  name: string,
  templateLabels: Record<string, string>,
  podAffinityTerms = terms,
) => ({
  apiVersion: 'apps/v1',
  kind: 'Deployment' as const,
  name,
  namespace: 'demo',
  templateLabels,
  templateLabelsComplete: true,
  terms: podAffinityTerms,
});

describe('Helm pod affinity label keys', () => {
  it('reports absent keys and incompatible-list overlap per exact term and source', () => {
    const result = inspectHelmPodAffinityLabelKeys({
      inventory: project([{ kind: 'Deployment', name: 'api', documentIndex: 0 }]),
      workloads: [workload('api', { present: 'yes', empty: '', other: 'yes' })],
    });
    expect(result.findings).toEqual([
      expect.objectContaining({
        code: 'template-label-key-absent',
        key: 'missing',
        termIndex: 0,
        requirement: 'required',
        templatePath: 'templates/workloads.yaml',
        documentIndex: 0,
      }),
      expect.objectContaining({
        code: 'template-label-key-absent',
        key: 'missing',
        termIndex: 1,
        requirement: 'preferred',
      }),
      expect.objectContaining({
        code: 'template-label-key-absent',
        key: 'shared',
        termIndex: 1,
        requirement: 'preferred',
      }),
      expect.objectContaining({
        code: 'incompatible-key-overlap',
        key: 'shared',
        termIndex: 1,
        requirement: 'preferred',
      }),
    ]);
    expect(result.findings.some((item) => item.key === 'empty')).toBe(false);
  });

  it('uses only that workload’s complete pod template labels, not metadata or other documents', () => {
    const inventory = project([
      { kind: 'Deployment', name: 'api', documentIndex: 0 },
      { kind: 'Deployment', name: 'other', documentIndex: 1 },
    ]);
    const result = inspectHelmPodAffinityLabelKeys({
      inventory,
      workloads: [workload('api', {}), workload('other', { shared: 'other' }, [])],
    });
    expect(result.findings.filter((item) => item.key === 'shared')).toHaveLength(2);
    expect(result.findings.find((item) => item.key === 'shared')?.name).toBe('api');
  });

  it('keeps unknown template labels unassessed and reports missing workload data', () => {
    const result = inspectHelmPodAffinityLabelKeys({
      inventory: project([
        { kind: 'Deployment', name: 'unknown', documentIndex: 0 },
        { kind: 'Deployment', name: 'unobserved', documentIndex: 1 },
      ]),
      workloads: [{ ...workload('unknown', {}), templateLabelsComplete: false }],
    });
    expect(result.findings).toEqual([]);
    expect(result.unassessed.map((item) => item.code).sort()).toEqual([
      'render-data-unavailable',
      'template-labels-incomplete',
    ]);
  });

  it('rejects duplicate or unbound observations and does not inspect incomplete renders', () => {
    const inventory = project([{ kind: 'Deployment', name: 'api', documentIndex: 0 }]);
    expect(() =>
      inspectHelmPodAffinityLabelKeys({
        inventory,
        workloads: [workload('api', {}), workload('api', {})],
      }),
    ).toThrow();
    expect(() =>
      inspectHelmPodAffinityLabelKeys({ inventory, workloads: [workload('missing', {})] }),
    ).toThrow();
    const incomplete = projectHelmRenderInventory({
      chart,
      renderRevision: 'render-1',
      completeness: 'incomplete',
      templates: [
        {
          path: 'templates/workloads.yaml',
          documents: [
            {
              apiVersion: 'apps/v1',
              kind: 'Deployment',
              name: 'api',
              namespace: 'demo',
              documentIndex: 0,
            },
          ],
        },
      ],
      validation: { chart, renderRevision: 'render-1', report: [] },
    });
    expect(
      inspectHelmPodAffinityLabelKeys({ inventory: incomplete, workloads: [] }).findings,
    ).toEqual([]);
  });
});
