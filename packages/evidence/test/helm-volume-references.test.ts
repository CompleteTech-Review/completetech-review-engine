import { describe, expect, it } from 'vitest';
import { HELM_VOLUME_LIMITS, validateHelmVolumeReferences } from '../src/helm-volume-references.js';

const chart = { name: 'shop', version: '2.1.0' };

const deployment = (
  name: string,
  options: {
    namespace?: string;
    volumes?: unknown[];
    containers?: unknown[];
    initContainers?: unknown[];
  } = {},
) => ({
  apiVersion: 'apps/v1',
  kind: 'Deployment',
  metadata: {
    name,
    ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
  },
  spec: {
    template: {
      spec: {
        ...(options.volumes === undefined ? {} : { volumes: options.volumes }),
        ...(options.containers === undefined ? {} : { containers: options.containers }),
        ...(options.initContainers === undefined ? {} : { initContainers: options.initContainers }),
      },
    },
  },
});

const validate = (
  templates: { readonly path: string; readonly documents: readonly unknown[] }[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
  renderRevision = 'render-42',
) =>
  validateHelmVolumeReferences({
    chart,
    renderRevision,
    completeness,
    templates,
  });

describe('Helm volume reference validation', () => {
  it('accepts valid shared mounts across ordinary and init containers', () => {
    const result = validate([
      {
        path: 'templates/deployment.yaml',
        documents: [
          deployment('api', {
            namespace: 'prod',
            volumes: [
              { name: 'config', configMap: { name: 'api-config' } },
              { name: 'cache', emptyDir: {} },
            ],
            initContainers: [
              {
                name: 'seed',
                volumeMounts: [{ name: 'cache', mountPath: '/var/cache/seed' }],
              },
            ],
            containers: [
              {
                name: 'app',
                volumeMounts: [
                  { name: 'config', mountPath: '/etc/api' },
                  { name: 'cache', mountPath: '/var/cache/app' },
                ],
              },
              {
                name: 'sidecar',
                volumeMounts: [{ name: 'config', mountPath: '/etc/sidecar' }],
              },
            ],
          }),
        ],
      },
    ]);

    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports a dangling mount even when another workload declares a similarly named volume', () => {
    const result = validate([
      {
        path: 'templates/workloads.yaml',
        documents: [
          deployment('provider', {
            namespace: 'prod',
            volumes: [{ name: 'shared-data', emptyDir: {} }],
            containers: [
              {
                name: 'writer',
                volumeMounts: [{ name: 'shared-data', mountPath: '/data' }],
              },
            ],
          }),
          deployment('consumer', {
            namespace: 'prod',
            volumes: [{ name: 'other', emptyDir: {} }],
            containers: [
              {
                name: 'reader',
                volumeMounts: [{ name: 'shared-data', mountPath: '/data' }],
              },
            ],
          }),
        ],
      },
    ]);

    expect(result.findings).toEqual([
      {
        code: 'dangling-volume-mount',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/workloads.yaml',
        documentIndex: 1,
        resource: {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          name: 'consumer',
          namespace: 'prod',
        },
        container: {
          group: 'containers',
          index: 0,
          name: 'reader',
        },
        mountName: 'shared-data',
        mountPath: '/data',
      },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports missing declarations in init containers and when volumes array is omitted', () => {
    const result = validate([
      {
        path: 'templates/pod.yaml',
        documents: [
          {
            apiVersion: 'v1',
            kind: 'Pod',
            metadata: { name: 'runner' },
            spec: {
              initContainers: [
                {
                  name: 'bootstrap',
                  volumeMounts: [{ name: 'missing-init', mountPath: '/init' }],
                },
              ],
              containers: [
                {
                  name: 'main',
                  volumeMounts: [{ name: 'missing-main', mountPath: '/main' }],
                },
              ],
            },
          },
        ],
      },
    ]);

    expect(result.findings).toEqual([
      {
        code: 'dangling-volume-mount',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/pod.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'v1', kind: 'Pod', name: 'runner' },
        container: { group: 'containers', index: 0, name: 'main' },
        mountName: 'missing-main',
        mountPath: '/main',
      },
      {
        code: 'dangling-volume-mount',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/pod.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'v1', kind: 'Pod', name: 'runner' },
        container: { group: 'initContainers', index: 0, name: 'bootstrap' },
        mountName: 'missing-init',
        mountPath: '/init',
      },
    ]);
  });

  it('supports Job, CronJob, DaemonSet, ReplicaSet and multiple documents across templates', () => {
    const result = validate([
      {
        path: 'templates/batch.yaml',
        documents: [
          {
            apiVersion: 'batch/v1',
            kind: 'Job',
            metadata: { name: 'migrate' },
            spec: {
              template: {
                spec: {
                  containers: [
                    {
                      name: 'job',
                      volumeMounts: [{ name: 'job-secret', mountPath: '/secrets' }],
                    },
                  ],
                },
              },
            },
          },
          {
            apiVersion: 'batch/v1',
            kind: 'CronJob',
            metadata: { name: 'nightly', namespace: 'ops' },
            spec: {
              jobTemplate: {
                spec: {
                  template: {
                    spec: {
                      containers: [
                        {
                          name: 'cron',
                          volumeMounts: [{ name: 'cron-cfg', mountPath: '/cfg' }],
                        },
                      ],
                    },
                  },
                },
              },
            },
          },
        ],
      },
      {
        path: 'templates/daemons.yaml',
        documents: [
          {
            apiVersion: 'apps/v1',
            kind: 'DaemonSet',
            metadata: { name: 'agent' },
            spec: {
              template: {
                spec: {
                  containers: [
                    {
                      name: 'agent',
                      volumeMounts: [{ name: 'host-logs', mountPath: '/logs' }],
                    },
                  ],
                },
              },
            },
          },
          {
            apiVersion: 'apps/v1',
            kind: 'ReplicaSet',
            metadata: { name: 'rs-api' },
            spec: {
              template: {
                spec: {
                  containers: [
                    {
                      name: 'api',
                      volumeMounts: [{ name: 'rs-vol', mountPath: '/vol' }],
                    },
                  ],
                },
              },
            },
          },
          {
            apiVersion: 'v1',
            kind: 'Service',
            metadata: { name: 'svc' },
            spec: { selector: { app: 'api' } },
          },
        ],
      },
    ]);

    expect(result.findings.map((finding) => [finding.resource.kind, finding.mountName])).toEqual([
      ['Job', 'job-secret'],
      ['CronJob', 'cron-cfg'],
      ['DaemonSet', 'host-logs'],
      ['ReplicaSet', 'rs-vol'],
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('excludes StatefulSet generated claims unless unmatched by both volumes and volumeClaimTemplates', () => {
    const result = validate([
      {
        path: 'templates/statefulset.yaml',
        documents: [
          {
            apiVersion: 'apps/v1',
            kind: 'StatefulSet',
            metadata: { name: 'db', namespace: 'data' },
            spec: {
              volumeClaimTemplates: [{ metadata: { name: 'pgdata' } }],
              template: {
                spec: {
                  volumes: [{ name: 'config', configMap: { name: 'db-config' } }],
                  containers: [
                    {
                      name: 'postgres',
                      volumeMounts: [
                        { name: 'pgdata', mountPath: '/var/lib/postgresql/data' },
                        { name: 'config', mountPath: '/etc/postgresql' },
                        { name: 'missing-extra', mountPath: '/extra' },
                      ],
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    ]);

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.mountName).toBe('missing-extra');
    expect(result.diagnostics).toEqual([
      {
        code: 'statefulset-claim-excluded',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/statefulset.yaml',
        documentIndex: 0,
        resource: {
          apiVersion: 'apps/v1',
          kind: 'StatefulSet',
          name: 'db',
          namespace: 'data',
        },
        container: { group: 'containers', index: 0, name: 'postgres' },
        mountName: 'pgdata',
      },
    ]);
  });

  it('treats failed and incomplete (partial) renders conservatively without definite misses', () => {
    const templates = [
      {
        path: 'templates/deployment.yaml',
        documents: [
          deployment('api', {
            containers: [
              {
                name: 'app',
                volumeMounts: [{ name: 'missing', mountPath: '/missing' }],
              },
            ],
          }),
        ],
      },
    ];

    const failed = validate(templates, 'failed');
    expect(failed.findings).toEqual([]);
    expect(failed.diagnostics).toEqual([{ code: 'render-failed', evidenceLevel: 'static_tool' }]);
    expect(failed.evidenceCeiling).toBe('static_tool');

    const incomplete = validate(templates, 'incomplete');
    expect(incomplete.findings).toEqual([]);
    expect(incomplete.diagnostics).toEqual([
      { code: 'render-incomplete', evidenceLevel: 'static_tool' },
    ]);
    expect(incomplete.evidenceCeiling).toBe('static_tool');
  });

  it('treats duplicate volume names conservatively and suppresses definite misses for that pod spec', () => {
    const result = validate([
      {
        path: 'templates/deployment.yaml',
        documents: [
          deployment('dup-api', {
            volumes: [
              { name: 'cfg', configMap: { name: 'a' } },
              { name: 'cfg', secret: { secretName: 'b' } },
            ],
            containers: [
              {
                name: 'app',
                volumeMounts: [{ name: 'missing', mountPath: '/missing' }],
              },
            ],
          }),
          deployment('clean-api', {
            volumes: [{ name: 'ok', emptyDir: {} }],
            containers: [
              {
                name: 'app',
                volumeMounts: [{ name: 'missing-in-clean', mountPath: '/missing' }],
              },
            ],
          }),
        ],
      },
    ]);

    expect(result.diagnostics).toEqual([
      {
        code: 'duplicate-volume-name',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/deployment.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'dup-api' },
        volumeName: 'cfg',
      },
    ]);
    expect(result.findings.map((finding) => finding.resource.name)).toEqual(['clean-api']);
  });

  it('treats unsupported volume sources conservatively without reporting them as dangling', () => {
    const result = validate([
      {
        path: 'templates/deployment.yaml',
        documents: [
          deployment('legacy', {
            volumes: [{ name: 'vendor-vol', customVendorSource: { id: 'abc' } }],
            containers: [
              {
                name: 'app',
                volumeMounts: [
                  { name: 'vendor-vol', mountPath: '/vendor' },
                  { name: 'truly-missing', mountPath: '/missing' },
                ],
              },
            ],
          }),
        ],
      },
    ]);

    expect(result.findings.map((finding) => finding.mountName)).toEqual(['truly-missing']);
    expect(result.diagnostics).toEqual([
      {
        code: 'unsupported-volume-source',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/deployment.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'legacy' },
        volumeName: 'vendor-vol',
      },
    ]);
  });

  it('enforces traversal and input bounds and does not copy arbitrary caller fields', () => {
    const result = validate([
      {
        path: 'templates/deployment.yaml',
        documents: [
          {
            ...deployment('bounded', {
              containers: [
                {
                  name: 'app',
                  env: [{ name: 'SECRET_TOKEN', value: 'do-not-copy' }],
                  volumeMounts: [{ name: 'missing', mountPath: '/missing', extra: 'secret-extra' }],
                },
              ],
            }),
            rawAnnotation: 'sensitive-raw-body',
          },
        ],
      },
    ]);

    expect(JSON.stringify(result)).not.toMatch(/do-not-copy|secret-extra|sensitive-raw-body/);

    expect(() =>
      validate(
        Array(HELM_VOLUME_LIMITS.maxTemplates + 1).fill({
          path: 'templates/a.yaml',
          documents: [],
        }),
      ),
    ).toThrow();

    expect(() =>
      validate([
        {
          path: 'templates/a.yaml',
          documents: Array(HELM_VOLUME_LIMITS.maxDocuments + 1).fill(null),
        },
      ]),
    ).toThrow();

    const overContainers = validate([
      {
        path: 'templates/big.yaml',
        documents: [
          deployment('many-containers', {
            containers: Array.from(
              { length: HELM_VOLUME_LIMITS.maxContainersPerPod + 1 },
              (_, index) => ({
                name: `c-${index}`,
                volumeMounts: [{ name: 'missing', mountPath: '/m' }],
              }),
            ),
          }),
        ],
      },
    ]);
    expect(overContainers.findings).toEqual([]);
    expect(overContainers.diagnostics).toEqual([
      {
        code: 'traversal-limit-exceeded',
        evidenceLevel: 'static_tool',
        chart,
        renderRevision: 'render-42',
        templatePath: 'templates/big.yaml',
        documentIndex: 0,
        resource: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'many-containers' },
        scope: 'containers',
      },
    ]);

    const overVolumes = validate([
      {
        path: 'templates/big.yaml',
        documents: [
          deployment('many-volumes', {
            volumes: Array.from(
              { length: HELM_VOLUME_LIMITS.maxVolumesPerPod + 1 },
              (_, index) => ({
                name: `v-${index}`,
                emptyDir: {},
              }),
            ),
            containers: [
              { name: 'app', volumeMounts: [{ name: 'missing', mountPath: '/missing' }] },
            ],
          }),
        ],
      },
    ]);
    expect(overVolumes.findings).toEqual([]);
    expect(overVolumes.diagnostics[0]?.code).toBe('traversal-limit-exceeded');

    const overMounts = validate([
      {
        path: 'templates/big.yaml',
        documents: [
          deployment('many-mounts', {
            containers: [
              {
                name: 'app',
                volumeMounts: Array.from(
                  { length: HELM_VOLUME_LIMITS.maxMountsPerContainer + 1 },
                  (_, index) => ({ name: `m-${index}`, mountPath: `/m/${index}` }),
                ),
              },
            ],
          }),
        ],
      },
    ]);
    expect(overMounts.findings).toEqual([]);
    expect(overMounts.diagnostics[0]?.code).toBe('traversal-limit-exceeded');
  });

  it('throws on finding or diagnostic overflow while accepting the exact limits', () => {
    for (const kind of ['finding', 'diagnostic'] as const) {
      const mount = kind === 'finding' ? { name: 'missing' } : null;
      const containers = Array.from({ length: 40 }, () => ({
        volumeMounts: Array(250).fill(mount),
      }));
      const templates = [
        {
          path: 'templates/bounds.yaml',
          documents: [deployment('bounded', { containers })],
        },
      ];
      const result = validate(templates);
      expect(kind === 'finding' ? result.findings : result.diagnostics).toHaveLength(10000);
      templates[0]!.documents.push(
        deployment('overflow', { containers: [{ volumeMounts: [mount] }] }),
      );
      expect(() => validate(templates)).toThrow('resource limit');
    }
  });

  it('rejects invalid chart metadata, template paths, and duplicate template paths', () => {
    expect(() =>
      validateHelmVolumeReferences({
        chart: { name: '../bad', version: '1.0.0' },
        renderRevision: 'r1',
        completeness: 'complete',
        templates: [],
      }),
    ).toThrow();
    expect(() => validate([{ path: '../escape.yaml', documents: [] }])).toThrow();
    expect(() =>
      validate([
        { path: 'templates/dup.yaml', documents: [] },
        { path: 'templates/dup.yaml', documents: [] },
      ]),
    ).toThrow();
  });
});
