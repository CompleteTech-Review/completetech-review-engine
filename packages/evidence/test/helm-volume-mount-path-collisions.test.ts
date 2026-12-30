import { describe, expect, it } from 'vitest';
import { checkHelmVolumeMountPathCollisions } from '../src/helm-volume-mount-path-collisions.js';

const chart = { name: 'shop', version: '2.1.0' };

const deployment = (
  name: string,
  namespace: string,
  containers: unknown[],
  volumes: unknown[] = [],
) => ({
  apiVersion: 'apps/v1',
  kind: 'Deployment',
  metadata: { name, namespace },
  spec: { template: { spec: { containers, volumes } } },
});

const check = (
  documents: readonly unknown[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  checkHelmVolumeMountPathCollisions({
    chart,
    renderRevision: 'render-42',
    completeness,
    templates: [{ path: 'templates/workloads.yaml', documents }],
  });

describe('Helm volume mount path collisions', () => {
  it('reports two existing volumes mounted at the exact same path with full workload identity', () => {
    const result = check([
      deployment(
        'api',
        'prod',
        [
          {
            name: 'app',
            volumeMounts: [
              { name: 'config', mountPath: '/etc/app' },
              { name: 'secrets', mountPath: '/etc/app' },
            ],
          },
        ],
        [
          { name: 'config', configMap: { name: 'api-config' } },
          { name: 'secrets', secret: { secretName: 'api-secret' } },
        ],
      ),
    ]);

    expect(result.findings).toEqual([
      {
        code: 'duplicate-volume-mount-path',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/workloads.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api', namespace: 'prod' },
        container: { group: 'containers', index: 0, name: 'app' },
        mountPath: '/etc/app',
        mountNames: ['config', 'secrets'],
        mountIndexes: [0, 1],
      },
    ]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('reports duplicate entries for one volume, but keeps nested and separate container paths distinct', () => {
    const result = check([
      deployment('api', 'prod', [
        {
          name: 'app',
          volumeMounts: [
            { name: 'cache', mountPath: '/data' },
            { name: 'cache', mountPath: '/data' },
            { name: 'nested', mountPath: '/data/cache' },
          ],
        },
        { name: 'sidecar', volumeMounts: [{ name: 'other', mountPath: '/data' }] },
      ]),
    ]);

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      mountPath: '/data',
      container: { group: 'containers', index: 0, name: 'app' },
      mountNames: ['cache', 'cache'],
      mountIndexes: [0, 1],
    });
  });

  it('preserves identical workload names in separate namespaces and inspects init containers', () => {
    const result = check([
      deployment('worker', 'east', [
        {
          name: 'app',
          volumeMounts: [
            { name: 'a', mountPath: '/shared' },
            { name: 'b', mountPath: '/shared' },
          ],
        },
      ]),
      {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: { name: 'worker', namespace: 'west' },
        spec: {
          template: {
            spec: {
              initContainers: [
                {
                  name: 'setup',
                  volumeMounts: [
                    { name: 'x', mountPath: '/init' },
                    { name: 'y', mountPath: '/init' },
                  ],
                },
              ],
            },
          },
        },
      },
    ]);

    expect(
      result.findings.map(({ resource, container }) => [
        resource.name,
        resource.namespace,
        container.group,
      ]),
    ).toEqual([
      ['worker', 'east', 'containers'],
      ['worker', 'west', 'initContainers'],
    ]);
  });

  it('distinguishes incomplete render input from a clean complete result', () => {
    const documents = [
      deployment('api', 'prod', [
        {
          name: 'app',
          volumeMounts: [
            { name: 'a', mountPath: '/same' },
            { name: 'b', mountPath: '/same' },
          ],
        },
      ]),
    ];
    const incomplete = check(documents, 'incomplete');
    expect(incomplete.findings).toEqual([]);
    expect(incomplete.diagnostics).toEqual([
      { code: 'render-incomplete', evidenceLevel: 'static_tool' },
    ]);
    expect(check([]).diagnostics).toEqual([]);
    expect(check([]).findings).toEqual([]);
  });
});
