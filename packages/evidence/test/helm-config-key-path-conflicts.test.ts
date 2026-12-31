import { describe, expect, it } from 'vitest';
import {
  checkHelmConfigKeyPathConflicts,
  HELM_CONFIG_KEY_PATH_LIMITS,
  type HelmConfigKeyPathConflictInput,
  type HelmConfigKeyPathVolumeDeclaration,
  type HelmConfigKeyPathWorkloadDeclaration,
} from '../src/helm-config-key-path-conflicts.js';

const chart = { name: 'payments', version: '2.1.0' };

const workload = (
  name: string,
  volumes: readonly HelmConfigKeyPathVolumeDeclaration[],
  options: {
    apiVersion?: string;
    kind?: string;
    namespace?: string;
    templatePath?: string;
    documentIndex?: number;
  } = {},
): HelmConfigKeyPathWorkloadDeclaration => ({
  apiVersion: options.apiVersion ?? 'apps/v1',
  kind: options.kind ?? 'Deployment',
  name,
  ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
  source: {
    templatePath: options.templatePath ?? 'templates/deployment.yaml',
    documentIndex: options.documentIndex ?? 0,
  },
  volumes,
});

const conflictInput = (
  overrides: Partial<HelmConfigKeyPathConflictInput> = {},
): HelmConfigKeyPathConflictInput => ({
  chart,
  renderRevision: 'render-1',
  completeness: 'complete',
  workloads: [],
  ...overrides,
});

