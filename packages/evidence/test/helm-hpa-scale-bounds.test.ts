import { describe, expect, it } from 'vitest';
import { inspectHelmHpaScaleBounds } from '../src/helm-hpa-scale-bounds.js';

const chart = { name: 'shop', version: '1.0.0' };
const resource = (
  documentIndex: number,
  apiVersion: string,
  kind: string,
  name: string,
  namespace: string,
) => ({
  documentIndex,
  apiVersion,
  kind,
  name,
  namespace,
});
const run = (
  workloads: { path: string; resource: ReturnType<typeof resource>; replicas?: unknown }[],
  hpas: {
    path: string;
    resource: ReturnType<typeof resource>;
    minReplicas?: unknown;
    maxReplicas?: unknown;
    scaleTargetRef?: unknown;
  }[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) => {
  const entries = [...workloads, ...hpas];
  const byPath = new Map<string, ReturnType<typeof resource>[]>();
  for (const { path, resource } of entries)
    byPath.set(path, [...(byPath.get(path) ?? []), resource]);
  const templates = [...byPath].map(([path, documents]) => ({ path, documents }));
  const details = entries.map(({ path, resource, ...detail }) => ({
    templatePath: path,
    documentIndex: resource.documentIndex,
    ...detail,
  }));
  return inspectHelmHpaScaleBounds({
    inventory: {
      chart,
      renderRevision: 'render-1',
      completeness,
      templates,
      validation: { chart, renderRevision: 'render-1', report: [] },
    },
    documents: details,
  });
};
const workload = (replicas: unknown, namespace = 'blue', index = 0, name = 'api') => ({
  path: `templates/${namespace}-workload.yaml`,
  resource: resource(index, 'apps/v1', 'Deployment', name, namespace),
  replicas,
});
const hpa = (namespace = 'blue', index = 0, name = 'api-hpa', targetName = 'api') => ({
  path: `templates/${namespace}-hpa.yaml`,
  resource: resource(index, 'autoscaling/v2', 'HorizontalPodAutoscaler', name, namespace),
  minReplicas: 2,
  maxReplicas: 5,
  scaleTargetRef: { apiVersion: 'apps/v1', kind: 'Deployment', name: targetName },
});

describe('Helm HPA scale bounds', () => {
  it('accepts both exact bounds and reports explicit values above and below them with both locations', () => {
    for (const count of [2, 5]) expect(run([workload(count)], [hpa()]).findings).toEqual([]);
    const result = run(
      [workload(1), workload(6, 'green', 0, 'worker')],
      [hpa(), hpa('green', 0, 'worker-hpa', 'worker')],
    );
    expect(
      result.findings.map((finding) => [
        finding.replicas,
        finding.workloadLocation,
        finding.hpaLocation,
      ]),
    ).toEqual([
      [
        1,
        { templatePath: 'templates/blue-workload.yaml', documentIndex: 0 },
        { templatePath: 'templates/blue-hpa.yaml', documentIndex: 0 },
      ],
      [
        6,
        { templatePath: 'templates/green-workload.yaml', documentIndex: 0 },
        { templatePath: 'templates/green-hpa.yaml', documentIndex: 0 },
      ],
    ]);
  });

  it('matches namespace and target kind, API group, and name rather than name alone', () => {
    const h = {
      ...hpa(),
      scaleTargetRef: { apiVersion: 'apps/v1', kind: 'StatefulSet', name: 'api' },
    };
    expect(run([workload(8)], [h]).findings).toEqual([]);
    expect(run([workload(8, 'green')], [h]).unresolved).toContainEqual(
      expect.objectContaining({ code: 'target-not-found' }),
    );
  });

  it('supports zero replicas and leaves omitted, ambiguous, duplicate, and incomplete inputs unresolved', () => {
    const zeroBounds = { ...hpa(), minReplicas: 0 };
    expect(run([workload(0)], [zeroBounds]).findings).toEqual([]);
    expect(run([workload(0)], [{ ...hpa(), minReplicas: undefined }]).unresolved).toContainEqual(
      expect.objectContaining({ code: 'missing-explicit-bound' }),
    );
    const duplicate = run([workload(8), workload(8, 'blue', 1)], [hpa()]);
    expect(duplicate.findings).toEqual([]);
    expect(duplicate.unresolved).toContainEqual(
      expect.objectContaining({ code: 'ambiguous-target' }),
    );
    const duplicateHpa = run([workload(8)], [hpa(), hpa('blue', 1)]);
    expect(duplicateHpa.findings).toEqual([]);
    expect(duplicateHpa.unresolved).toContainEqual(
      expect.objectContaining({ code: 'duplicate-hpa-document' }),
    );
    const failed = run([workload(8)], [hpa()], 'failed');
    expect(failed.findings).toEqual([]);
    expect(failed.unresolved).toEqual([{ code: 'render-unavailable' }]);
  });
});
