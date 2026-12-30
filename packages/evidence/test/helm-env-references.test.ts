import { describe, expect, it } from 'vitest';
import {
  checkHelmEnvReferences,
  type HelmEnvObjectInventoryEntry,
  type HelmEnvRenderSnapshot,
  type HelmWorkloadEnvSpec,
} from '../src/helm-env-references.js';

const chart = { name: 'shop', version: '2.1.0' };

const configMap = (
  name: string,
  keys: readonly string[],
  namespace = 'demo',
  documentIndex = 0,
  templatePath = 'templates/configmaps.yaml',
): HelmEnvObjectInventoryEntry => ({
  kind: 'ConfigMap',
  name,
  namespace,
  keys,
  source: { templatePath, documentIndex },
});

const secret = (
  name: string,
  keys: readonly string[],
  namespace = 'demo',
  documentIndex = 0,
  templatePath = 'templates/secrets.yaml',
): HelmEnvObjectInventoryEntry => ({
  kind: 'Secret',
  name,
  namespace,
  keys,
  source: { templatePath, documentIndex },
});

const workload = (
  name: string,
  containers: HelmWorkloadEnvSpec['containers'],
  namespace = 'demo',
  documentIndex = 0,
  templatePath = 'templates/workloads.yaml',
): HelmWorkloadEnvSpec => ({
  workload: {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    name,
    namespace,
    source: { templatePath, documentIndex },
  },
  containers,
});

const snapshot = (overrides: Partial<HelmEnvRenderSnapshot> = {}): HelmEnvRenderSnapshot => ({
  chart,
  renderRevision: 'render-42',
  completeness: 'complete',
  authority: 'authoritative',
  objects: [],
  workloads: [],
  ...overrides,
});

