import { describe, expect, it } from 'vitest';
import {
  checkHelmConfigProjectionPrefixConflicts,
  HELM_CONFIG_PROJECTION_PREFIX_CONFLICT_LIMITS,
  type HelmConfigProjectionPrefixConflictInput,
  type HelmProjectionRenderSnapshot,
  type HelmProjectionVolumeDeclaration,
  type HelmProjectionWorkloadDeclaration,
} from '../src/helm-config-projection-prefix-conflict.js';

const chart = { name: 'payments', version: '2.1.0' };

const workload = (
  name: string,
  volumes: readonly HelmProjectionVolumeDeclaration[],
  options: {
    apiVersion?: string;
    kind?: string;
    namespace?: string;
    templatePath?: string;
    documentIndex?: number;
  } = {},
): HelmProjectionWorkloadDeclaration => ({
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

const snapshot = (
  renderRevision: string,
  workloads: readonly HelmProjectionWorkloadDeclaration[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
): HelmProjectionRenderSnapshot => ({
  chart,
  renderRevision,
  completeness,
  workloads,
});

const compareInput = (
  baselineWorkloads: readonly HelmProjectionWorkloadDeclaration[],
  candidateWorkloads: readonly HelmProjectionWorkloadDeclaration[],
  overrides: Partial<HelmConfigProjectionPrefixConflictInput> = {},
): HelmConfigProjectionPrefixConflictInput => ({
  baseline: snapshot('render-base', baselineWorkloads),
  candidate: snapshot('render-head', candidateWorkloads),
  ...overrides,
});

describe('Helm projected ConfigMap/Secret prefix conflict detection', () => {
  it('detects a newly introduced file/directory prefix conflict between ConfigMap and Secret sources', () => {
    const result = checkHelmConfigProjectionPrefixConflicts(
      compareInput(
        [
          workload(
            'checkout',
            [
              {
                volumeName: 'bundle',
                volumeKind: 'projected',
                sources: [
                  {
                    sourceKind: 'projectedConfigMap',
                    sourceIndex: 0,
                    name: 'app-config',
                    items: [{ key: 'settings.json', path: 'settings' }],
                  },
                  {
                    sourceKind: 'projectedSecret',
                    sourceIndex: 1,
                    name: 'app-secret',
                    items: [{ key: 'token', path: 'other/token' }],
                  },
                ],
              },
            ],
            { namespace: 'prod', templatePath: 'templates/checkout.yaml', documentIndex: 1 },
          ),
        ],
        [
          workload(
            'checkout',
            [
              {
                volumeName: 'bundle',
                volumeKind: 'projected',
                sources: [
                  {
                    sourceKind: 'projectedConfigMap',
                    sourceIndex: 0,
                    name: 'app-config',
                    items: [{ key: 'settings.json', path: 'settings' }],
                  },
                  {
                    sourceKind: 'projectedSecret',
                    sourceIndex: 1,
                    name: 'app-secret',
                    optional: true,
                    items: [{ key: 'token', path: 'settings/app' }],
                  },
                ],
              },
            ],
            { namespace: 'prod', templatePath: 'templates/checkout.yaml', documentIndex: 1 },
          ),
        ],
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.truncated).toBe(false);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.findings).toEqual([
      {
        code: 'projected-config-secret-prefix-conflict',
        change: 'introduced',
        workload: {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          name: 'checkout',
          namespace: 'prod',
          source: { templatePath: 'templates/checkout.yaml', documentIndex: 1 },
        },
        volumeName: 'bundle',
        filePath: 'settings',
        descendantPath: 'settings/app',
        fileSource: {
          sourceKind: 'projectedConfigMap',
          sourceIndex: 0,
          name: 'app-config',
          keys: ['settings.json'],
          optional: false,
        },
        descendantSource: {
          sourceKind: 'projectedSecret',
          sourceIndex: 1,
          name: 'app-secret',
          keys: ['token'],
          optional: true,
        },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.preexistingFindings).toEqual([]);
    expect(result.resolvedFindings).toEqual([]);
    expect(result.equalPathOverlaps).toEqual([]);
    expect(result.missingItemInventories).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('compares path segments so settings does not conflict with settings-old/app', () => {
    const result = checkHelmConfigProjectionPrefixConflicts(
      compareInput(
        [],
        [
          workload('api', [
            {
              volumeName: 'bundle',
              volumeKind: 'projected',
              sources: [
                {
                  sourceKind: 'projectedConfigMap',
                  sourceIndex: 0,
                  name: 'cfg',
                  items: [{ key: 'settings', path: 'settings' }],
                },
                {
                  sourceKind: 'projectedSecret',
                  sourceIndex: 1,
                  name: 'sec',
                  items: [{ key: 'app', path: 'settings-old/app' }],
                },
              ],
            },
          ]),
        ],
      ),
    );

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
    expect(result.preexistingFindings).toEqual([]);
    expect(result.resolvedFindings).toEqual([]);
    expect(result.equalPathOverlaps).toEqual([]);
  });

  it('detects conflicts regardless of source order (Secret descendant before ConfigMap file and vice versa)', () => {
    const result = checkHelmConfigProjectionPrefixConflicts(
      compareInput(
        [],
        [
          workload('worker', [
            {
              volumeName: 'reversed',
              volumeKind: 'projected',
              sources: [
                {
                  sourceKind: 'projectedConfigMap',
                  sourceIndex: 3,
                  name: 'cfg-nested',
                  items: [{ key: 'app', path: 'settings/app' }],
                },
                {
                  sourceKind: 'projectedSecret',
                  sourceIndex: 0,
                  name: 'sec-file',
                  items: [{ key: 'raw', path: 'settings' }],
                },
              ],
            },
          ]),
        ],
      ),
    );

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      code: 'projected-config-secret-prefix-conflict',
      change: 'introduced',
      volumeName: 'reversed',
      filePath: 'settings',
      descendantPath: 'settings/app',
      fileSource: {
        sourceKind: 'projectedSecret',
        sourceIndex: 0,
        name: 'sec-file',
        keys: ['raw'],
        optional: false,
      },
      descendantSource: {
        sourceKind: 'projectedConfigMap',
        sourceIndex: 3,
        name: 'cfg-nested',
        keys: ['app'],
        optional: false,
      },
    });
  });

  it('requires a cross-kind pair and ignores ConfigMap/ConfigMap or Secret/Secret prefix pairs', () => {
    const result = checkHelmConfigProjectionPrefixConflicts(
      compareInput(
        [],
        [
          workload('same-kind', [
            {
              volumeName: 'cm-only',
              volumeKind: 'projected',
              sources: [
                {
                  sourceKind: 'projectedConfigMap',
                  sourceIndex: 0,
                  name: 'cm-a',
                  items: [{ key: 'a', path: 'settings' }],
                },
                {
                  sourceKind: 'projectedConfigMap',
                  sourceIndex: 1,
                  name: 'cm-b',
                  items: [{ key: 'b', path: 'settings/app' }],
                },
              ],
            },
            {
              volumeName: 'sec-only',
              volumeKind: 'projected',
              sources: [
                {
                  sourceKind: 'projectedSecret',
                  sourceIndex: 0,
                  name: 'sec-a',
                  items: [{ key: 'a', path: 'settings' }],
                },
                {
                  sourceKind: 'projectedSecret',
                  sourceIndex: 1,
                  name: 'sec-b',
                  items: [{ key: 'b', path: 'settings/app' }],
                },
              ],
            },
          ]),
        ],
      ),
    );

    expect(result.findings).toEqual([]);
    expect(result.preexistingFindings).toEqual([]);
    expect(result.resolvedFindings).toEqual([]);
    expect(result.equalPathOverlaps).toEqual([]);
  });

  it('distinguishes equal cross-kind paths already handled by existing checks', () => {
    const result = checkHelmConfigProjectionPrefixConflicts(
      compareInput(
        [],
        [
          workload('equal', [
            {
              volumeName: 'bundle',
              volumeKind: 'projected',
              sources: [
                {
                  sourceKind: 'projectedConfigMap',
                  sourceIndex: 0,
                  name: 'cm',
                  items: [{ key: 'app.conf', path: 'settings/app.conf' }],
                },
                {
                  sourceKind: 'projectedSecret',
                  sourceIndex: 1,
                  name: 'sec',
                  items: [{ key: 'override.conf', path: 'settings/app.conf' }],
                },
              ],
            },
          ]),
        ],
      ),
    );

    expect(result.findings).toEqual([]);
    expect(result.equalPathOverlaps).toEqual([
      {
        code: 'projected-config-secret-equal-path',
        classification: 'equal-path-handled-separately',
        workload: {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          name: 'equal',
          source: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        },
        volumeName: 'bundle',
        path: 'settings/app.conf',
        firstSource: {
          sourceKind: 'projectedConfigMap',
          sourceIndex: 0,
          name: 'cm',
          keys: ['app.conf'],
          optional: false,
        },
        secondSource: {
          sourceKind: 'projectedSecret',
          sourceIndex: 1,
          name: 'sec',
          keys: ['override.conf'],
          optional: false,
        },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not collide repeated paths in separate volumes or separate workloads', () => {
    const result = checkHelmConfigProjectionPrefixConflicts(
      compareInput(
        [],
        [
          workload(
            'pod-a',
            [
              {
                volumeName: 'vol-a',
                volumeKind: 'projected',
                sources: [
                  {
                    sourceKind: 'projectedConfigMap',
                    sourceIndex: 0,
                    name: 'cm-a',
                    items: [{ key: 'k', path: 'settings' }],
                  },
                ],
              },
              {
                volumeName: 'vol-b',
                volumeKind: 'projected',
                sources: [
                  {
                    sourceKind: 'projectedSecret',
                    sourceIndex: 0,
                    name: 'sec-b',
                    items: [{ key: 'k', path: 'settings/app' }],
                  },
                ],
              },
            ],
            { apiVersion: 'v1', kind: 'Pod', templatePath: 'templates/pod-a.yaml' },
          ),
          workload(
            'job-b',
            [
              {
                volumeName: 'vol-a',
                volumeKind: 'projected',
                sources: [
                  {
                    sourceKind: 'projectedSecret',
                    sourceIndex: 0,
                    name: 'sec-c',
                    items: [{ key: 'k', path: 'settings/app' }],
                  },
                ],
              },
            ],
            { apiVersion: 'batch/v1', kind: 'Job', templatePath: 'templates/job-b.yaml' },
          ),
        ],
      ),
    );

    expect(result.findings).toEqual([]);
    expect(result.equalPathOverlaps).toEqual([]);
  });

  it('reports all conflicting descendants under a colliding file path', () => {
    const result = checkHelmConfigProjectionPrefixConflicts(
      compareInput(
        [],
        [
          workload('multi-desc', [
            {
              volumeName: 'bundle',
              volumeKind: 'projected',
              sources: [
                {
                  sourceKind: 'projectedConfigMap',
                  sourceIndex: 0,
                  name: 'cfg',
                  items: [{ key: 'root', path: 'settings' }],
                },
                {
                  sourceKind: 'projectedSecret',
                  sourceIndex: 1,
                  name: 'sec',
                  items: [
                    { key: 'z', path: 'settings/sub/c' },
                    { key: 'a', path: 'settings/a' },
                    { key: 'b', path: 'settings/b' },
                  ],
                },
              ],
            },
          ]),
        ],
      ),
    );

    expect(result.findings.map((f) => [f.filePath, f.descendantPath])).toEqual([
      ['settings', 'settings/a'],
      ['settings', 'settings/b'],
      ['settings', 'settings/sub/c'],
    ]);
  });

  it('tracks preexisting conflicts and resolved formerly conflicting projections separately', () => {
    const preexistingVol: HelmProjectionVolumeDeclaration = {
      volumeName: 'stay',
      volumeKind: 'projected',
      sources: [
        {
          sourceKind: 'projectedConfigMap',
          sourceIndex: 0,
          name: 'cm-stay',
          items: [{ key: 'k', path: 'stay' }],
        },
        {
          sourceKind: 'projectedSecret',
          sourceIndex: 1,
          name: 'sec-stay',
          items: [{ key: 's', path: 'stay/token' }],
        },
      ],
    };

    const reorderedPreexistingVol: HelmProjectionVolumeDeclaration = {
      volumeName: 'stay',
      volumeKind: 'projected',
      sources: [
        {
          sourceKind: 'projectedSecret',
          sourceIndex: 0,
          name: 'sec-stay',
          items: [{ key: 's', path: 'stay/token' }],
        },
        {
          sourceKind: 'projectedConfigMap',
          sourceIndex: 1,
          name: 'cm-stay',
          items: [{ key: 'k', path: 'stay' }],
        },
      ],
    };

    const result = checkHelmConfigProjectionPrefixConflicts(
      compareInput(
        [
          workload('app', [
            preexistingVol,
            {
              volumeName: 'fixed',
              volumeKind: 'projected',
              sources: [
                {
                  sourceKind: 'projectedConfigMap',
                  sourceIndex: 0,
                  name: 'cm-fixed',
                  items: [{ key: 'k', path: 'config' }],
                },
                {
                  sourceKind: 'projectedSecret',
                  sourceIndex: 1,
                  name: 'sec-fixed',
                  items: [{ key: 's', path: 'config/pass' }],
                },
              ],
            },
          ]),
        ],
        [
          workload('app', [
            reorderedPreexistingVol,
            {
              volumeName: 'fixed',
              volumeKind: 'projected',
              sources: [
                {
                  sourceKind: 'projectedConfigMap',
                  sourceIndex: 0,
                  name: 'cm-fixed',
                  items: [{ key: 'k', path: 'config/base' }],
                },
                {
                  sourceKind: 'projectedSecret',
                  sourceIndex: 1,
                  name: 'sec-fixed',
                  items: [{ key: 's', path: 'config/pass' }],
                },
              ],
            },
          ]),
        ],
      ),
    );

    expect(result.findings).toEqual([]);
    expect(result.preexistingFindings).toHaveLength(1);
    expect(result.preexistingFindings[0]).toMatchObject({
      code: 'projected-config-secret-prefix-conflict',
      change: 'preexisting',
      volumeName: 'stay',
      filePath: 'stay',
      descendantPath: 'stay/token',
    });
    expect(result.resolvedFindings).toHaveLength(1);
    expect(result.resolvedFindings[0]).toMatchObject({
      code: 'projected-config-secret-prefix-conflict',
      change: 'resolved',
      volumeName: 'fixed',
      filePath: 'config',
      descendantPath: 'config/pass',
    });
  });

  it('records missing or empty item inventories without inventing conflicts', () => {
    const result = checkHelmConfigProjectionPrefixConflicts(
      compareInput(
        [],
        [
          workload('unfiltered', [
            {
              volumeName: 'bundle',
              volumeKind: 'projected',
              sources: [
                { sourceKind: 'projectedConfigMap', sourceIndex: 0, name: 'cm-all' },
                { sourceKind: 'projectedSecret', sourceIndex: 1, name: 'sec-empty', items: [] },
              ],
            },
          ]),
        ],
      ),
    );

    expect(result.findings).toEqual([]);
    expect(result.missingItemInventories).toEqual([
      {
        code: 'missing-item-inventory',
        renderPhase: 'candidate',
        workload: {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          name: 'unfiltered',
          source: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        },
        volumeName: 'bundle',
        sourceKind: 'projectedConfigMap',
        sourceIndex: 0,
        name: 'cm-all',
        optional: false,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'missing-item-inventory',
        renderPhase: 'candidate',
        workload: {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          name: 'unfiltered',
          source: { templatePath: 'templates/deployment.yaml', documentIndex: 0 },
        },
        volumeName: 'bundle',
        sourceKind: 'projectedSecret',
        sourceIndex: 1,
        name: 'sec-empty',
        optional: false,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports unsupported path forms and omitted paths without echoing raw invalid strings', () => {
    const result = checkHelmConfigProjectionPrefixConflicts(
      compareInput(
        [],
        [
          workload('bad-paths', [
            {
              volumeName: 'bundle',
              volumeKind: 'projected',
              sources: [
                {
                  sourceKind: 'projectedConfigMap',
                  sourceIndex: 0,
                  name: 'cfg',
                  items: [
                    { key: 'abs', path: '/etc/secret.conf' },
                    { key: 'trav', path: '../escape.conf' },
                    { key: 'dot', path: './settings' },
                    { key: 'double', path: 'settings//app' },
                    { key: 'slash', path: 'settings/' },
                    { key: 'empty', path: '' },
                    { key: 'missing' },
                  ],
                },
                {
                  sourceKind: 'projectedSecret',
                  sourceIndex: 1,
                  name: 'sec',
                  items: [{ key: 'ok', path: 'settings/app' }],
                },
              ],
            },
          ]),
        ],
      ),
    );

    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((d) => [d.code, 'key' in d ? d.key : undefined])).toEqual([
      ['unsupported-item-path', 'abs'],
      ['unsupported-item-path', 'dot'],
      ['unsupported-item-path', 'double'],
      ['unsupported-item-path', 'empty'],
      ['unsupported-item-path', 'missing'],
      ['unsupported-item-path', 'slash'],
      ['unsupported-item-path', 'trav'],
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('/etc/secret.conf');
    expect(serialized).not.toContain('../escape.conf');
    expect(serialized).not.toContain('./settings');
    expect(serialized).not.toContain('settings//app');
  });

  it('reports unsupported workload templates and duplicate volume names', () => {
    const result = checkHelmConfigProjectionPrefixConflicts(
      compareInput(
        [],
        [
          workload(
            'custom',
            [
              {
                volumeName: 'v',
                volumeKind: 'projected',
                sources: [
                  {
                    sourceKind: 'projectedConfigMap',
                    sourceIndex: 0,
                    name: 'cm',
                    items: [{ key: 'a', path: 'settings' }],
                  },
                  {
                    sourceKind: 'projectedSecret',
                    sourceIndex: 1,
                    name: 'sec',
                    items: [{ key: 'b', path: 'settings/app' }],
                  },
                ],
              },
            ],
            {
              apiVersion: 'argoproj.io/v1alpha1',
              kind: 'Rollout',
              templatePath: 'templates/rollout.yaml',
            },
          ),
          workload(
            'dup',
            [
              {
                volumeName: 'shared',
                volumeKind: 'projected',
                sources: [
                  {
                    sourceKind: 'projectedConfigMap',
                    sourceIndex: 0,
                    name: 'cm',
                    items: [{ key: 'a', path: 'settings' }],
                  },
                ],
              },
              {
                volumeName: 'shared',
                volumeKind: 'projected',
                sources: [
                  {
                    sourceKind: 'projectedSecret',
                    sourceIndex: 0,
                    name: 'sec',
                    items: [{ key: 'b', path: 'settings/app' }],
                  },
                ],
              },
            ],
            { apiVersion: 'apps/v1', kind: 'StatefulSet', templatePath: 'templates/sts.yaml' },
          ),
        ],
      ),
    );

    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'duplicate-volume-name',
      'unsupported-workload-template',
    ]);
  });

  it('returns inconclusive when baseline or candidate render is incomplete or failed', () => {
    const result = checkHelmConfigProjectionPrefixConflicts({
      baseline: snapshot('r1', [], 'incomplete'),
      candidate: snapshot('r2', [], 'failed'),
    });

    expect(result.status).toBe('inconclusive');
    expect(result.truncated).toBe(false);
    expect(result.findings).toEqual([]);
    expect(result.preexistingFindings).toEqual([]);
    expect(result.resolvedFindings).toEqual([]);
    expect(result.equalPathOverlaps).toEqual([]);
    expect(result.missingItemInventories).toEqual([]);
    expect(result.diagnostics).toEqual([
      { code: 'render-unavailable', renderPhase: 'baseline', evidenceLevel: 'static_tool' },
      { code: 'render-unavailable', renderPhase: 'candidate', evidenceLevel: 'static_tool' },
    ]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('rejects secret/config values, invalid volume shapes, duplicate source indices and oversized inputs', () => {
    expect(() =>
      checkHelmConfigProjectionPrefixConflicts(
        compareInput(
          [],
          [
            {
              ...workload('with-data', []),
              data: { token: 'super-secret-value' },
            } as unknown as HelmProjectionWorkloadDeclaration,
          ],
        ),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      checkHelmConfigProjectionPrefixConflicts(
        compareInput(
          [],
          [
            workload('with-secret-data', [
              {
                volumeName: 'bundle',
                volumeKind: 'projected',
                sources: [
                  {
                    sourceKind: 'projectedSecret',
                    sourceIndex: 0,
                    name: 'creds',
                    stringData: { password: 'nope' },
                  } as unknown as HelmProjectionVolumeDeclaration['sources'][number],
                ],
              },
            ]),
          ],
        ),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      checkHelmConfigProjectionPrefixConflicts(
        compareInput(
          [],
          [
            workload('dup-src', [
              {
                volumeName: 'bundle',
                volumeKind: 'projected',
                sources: [
                  { sourceKind: 'projectedConfigMap', sourceIndex: 0, name: 'cm-a' },
                  { sourceKind: 'projectedSecret', sourceIndex: 0, name: 'sec-b' },
                ],
              },
            ]),
          ],
        ),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      checkHelmConfigProjectionPrefixConflicts(
        compareInput(
          [],
          Array.from(
            { length: HELM_CONFIG_PROJECTION_PREFIX_CONFLICT_LIMITS.maxWorkloads + 1 },
            (_, i) => workload(`w-${i}`, [], { documentIndex: i }),
          ),
        ),
      ),
    ).toThrow('invalid normalized input');
  });

  it('sorts output deterministically regardless of input ordering', () => {
    const wA = workload(
      'alpha',
      [
        {
          volumeName: 'v1',
          volumeKind: 'projected',
          sources: [
            {
              sourceKind: 'projectedConfigMap',
              sourceIndex: 0,
              name: 'cm-a',
              items: [{ key: 'k', path: 'a' }],
            },
            {
              sourceKind: 'projectedSecret',
              sourceIndex: 1,
              name: 'sec-a',
              items: [{ key: 's', path: 'a/b' }],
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
              sourceIndex: 0,
              name: 'cm-b',
              items: [{ key: 'k', path: 'b' }],
            },
            {
              sourceKind: 'projectedSecret',
              sourceIndex: 1,
              name: 'sec-b',
              items: [{ key: 's', path: 'b/c' }],
            },
          ],
        },
      ],
      { templatePath: 'templates/b.yaml', documentIndex: 0 },
    );

    const first = checkHelmConfigProjectionPrefixConflicts(compareInput([], [wB, wA]));
    const second = checkHelmConfigProjectionPrefixConflicts(compareInput([], [wA, wB]));
    expect(first).toEqual(second);
    expect(first.findings.map((f) => f.workload.name)).toEqual(['alpha', 'beta']);
  });
});