describe('Helm ConfigMap key-to-path conflict detection', () => {
  it('detects distinct keys explicitly mapped to the same relative path in one ConfigMap volume', () => {
    const result = checkHelmConfigKeyPathConflicts(
      conflictInput({
        workloads: [
          workload(
            'checkout',
            [
              {
                volumeName: 'cfg-vol',
                volumeKind: 'configMap',
                sources: [
                  {
                    sourceKind: 'configMap',
                    sourceIndex: 0,
                    configMapName: 'app-config',
                    items: [
                      { key: 'primary.conf', path: 'conf/app.conf' },
                      { key: 'fallback.conf', path: 'conf/app.conf' },
                    ],
                  },
                ],
              },
            ],
            {
              namespace: 'prod',
              templatePath: 'templates/checkout.yaml',
              documentIndex: 1,
            },
          ),
        ],
      }),
    );

    expect(result.status).toBe('complete');
    expect(result.truncated).toBe(false);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.conflicts).toEqual([
      {
        code: 'configmap-key-path-conflict',
        scope: 'direct-volume',
        workload: {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          name: 'checkout',
          namespace: 'prod',
          source: { templatePath: 'templates/checkout.yaml', documentIndex: 1 },
        },
        volumeName: 'cfg-vol',
        volumeKind: 'configMap',
        path: 'conf/app.conf',
        entries: [
          {
            sourceKind: 'configMap',
            sourceIndex: 0,
            configMapName: 'app-config',
            key: 'fallback.conf',
            optional: false,
          },
          {
            sourceKind: 'configMap',
            sourceIndex: 0,
            configMapName: 'app-config',
            key: 'primary.conf',
            optional: false,
          },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.projectedSourceOverlaps).toEqual([]);
    expect(result.unfilteredSources).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('does not flag the same filename in different directories', () => {
    const result = checkHelmConfigKeyPathConflicts(
      conflictInput({
        workloads: [
          workload('api', [
            {
              volumeName: 'cfg-vol',
              volumeKind: 'configMap',
              sources: [
                {
                  sourceKind: 'configMap',
                  sourceIndex: 0,
                  configMapName: 'app-config',
                  items: [
                    { key: 'a.conf', path: 'dir-a/app.conf' },
                    { key: 'b.conf', path: 'dir-b/app.conf' },
                    { key: 'c.conf', path: 'app.conf' },
                  ],
                },
              ],
            },
          ]),
        ],
      }),
    );

    expect(result.status).toBe('complete');
    expect(result.conflicts).toEqual([]);
    expect(result.projectedSourceOverlaps).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('deduplicates repeated identical keys mapped to the same path within one source', () => {
    const result = checkHelmConfigKeyPathConflicts(
      conflictInput({
        workloads: [
          workload('api', [
            {
              volumeName: 'cfg-vol',
              volumeKind: 'configMap',
              sources: [
                {
                  sourceKind: 'configMap',
                  sourceIndex: 0,
                  configMapName: 'app-config',
                  items: [
                    { key: 'app.conf', path: 'app.conf' },
                    { key: 'app.conf', path: 'app.conf' },
                  ],
                },
              ],
            },
          ]),
        ],
      }),
    );

    expect(result.conflicts).toEqual([]);
    expect(result.projectedSourceOverlaps).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps volume scope local to each pod specification and volume name', () => {
    const result = checkHelmConfigKeyPathConflicts(
      conflictInput({
        workloads: [
          workload(
            'pod-a',
            [
              {
                volumeName: 'shared-vol',
                volumeKind: 'configMap',
                sources: [
                  {
                    sourceKind: 'configMap',
                    sourceIndex: 0,
                    configMapName: 'cm-a',
                    items: [{ key: 'key-a', path: 'app.conf' }],
                  },
                ],
              },
              {
                volumeName: 'other-vol',
                volumeKind: 'configMap',
                sources: [
                  {
                    sourceKind: 'configMap',
                    sourceIndex: 0,
                    configMapName: 'cm-b',
                    items: [{ key: 'key-b', path: 'app.conf' }],
                  },
                ],
              },
            ],
            {
              apiVersion: 'v1',
              kind: 'Pod',
              templatePath: 'templates/pod-a.yaml',
              documentIndex: 0,
            },
          ),
          workload(
            'job-b',
            [
              {
                volumeName: 'shared-vol',
                volumeKind: 'configMap',
                sources: [
                  {
                    sourceKind: 'configMap',
                    sourceIndex: 0,
                    configMapName: 'cm-c',
                    items: [{ key: 'key-c', path: 'app.conf' }],
                  },
                ],
              },
            ],
            {
              apiVersion: 'batch/v1',
              kind: 'Job',
              templatePath: 'templates/job-b.yaml',
              documentIndex: 0,
            },
          ),
        ],
      }),
    );

    expect(result.conflicts).toEqual([]);
    expect(result.projectedSourceOverlaps).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('distinguishes projected volume overlaps across ordered sources from direct conflicts', () => {
    const result = checkHelmConfigKeyPathConflicts(
      conflictInput({
        workloads: [
          workload(
            'gateway',
            [
              {
                volumeName: 'bundle',
                volumeKind: 'projected',
                sources: [
                  {
                    sourceKind: 'projectedConfigMap',
                    sourceIndex: 2,
                    configMapName: 'override-cm',
                    optional: true,
                    items: [{ key: 'override.yaml', path: 'routing/rules.yaml' }],
                  },
                  {
                    sourceKind: 'projectedConfigMap',
                    sourceIndex: 0,
                    configMapName: 'base-cm',
                    items: [
                      { key: 'base.yaml', path: 'routing/rules.yaml' },
                      { key: 'dup-base.yaml', path: 'routing/rules.yaml' },
                    ],
                  },
                ],
              },
            ],
            {
              apiVersion: 'batch/v1',
              kind: 'CronJob',
              namespace: 'edge',
              templatePath: 'templates/gateway.yaml',
              documentIndex: 0,
            },
          ),
        ],
      }),
    );

    expect(result.conflicts).toEqual([
      {
        code: 'configmap-key-path-conflict',
        scope: 'projected-source',
        workload: {
          apiVersion: 'batch/v1',
          kind: 'CronJob',
          name: 'gateway',
          namespace: 'edge',
          source: { templatePath: 'templates/gateway.yaml', documentIndex: 0 },
        },
        volumeName: 'bundle',
        volumeKind: 'projected',
        path: 'routing/rules.yaml',
        entries: [
          {
            sourceKind: 'projectedConfigMap',
            sourceIndex: 0,
            configMapName: 'base-cm',
            key: 'base.yaml',
            optional: false,
          },
          {
            sourceKind: 'projectedConfigMap',
            sourceIndex: 0,
            configMapName: 'base-cm',
            key: 'dup-base.yaml',
            optional: false,
          },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);

    expect(result.projectedSourceOverlaps).toEqual([
      {
        code: 'projected-configmap-path-overlap',
        classification: 'overlap-not-render-failure',
        workload: {
          apiVersion: 'batch/v1',
          kind: 'CronJob',
          name: 'gateway',
          namespace: 'edge',
          source: { templatePath: 'templates/gateway.yaml', documentIndex: 0 },
        },
        volumeName: 'bundle',
        path: 'routing/rules.yaml',
        firstSource: {
          sourceKind: 'projectedConfigMap',
          sourceIndex: 0,
          configMapName: 'base-cm',
          keys: ['base.yaml', 'dup-base.yaml'],
          optional: false,
        },
        secondSource: {
          sourceKind: 'projectedConfigMap',
          sourceIndex: 2,
          configMapName: 'override-cm',
          keys: ['override.yaml'],
          optional: true,
        },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('records omitted or empty item lists as unfiltered sources without inventing conflicts', () => {
    const result = checkHelmConfigKeyPathConflicts(
      conflictInput({
        workloads: [
          workload('worker', [
            {
              volumeName: 'all-direct',
              volumeKind: 'configMap',
              sources: [
                {
                  sourceKind: 'configMap',
                  sourceIndex: 0,
                  configMapName: 'cm-direct',
                },
              ],
            },
            {
              volumeName: 'all-projected',
              volumeKind: 'projected',
              sources: [
                {
                  sourceKind: 'projectedConfigMap',
                  sourceIndex: 0,
                  configMapName: 'cm-proj',
                  items: [],
                },
              ],
            },
          ]),
        ],
      }),
    );

    expect(result.conflicts).toEqual([]);
    expect(result.projectedSourceOverlaps).toEqual([]);
    expect(result.unfilteredSources).toEqual([
      {
        code: 'unfiltered-configmap-source',
        workload: {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          name: 'worker',
          source: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        },
        volumeName: 'all-direct',
        volumeKind: 'configMap',
        sourceKind: 'configMap',
        sourceIndex: 0,
        configMapName: 'cm-direct',
        optional: false,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'unfiltered-configmap-source',
        workload: {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          name: 'worker',
          source: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        },
        volumeName: 'all-projected',
        volumeKind: 'projected',
        sourceKind: 'projectedConfigMap',
        sourceIndex: 0,
        configMapName: 'cm-proj',
        optional: false,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports unsupported paths and omitted paths as diagnostics without echoing raw invalid paths', () => {
    const result = checkHelmConfigKeyPathConflicts(
      conflictInput({
        workloads: [
          workload('api', [
            {
              volumeName: 'cfg-vol',
              volumeKind: 'configMap',
              sources: [
                {
                  sourceKind: 'configMap',
                  sourceIndex: 0,
                  configMapName: 'app-config',
                  items: [
                    { key: 'abs', path: '/etc/secret.conf' },
                    { key: 'trav', path: '../escape.conf' },
                    { key: 'dot', path: './local.conf' },
                    { key: 'slash', path: 'dir/' },
                    { key: 'empty', path: '' },
                    { key: 'missing' },
                  ],
                },
              ],
            },
          ]),
        ],
      }),
    );

    expect(result.conflicts).toEqual([]);
    expect(result.diagnostics.map((d) => [d.code, 'key' in d ? d.key : undefined])).toEqual([
      ['unsupported-item-path', 'abs'],
      ['unsupported-item-path', 'dot'],
      ['unsupported-item-path', 'empty'],
      ['unsupported-item-path', 'missing'],
      ['unsupported-item-path', 'slash'],
      ['unsupported-item-path', 'trav'],
    ]);
    expect(JSON.stringify(result)).not.toContain('/etc/secret.conf');
    expect(JSON.stringify(result)).not.toContain('../escape.conf');
  });

  it('reports unsupported workload templates and duplicate volume declarations in the same pod', () => {
    const result = checkHelmConfigKeyPathConflicts(
      conflictInput({
        workloads: [
          workload(
            'custom-kind',
            [
              {
                volumeName: 'cfg-vol',
                volumeKind: 'configMap',
                sources: [
                  {
                    sourceKind: 'configMap',
                    sourceIndex: 0,
                    configMapName: 'cm',
                    items: [
                      { key: 'a', path: 'same.conf' },
                      { key: 'b', path: 'same.conf' },
                    ],
                  },
                ],
              },
            ],
            {
              apiVersion: 'argoproj.io/v1alpha1',
              kind: 'Rollout',
              templatePath: 'templates/rollout.yaml',
              documentIndex: 0,
            },
          ),
          workload(
            'dup-vols',
            [
              {
                volumeName: 'cfg',
                volumeKind: 'configMap',
                sources: [
                  {
                    sourceKind: 'configMap',
                    sourceIndex: 0,
                    configMapName: 'cm-a',
                    items: [{ key: 'a', path: 'app.conf' }],
                  },
                ],
              },
              {
                volumeName: 'cfg',
                volumeKind: 'configMap',
                sources: [
                  {
                    sourceKind: 'configMap',
                    sourceIndex: 0,
                    configMapName: 'cm-b',
                    items: [{ key: 'b', path: 'app.conf' }],
                  },
                ],
              },
            ],
            {
              apiVersion: 'apps/v1',
              kind: 'StatefulSet',
              templatePath: 'templates/sts.yaml',
              documentIndex: 0,
            },
          ),
        ],
      }),
    );

    expect(result.conflicts).toEqual([]);
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'duplicate-volume-name',
      'unsupported-workload-template',
    ]);
  });

  it('treats failed and incomplete renders as inconclusive without reporting conflicts', () => {
    for (const completeness of ['failed', 'incomplete'] as const) {
      const result = checkHelmConfigKeyPathConflicts(
        conflictInput({
          completeness,
          workloads: [
            workload('app', [
              {
                volumeName: 'v',
                volumeKind: 'configMap',
                sources: [
                  {
                    sourceKind: 'configMap',
                    sourceIndex: 0,
                    configMapName: 'cfg',
                    items: [
                      { key: 'a', path: 'app.conf' },
                      { key: 'b', path: 'app.conf' },
                    ],
                  },
                ],
              },
            ]),
          ],
        }),
      );

      expect(result.status).toBe('inconclusive');
      expect(result.completeness).toBe(completeness);
      expect(result.conflicts).toEqual([]);
      expect(result.projectedSourceOverlaps).toEqual([]);
      expect(result.unfilteredSources).toEqual([]);
      expect(result.diagnostics).toEqual([
        { code: 'render-unavailable', evidenceLevel: 'static_tool' },
      ]);
      expect(result.evidenceCeiling).toBe('static_tool');
    }
  });

  it('rejects ConfigMap values, Secrets, duplicate sources, mismatched sourceKind and oversized inputs', () => {
    expect(() =>
      checkHelmConfigKeyPathConflicts(
        conflictInput({
          workloads: [
            {
              ...workload('with-data', []),
              data: { 'a.conf': 'secret-value' },
            } as unknown as HelmConfigKeyPathWorkloadDeclaration,
          ],
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      checkHelmConfigKeyPathConflicts(
        conflictInput({
          workloads: [
            workload('with-secret', [
              {
                volumeName: 'sec',
                volumeKind: 'configMap',
                sources: [
                  {
                    sourceKind: 'configMap',
                    sourceIndex: 0,
                    configMapName: 'creds',
                    secretName: 'my-secret',
                  } as unknown as HelmConfigKeyPathVolumeDeclaration['sources'][number],
                ],
              },
            ]),
          ],
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      checkHelmConfigKeyPathConflicts(
        conflictInput({
          workloads: [
            workload('dup-src-index', [
              {
                volumeName: 'proj',
                volumeKind: 'projected',
                sources: [
                  { sourceKind: 'projectedConfigMap', sourceIndex: 0, configMapName: 'cm-a' },
                  { sourceKind: 'projectedConfigMap', sourceIndex: 0, configMapName: 'cm-b' },
                ],
              },
            ]),
          ],
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      checkHelmConfigKeyPathConflicts(
        conflictInput({
          workloads: [
            workload('mismatch-kind', [
              {
                volumeName: 'v',
                volumeKind: 'configMap',
                sources: [
                  { sourceKind: 'projectedConfigMap', sourceIndex: 0, configMapName: 'cm-a' },
                ],
              },
            ]),
          ],
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      checkHelmConfigKeyPathConflicts(
        conflictInput({
          workloads: [
            workload('bad-doc', [], {
              templatePath: 'templates/a.yaml',
              documentIndex: 0,
            }),
            workload('bad-doc-2', [], {
              templatePath: 'templates/a.yaml',
              documentIndex: 0,
            }),
          ],
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      checkHelmConfigKeyPathConflicts(
        conflictInput({
          workloads: Array.from({ length: HELM_CONFIG_KEY_PATH_LIMITS.maxWorkloads + 1 }, (_, i) =>
            workload(`w-${i}`, [], { documentIndex: i }),
          ),
        }),
      ),
    ).toThrow('invalid normalized input');
  });

  it('sorts conflicts, overlaps and diagnostics deterministically regardless of input order', () => {
    const wA = workload(
      'alpha',
      [
        {
          volumeName: 'v1',
          volumeKind: 'configMap',
          sources: [
            {
              sourceKind: 'configMap',
              sourceIndex: 0,
              configMapName: 'cm-a',
              items: [
                { key: 'z-key', path: 'z.conf' },
                { key: 'a-key', path: 'z.conf' },
              ],
            },
          ],
        },
      ],
      { templatePath: 'templates/a.yaml', documentIndex: 0 },
    );
    const wB = workload(
      'beta',
      [
        {
          volumeName: 'v2',
          volumeKind: 'projected',
          sources: [
            {
              sourceKind: 'projectedConfigMap',
              sourceIndex: 1,
              configMapName: 'cm-2',
              items: [{ key: 'k2', path: 'p.conf' }],
            },
            {
              sourceKind: 'projectedConfigMap',
              sourceIndex: 0,
              configMapName: 'cm-1',
              items: [{ key: 'k1', path: 'p.conf' }],
            },
          ],
        },
      ],
      { templatePath: 'templates/b.yaml', documentIndex: 0 },
    );

    const first = checkHelmConfigKeyPathConflicts(conflictInput({ workloads: [wB, wA] }));
    const second = checkHelmConfigKeyPathConflicts(conflictInput({ workloads: [wA, wB] }));

    expect(first).toEqual(second);
    expect(first.conflicts.map((c) => [c.workload.name, c.path])).toEqual([['alpha', 'z.conf']]);
    expect(first.projectedSourceOverlaps.map((o) => [o.workload.name, o.path])).toEqual([
      ['beta', 'p.conf'],
    ]);
  });

  it('supports all documented workload templates (Pod, Deployment, ReplicaSet, DaemonSet, StatefulSet, Job, CronJob)', () => {
    const supported = [
      ['v1', 'Pod'],
      ['apps/v1', 'Deployment'],
      ['apps/v1', 'ReplicaSet'],
      ['apps/v1', 'DaemonSet'],
      ['apps/v1', 'StatefulSet'],
      ['batch/v1', 'Job'],
      ['batch/v1', 'CronJob'],
    ] as const;

    const result = checkHelmConfigKeyPathConflicts(
      conflictInput({
        workloads: supported.map(([apiVersion, kind], i) =>
          workload(
            `w-${i}`,
            [
              {
                volumeName: 'cfg',
                volumeKind: 'configMap',
                sources: [
                  {
                    sourceKind: 'configMap',
                    sourceIndex: 0,
                    configMapName: 'cm',
                    items: [
                      { key: 'a', path: 'app.conf' },
                      { key: 'b', path: 'app.conf' },
                    ],
                  },
                ],
              },
            ],
            {
              apiVersion,
              kind,
              templatePath: `templates/${kind.toLowerCase()}.yaml`,
              documentIndex: 0,
            },
          ),
        ),
      }),
    );

    expect(result.conflicts).toHaveLength(supported.length);
    expect(result.diagnostics).toEqual([]);
  });
});
