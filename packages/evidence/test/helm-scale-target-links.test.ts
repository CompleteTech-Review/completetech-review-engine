import { describe, expect, it } from 'vitest';
import {
  linkHelmScaleTargets,
  type HelmScaleTargetReference,
} from '../src/helm-scale-target-links.js';

const chart = { name: 'shop', version: '1.0.0' };
const workload = (kind: string, name: string, namespace: string) => ({
  apiVersion: 'apps/v1',
  kind,
  metadata: { name, namespace },
  spec: {},
});
const hpa = (
  targetKind = 'Deployment',
  targetName = 'api',
  namespace = 'blue',
  ownership: 'chart' | 'external' = 'chart',
): HelmScaleTargetReference => ({
  templatePath: 'templates/hpa.yaml',
  documentIndex: 0,
  hpa: {
    apiVersion: 'autoscaling/v2',
    kind: 'HorizontalPodAutoscaler',
    name: 'api-hpa',
    namespace,
  },
  scaleTargetRef: { apiVersion: 'apps/v1', kind: targetKind, name: targetName },
  ownership,
});
const run = (
  templates: { path: string; documents: unknown[] }[],
  references = [hpa()],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) => linkHelmScaleTargets({ chart, renderRevision: 'r1', completeness, templates, references });
const baseTemplates = (extra: unknown[] = []) => [
  { path: 'templates/workload.yaml', documents: [workload('Deployment', 'api', 'blue'), ...extra] },
  {
    path: 'templates/hpa.yaml',
    documents: [
      {
        apiVersion: 'autoscaling/v2',
        kind: 'HorizontalPodAutoscaler',
        metadata: { name: 'api-hpa' },
      },
    ],
  },
];

describe('Helm HPA scale target links', () => {
  it('matches the complete identity, including namespace, API version, kind and name', () => {
    expect(run(baseTemplates()).observations[0]?.status).toBe('linked');
    const namespaces = run([
      { path: 'templates/workload.yaml', documents: [workload('Deployment', 'api', 'green')] },
      baseTemplates()[1]!,
    ]);
    expect(namespaces.observations[0]?.status).toBe('missing-chart-target');
    expect(run(baseTemplates(), [hpa('StatefulSet')]).observations[0]?.status).toBe(
      'missing-chart-target',
    );
    const apiVersionMismatch = {
      ...hpa(),
      scaleTargetRef: { ...hpa().scaleTargetRef, apiVersion: 'apps/v1beta1' },
    };
    expect(run(baseTemplates(), [apiVersionMismatch]).observations[0]?.status).toBe(
      'missing-chart-target',
    );
    expect(run(baseTemplates(), [hpa('Deployment', 'gone')]).observations[0]?.status).toBe(
      'missing-chart-target',
    );
  });

  it('keeps source bindings stable when templates are reordered', () => {
    const forward = run(baseTemplates()).observations;
    const reverse = run(baseTemplates().reverse()).observations;
    expect(reverse).toEqual(forward);
    expect(reverse[0]?.targetSource).toEqual({
      templatePath: 'templates/workload.yaml',
      documentIndex: 0,
    });
  });

  it('reports a chart-owned target removed from a later complete render', () => {
    const before = run(baseTemplates());
    const after = run(
      [{ path: 'templates/workload.yaml', documents: [] }, baseTemplates()[1]!],
      [hpa()],
    );
    expect(before.observations[0]?.status).toBe('linked');
    expect(after.observations[0]?.status).toBe('missing-chart-target');
  });

  it('leaves external, unresolved namespace, duplicate and partial render cases inconclusive as appropriate', () => {
    expect(
      run(baseTemplates(), [hpa('Deployment', 'api', 'blue', 'external')]).observations[0]?.status,
    ).toBe('external-target');
    const unresolved = hpa();
    const { namespace: _namespace, ...hpaWithoutNamespace } = unresolved.hpa;
    const noNamespace = { ...unresolved, hpa: hpaWithoutNamespace };
    expect(run(baseTemplates(), [noNamespace]).observations[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'namespace-unresolved',
    });
    expect(
      run(baseTemplates([workload('Deployment', 'api', 'blue')])).observations[0],
    ).toMatchObject({ status: 'inconclusive', reason: 'duplicate-target-identity' });
    expect(run(baseTemplates(), [hpa()], 'incomplete').observations[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'render-unavailable',
    });
  });

  it('validates caller source locations and rejects duplicate declarations', () => {
    expect(() => run(baseTemplates(), [hpa(), hpa()])).toThrow('invalid normalized input');
    expect(() => run(baseTemplates(), [{ ...hpa(), documentIndex: 8 }])).toThrow(
      'invalid normalized input',
    );
  });
});