describe('Helm workload environment reference checks', () => {
  it('resolves envFrom and valueFrom references by kind, namespace and name', () => {
    const result = checkHelmEnvReferences({
      render: snapshot({
        objects: [
          configMap('app-config', ['LOG_LEVEL', 'PORT'], 'blue', 0),
          secret('app-secret', ['TOKEN'], 'blue', 1),
          configMap('app-config', ['LOG_LEVEL'], 'green', 2),
        ],
        workloads: [
          workload(
            'api',
            [
              {
                name: 'server',
                references: [
                  { refType: 'envFrom', targetKind: 'ConfigMap', targetName: 'app-config' },
                  {
                    refType: 'valueFrom',
                    envName: 'API_TOKEN',
                    targetKind: 'Secret',
                    targetName: 'app-secret',
                    key: 'TOKEN',
                  },
                ],
              },
            ],
            'blue',
            0,
          ),
          workload(
            'worker',
            [
              {
                name: 'runner',
                references: [
                  { refType: 'envFrom', targetKind: 'Secret', targetName: 'app-secret' },
                  {
                    refType: 'valueFrom',
                    envName: 'PORT',
                    targetKind: 'ConfigMap',
                    targetName: 'app-config',
                    key: 'PORT',
                  },
                ],
              },
            ],
            'green',
            1,
          ),
        ],
      }),
    });

    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(
      result.missingRequired.map((finding) => [
        finding.code,
        finding.workload.name,
        finding.workload.namespace,
        finding.container,
        finding.target.kind,
        finding.target.name,
        finding.key ?? null,
      ]),
    ).toEqual([
      ['missing-object', 'worker', 'green', 'runner', 'Secret', 'app-secret', null],
      ['missing-key', 'worker', 'green', 'runner', 'ConfigMap', 'app-config', 'PORT'],
    ]);
  });

  it('distinguishes ConfigMap and Secret kinds with the same name and namespace', () => {
    const result = checkHelmEnvReferences({
      render: snapshot({
        objects: [configMap('shared', ['MODE'], 'demo', 0)],
        workloads: [
          workload('api', [
            {
              name: 'app',
              references: [
                {
                  refType: 'valueFrom',
                  envName: 'MODE',
                  targetKind: 'ConfigMap',
                  targetName: 'shared',
                  key: 'MODE',
                },
                {
                  refType: 'valueFrom',
                  envName: 'SECRET_MODE',
                  targetKind: 'Secret',
                  targetName: 'shared',
                  key: 'MODE',
                },
              ],
            },
          ]),
        ],
      }),
    });

    expect(result.missingRequired).toHaveLength(1);
    expect(result.missingRequired[0]).toMatchObject({
      code: 'missing-object',
      target: { kind: 'Secret', name: 'shared', namespace: 'demo' },
      envName: 'SECRET_MODE',
      key: 'MODE',
      evidenceLevel: 'static_tool',
    });
  });

  it('reports each container independently when two containers share a missing reference', () => {
    const result = checkHelmEnvReferences({
      render: snapshot({
        objects: [configMap('cfg', ['EXISTING'], 'demo', 0)],
        workloads: [
          workload('api', [
            {
              name: 'app',
              references: [
                {
                  refType: 'valueFrom',
                  envName: 'MISSING',
                  targetKind: 'ConfigMap',
                  targetName: 'cfg',
                  key: 'MISSING',
                },
              ],
            },
            {
              name: 'sidecar',
              references: [
                {
                  refType: 'valueFrom',
                  envName: 'MISSING',
                  targetKind: 'ConfigMap',
                  targetName: 'cfg',
                  key: 'MISSING',
                },
              ],
            },
          ]),
        ],
      }),
    });

    expect(result.missingRequired.map((entry) => entry.container)).toEqual(['app', 'sidecar']);
    expect(result.missingRequired.every((entry) => entry.code === 'missing-key')).toBe(true);
  });

  it('reports only newly missing required keys when compared against a baseline render', () => {
    const baseline = snapshot({
      renderRevision: 'render-41',
      objects: [configMap('cfg', ['KEEP', 'REMOVED'], 'demo', 0)],
      workloads: [
        workload('api', [
          {
            name: 'app',
            references: [
              {
                refType: 'valueFrom',
                envName: 'OLD_MISSING',
                targetKind: 'ConfigMap',
                targetName: 'cfg',
                key: 'OLD_MISSING',
              },
              {
                refType: 'valueFrom',
                envName: 'REMOVED',
                targetKind: 'ConfigMap',
                targetName: 'cfg',
                key: 'REMOVED',
              },
              {
                refType: 'valueFrom',
                envName: 'KEEP',
                targetKind: 'ConfigMap',
                targetName: 'cfg',
                key: 'KEEP',
              },
            ],
          },
        ]),
      ],
    });

    const render = snapshot({
      renderRevision: 'render-42',
      objects: [configMap('cfg', ['KEEP'], 'demo', 3, 'templates/moved.yaml')],
      workloads: [
        workload(
          'api',
          [
            {
              name: 'app',
              references: [
                {
                  refType: 'valueFrom',
                  envName: 'OLD_MISSING',
                  targetKind: 'ConfigMap',
                  targetName: 'cfg',
                  key: 'OLD_MISSING',
                },
                {
                  refType: 'valueFrom',
                  envName: 'REMOVED',
                  targetKind: 'ConfigMap',
                  targetName: 'cfg',
                  key: 'REMOVED',
                },
                {
                  refType: 'valueFrom',
                  envName: 'KEEP',
                  targetKind: 'ConfigMap',
                  targetName: 'cfg',
                  key: 'KEEP',
                },
              ],
            },
          ],
          'demo',
          5,
          'templates/other.yaml',
        ),
      ],
    });

    const result = checkHelmEnvReferences({
      baseline,
      render,
      renderContext: { before: 'prod-values-v1', after: 'prod-values-v1' },
    });

    expect(result.missingRequired.map((entry) => entry.key)).toEqual(['REMOVED']);
    expect(result.preExistingMissing.map((entry) => entry.key)).toEqual(['OLD_MISSING']);
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps optional missing, external and unknown references separate from required findings', () => {
    const result = checkHelmEnvReferences({
      render: snapshot({
        objects: [],
        workloads: [
          workload('api', [
            {
              name: 'app',
              references: [
                {
                  refType: 'envFrom',
                  targetKind: 'ConfigMap',
                  targetName: 'optional-cfg',
                  optional: true,
                },
                {
                  refType: 'valueFrom',
                  envName: 'OPT_SECRET',
                  targetKind: 'Secret',
                  targetName: 'optional-sec',
                  key: 'TOKEN',
                  optional: true,
                },
                {
                  refType: 'envFrom',
                  targetKind: 'Secret',
                  targetName: 'external-vault-secret',
                  origin: 'external',
                },
                {
                  refType: 'valueFrom',
                  envName: 'DYNAMIC_KEY',
                  targetKind: 'ConfigMap',
                  targetName: 'unknown-source',
                  key: 'KEY',
                  origin: 'unknown',
                },
              ],
            },
          ]),
        ],
      }),
    });

    expect(result.missingRequired).toEqual([]);
    expect(result.optionalMissing.map((entry) => entry.target.name)).toEqual([
      'optional-cfg',
      'optional-sec',
    ]);
    expect(result.externalReferences.map((entry) => entry.target.name)).toEqual([
      'external-vault-secret',
    ]);
    expect(result.unknownReferences.map((entry) => entry.target.name)).toEqual(['unknown-source']);
  });

  it('suppresses missing-reference reporting for incomplete, failed or non-authoritative renders', () => {
    const baseWorkloads = [
      workload('api', [
        {
          name: 'app',
          references: [{ refType: 'envFrom', targetKind: 'Secret', targetName: 'missing' }],
        },
      ]),
    ];

    for (const completeness of ['incomplete', 'failed'] as const) {
      const result = checkHelmEnvReferences({
        render: snapshot({ completeness, workloads: baseWorkloads }),
      });
      expect(result.missingRequired).toEqual([]);
      expect(result.optionalMissing).toEqual([]);
      expect(result.diagnostics).toEqual([
        { code: 'render-unavailable', evidenceLevel: 'static_tool' },
      ]);
    }

    const nonAuth = checkHelmEnvReferences({
      render: snapshot({ authority: 'non-authoritative', workloads: baseWorkloads }),
    });
    expect(nonAuth.missingRequired).toEqual([]);
    expect(nonAuth.optionalMissing).toEqual([]);
    expect(nonAuth.diagnostics).toEqual([
      { code: 'non-authoritative-inventory', evidenceLevel: 'static_tool' },
    ]);
  });

  it('suppresses baseline diff when render contexts do not match', () => {
    const render = snapshot({
      workloads: [
        workload('api', [
          {
            name: 'app',
            references: [{ refType: 'envFrom', targetKind: 'ConfigMap', targetName: 'missing' }],
          },
        ]),
      ],
    });
    const result = checkHelmEnvReferences({
      baseline: snapshot({ renderRevision: 'render-41' }),
      render,
      renderContext: { before: 'staging-v1', after: 'prod-v1' },
    });
    expect(result.missingRequired).toEqual([]);
    expect(result.diagnostics).toEqual([
      { code: 'incomparable-render-context', evidenceLevel: 'static_tool' },
    ]);
  });

  it('produces identical findings across reordered multi-document templates', () => {
    const cmA = configMap('cfg-a', ['A'], 'demo', 0, 'templates/all.yaml');
    const cmB = configMap('cfg-b', ['B'], 'demo', 1, 'templates/all.yaml');
    const wl1 = workload(
      'api',
      [
        {
          name: 'app',
          references: [
            {
              refType: 'valueFrom',
              envName: 'MISSING_A',
              targetKind: 'ConfigMap',
              targetName: 'cfg-a',
              key: 'MISSING_A',
            },
          ],
        },
      ],
      'demo',
      2,
      'templates/all.yaml',
    );
    const wl2 = workload(
      'worker',
      [
        {
          name: 'runner',
          references: [
            {
              refType: 'valueFrom',
              envName: 'MISSING_B',
              targetKind: 'ConfigMap',
              targetName: 'cfg-b',
              key: 'MISSING_B',
            },
          ],
        },
      ],
      'demo',
      3,
      'templates/all.yaml',
    );

    const first = checkHelmEnvReferences({
      render: snapshot({ objects: [cmA, cmB], workloads: [wl1, wl2] }),
    });
    const reordered = checkHelmEnvReferences({
      render: snapshot({
        objects: [
          { ...cmB, source: { templatePath: 'templates/z.yaml', documentIndex: 9 } },
          { ...cmA, source: { templatePath: 'templates/a.yaml', documentIndex: 4 } },
        ],
        workloads: [
          {
            ...wl2,
            workload: {
              ...wl2.workload,
              source: { templatePath: 'templates/work-b.yaml', documentIndex: 1 },
            },
          },
          {
            ...wl1,
            workload: {
              ...wl1.workload,
              source: { templatePath: 'templates/work-a.yaml', documentIndex: 7 },
            },
          },
        ],
      }),
    });

    const normalize = (result: typeof first) =>
      result.missingRequired.map((entry) => ({
        code: entry.code,
        workloadName: entry.workload.name,
        container: entry.container,
        target: entry.target,
        key: entry.key,
      }));
    expect(normalize(reordered)).toEqual(normalize(first));
  });

  it('rejects secret values and value-bearing fields and never emits arbitrary caller fields', () => {
    expect(() =>
      checkHelmEnvReferences({
        render: snapshot({
          objects: [
            Object.assign(secret('db', ['PASSWORD']), {
              data: { PASSWORD: 'not-allowed-secret-value' },
            }),
          ],
        }),
      }),
    ).toThrow();

    expect(() =>
      checkHelmEnvReferences({
        render: snapshot({
          objects: [
            Object.assign(secret('db', ['PASSWORD']), {
              stringData: { PASSWORD: 'not-allowed-secret-value' },
            }),
          ],
        }),
      }),
    ).toThrow();

    expect(() =>
      checkHelmEnvReferences({
        render: snapshot({
          workloads: [
            workload('api', [
              {
                name: 'app',
                references: [
                  Object.assign(
                    {
                      refType: 'valueFrom' as const,
                      envName: 'API_KEY',
                      targetKind: 'Secret' as const,
                      targetName: 'db',
                      key: 'PASSWORD',
                    },
                    { value: 'raw-secret-literal' },
                  ),
                ],
              },
            ]),
          ],
        }),
      }),
    ).toThrow();

    const clean = checkHelmEnvReferences({
      render: snapshot({
        chart: Object.assign({ ...chart }, { privateNote: 'hidden-chart-note' }),
        workloads: [
          workload('api', [
            {
              name: 'app',
              references: [{ refType: 'envFrom', targetKind: 'Secret', targetName: 'missing' }],
            },
          ]),
        ],
      }),
    });
    expect(JSON.stringify(clean)).not.toMatch(/hidden-chart-note/);
  });

  it('rejects duplicate object identities, duplicate container names, and conflicting document sources', () => {
    expect(() =>
      checkHelmEnvReferences({
        render: snapshot({
          objects: [configMap('dup', ['A'], 'demo', 0), configMap('dup', ['B'], 'demo', 1)],
        }),
      }),
    ).toThrow();

    expect(() =>
      checkHelmEnvReferences({
        render: snapshot({
          workloads: [
            workload('api', [
              { name: 'app', references: [] },
              { name: 'app', references: [] },
            ]),
          ],
        }),
      }),
    ).toThrow();

    expect(() =>
      checkHelmEnvReferences({
        render: snapshot({
          objects: [
            configMap('cfg', ['A'], 'demo', 0, 'templates/shared.yaml'),
            secret('sec', ['B'], 'demo', 0, 'templates/shared.yaml'),
          ],
        }),
      }),
    ).toThrow();
  });

  it('requires matching chart names and renderContext when comparing against a baseline', () => {
    expect(() =>
      checkHelmEnvReferences({
        baseline: snapshot({ chart: { name: 'other', version: '1.0.0' } }),
        render: snapshot(),
        renderContext: { before: 'prod', after: 'prod' },
      }),
    ).toThrow();

    expect(() =>
      checkHelmEnvReferences({
        baseline: snapshot({ renderRevision: 'render-41' }),
        render: snapshot(),
      }),
    ).toThrow();
  });
});
