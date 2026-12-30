import { describe, expect, it } from 'vitest';
import {
  checkHelmVolumeKeyCoverage,
  HELM_VOLUME_KEY_LIMITS,
  type HelmConfigMapKeyInventoryEntry,
  type HelmVolumeKeyCoverageInput,
  type HelmWorkloadVolumeDeclaration,
} from '../src/helm-volume-key-coverage.js';

const chart = { name: 'payments', version: '1.4.0' };

const configMap = (
  name: string,
  keys: readonly string[],
  options: {
    namespace?: string;
    templatePath?: string;
    documentIndex?: number;
    keyInventoryStatus?: 'available' | 'unavailable';
  } = {},
): HelmConfigMapKeyInventoryEntry => ({
  apiVersion: 'v1',
  kind: 'ConfigMap',
  name,
  ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
  source: {
    templatePath: options.templatePath ?? 'templates/configmap.yaml',
    documentIndex: options.documentIndex ?? 0,
  },
  keyInventoryStatus: options.keyInventoryStatus ?? 'available',
  ...(options.keyInventoryStatus === 'unavailable' ? {} : { keys }),
});

const workload = (
  name: string,
  volumeRefs: HelmWorkloadVolumeDeclaration['volumeRefs'],
  options: {
    apiVersion?: string;
    kind?: string;
    namespace?: string;
    templatePath?: string;
    documentIndex?: number;
  } = {},
): HelmWorkloadVolumeDeclaration => ({
  apiVersion: options.apiVersion ?? 'apps/v1',
  kind: options.kind ?? 'Deployment',
  name,
  ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
  source: {
    templatePath: options.templatePath ?? 'templates/deployment.yaml',
    documentIndex: options.documentIndex ?? 0,
  },
  volumeRefs,
});

const inventoryInput = (
  overrides: Partial<HelmVolumeKeyCoverageInput> = {},
): HelmVolumeKeyCoverageInput => ({
  chart,
  renderRevision: 'render-1',
  completeness: 'complete',
  configMaps: [],
  workloads: [],
  ...overrides,
});

describe('Helm volume key coverage', () => {
  it('reports a missing explicitly selected key when a retained ConfigMap loses one key', () => {
    const result = checkHelmVolumeKeyCoverage(
      inventoryInput({
        configMaps: [
          configMap('app-settings', ['log.level'], {
            namespace: 'prod',
            templatePath: 'templates/configmap.yaml',
            documentIndex: 0,
          }),
        ],
        workloads: [
          workload(
            'checkout',
            [
              {
                volumeName: 'settings-vol',
                sourceKind: 'configMap',
                configMapName: 'app-settings',
                items: [
                  { key: 'log.level', path: 'log.level' },
                  { key: 'feature.flags', path: 'flags.json' },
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
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.missingKeys).toEqual([
      {
        code: 'missing-configmap-key',
        key: 'feature.flags',
        workload: {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          name: 'checkout',
          namespace: 'prod',
          source: { templatePath: 'templates/checkout.yaml', documentIndex: 1 },
        },
        volumeName: 'settings-vol',
        sourceKind: 'configMap',
        configMap: { name: 'app-settings', namespace: 'prod' },
        configMapSource: { templatePath: 'templates/configmap.yaml', documentIndex: 0 },
        optional: false,
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.optionalReferences).toEqual([]);
    expect(result.unfilteredMounts).toEqual([]);
    expect(result.unavailableKeyInventories).toEqual([]);
    expect(result.ambiguousResources).toEqual([]);
    expect(result.unresolvedResources).toEqual([]);
  });

  it('does not satisfy a missing key from a different ConfigMap that has that key', () => {
    const result = checkHelmVolumeKeyCoverage(
      inventoryInput({
        configMaps: [
          configMap('app-settings', ['log.level'], {
            namespace: 'prod',
            templatePath: 'templates/configmap-a.yaml',
            documentIndex: 0,
          }),
          configMap('other-settings', ['feature.flags'], {
            namespace: 'prod',
            templatePath: 'templates/configmap-b.yaml',
            documentIndex: 0,
          }),
        ],
        workloads: [
          workload(
            'checkout',
            [
              {
                volumeName: 'settings-vol',
                sourceKind: 'configMap',
                configMapName: 'app-settings',
                items: [{ key: 'feature.flags' }],
              },
            ],
            { namespace: 'prod' },
          ),
        ],
      }),
    );

    expect(result.missingKeys).toHaveLength(1);
    expect(result.missingKeys[0]?.configMap.name).toBe('app-settings');
    expect(result.missingKeys[0]?.configMapSource).toEqual({
      templatePath: 'templates/configmap-a.yaml',
      documentIndex: 0,
    });
  });

  it('matches ConfigMaps strictly within the same namespace without inferring default', () => {
    const result = checkHelmVolumeKeyCoverage(
      inventoryInput({
        configMaps: [
          configMap('shared-config', ['api.url'], {
            namespace: 'staging',
            templatePath: 'templates/cm-staging.yaml',
            documentIndex: 0,
          }),
          configMap('shared-config', ['other.key'], {
            namespace: 'prod',
            templatePath: 'templates/cm-prod.yaml',
            documentIndex: 0,
          }),
          configMap('shared-config', ['api.url'], {
            namespace: 'default',
            templatePath: 'templates/cm-default.yaml',
            documentIndex: 0,
          }),
        ],
        workloads: [
          workload(
            'worker-prod',
            [
              {
                volumeName: 'cfg',
                sourceKind: 'configMap',
                configMapName: 'shared-config',
                items: [{ key: 'api.url' }],
              },
            ],
            { namespace: 'prod', templatePath: 'templates/prod.yaml', documentIndex: 0 },
          ),
          workload(
            'worker-staging',
            [
              {
                volumeName: 'cfg',
                sourceKind: 'configMap',
                configMapName: 'shared-config',
                items: [{ key: 'api.url' }],
              },
            ],
            { namespace: 'staging', templatePath: 'templates/staging.yaml', documentIndex: 0 },
          ),
          workload(
            'worker-no-ns',
            [
              {
                volumeName: 'cfg',
                sourceKind: 'configMap',
                configMapName: 'shared-config',
                items: [{ key: 'api.url' }],
              },
            ],
            { templatePath: 'templates/no-ns.yaml', documentIndex: 0 },
          ),
        ],
      }),
    );

    expect(result.missingKeys).toHaveLength(1);
    expect(result.missingKeys[0]?.workload.name).toBe('worker-prod');
    expect(result.missingKeys[0]?.configMapSource).toEqual({
      templatePath: 'templates/cm-prod.yaml',
      documentIndex: 0,
    });

    expect(result.unresolvedResources).toEqual([
      {
        code: 'unresolved-configmap-resource',
        workload: {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          name: 'worker-no-ns',
          source: { templatePath: 'templates/no-ns.yaml', documentIndex: 0 },
        },
        volumeName: 'cfg',
        sourceKind: 'configMap',
        configMap: { name: 'shared-config' },
        optional: false,
        selectedKeys: ['api.url'],
        evidenceLevel: 'static_tool',
      },
    ]);
    expect('namespace' in result.unresolvedResources[0]!.configMap).toBe(false);
  });

  it('checks projectedConfigMap sources and clears findings on a corrected render', () => {
    const broken = checkHelmVolumeKeyCoverage(
      inventoryInput({
        renderRevision: 'render-broken',
        configMaps: [
          configMap('projected-cfg', ['present.yaml'], {
            namespace: 'prod',
            templatePath: 'templates/projected-cm.yaml',
            documentIndex: 2,
          }),
        ],
        workloads: [
          workload(
            'gateway',
            [
              {
                volumeName: 'bundle',
                sourceKind: 'projectedConfigMap',
                configMapName: 'projected-cfg',
                items: [
                  { key: 'present.yaml', path: 'present.yaml' },
                  { key: 'routing.yaml', path: 'routing.yaml' },
                  { key: 'routing.yaml', path: 'routing-backup.yaml' },
                ],
              },
            ],
            { namespace: 'prod', templatePath: 'templates/gateway.yaml', documentIndex: 0 },
          ),
        ],
      }),
    );

    expect(broken.missingKeys).toHaveLength(1);
    expect(broken.missingKeys[0]).toMatchObject({
      code: 'missing-configmap-key',
      key: 'routing.yaml',
      sourceKind: 'projectedConfigMap',
      volumeName: 'bundle',
      configMapSource: { templatePath: 'templates/projected-cm.yaml', documentIndex: 2 },
      workload: {
        name: 'gateway',
        namespace: 'prod',
        source: { templatePath: 'templates/gateway.yaml', documentIndex: 0 },
      },
      evidenceLevel: 'static_tool',
    });

    const corrected = checkHelmVolumeKeyCoverage(
      inventoryInput({
        renderRevision: 'render-fixed',
        configMaps: [
          configMap('projected-cfg', ['present.yaml', 'routing.yaml'], {
            namespace: 'prod',
            templatePath: 'templates/projected-cm.yaml',
            documentIndex: 2,
          }),
        ],
        workloads: [
          workload(
            'gateway',
            [
              {
                volumeName: 'bundle',
                sourceKind: 'projectedConfigMap',
                configMapName: 'projected-cfg',
                items: [
                  { key: 'present.yaml', path: 'present.yaml' },
                  { key: 'routing.yaml', path: 'routing.yaml' },
                ],
              },
            ],
            { namespace: 'prod', templatePath: 'templates/gateway.yaml', documentIndex: 0 },
          ),
        ],
      }),
    );

    expect(corrected.status).toBe('complete');
    expect(corrected.missingKeys).toEqual([]);
    expect(corrected.optionalReferences).toEqual([]);
    expect(corrected.unfilteredMounts).toEqual([]);
    expect(corrected.unavailableKeyInventories).toEqual([]);
    expect(corrected.ambiguousResources).toEqual([]);
    expect(corrected.unresolvedResources).toEqual([]);
    expect(corrected.diagnostics).toEqual([]);
    expect(corrected.evidenceCeiling).toBe('static_tool');
  });

  it('separates optional missing keys, unfiltered mounts, unavailable inventories and ambiguous resources', () => {
    const result = checkHelmVolumeKeyCoverage(
      inventoryInput({
        configMaps: [
          configMap('optional-cm', ['present'], {
            namespace: 'prod',
            templatePath: 'templates/cm-opt.yaml',
            documentIndex: 0,
          }),
          configMap('unfiltered-cm', ['anything'], {
            namespace: 'prod',
            templatePath: 'templates/cm-unfiltered.yaml',
            documentIndex: 0,
          }),
          configMap('opaque-cm', [], {
            namespace: 'prod',
            templatePath: 'templates/cm-opaque.yaml',
            documentIndex: 0,
            keyInventoryStatus: 'unavailable',
          }),
          configMap('dup-cm', ['k1'], {
            namespace: 'prod',
            templatePath: 'templates/cm-dup-a.yaml',
            documentIndex: 0,
          }),
          configMap('dup-cm', ['k1', 'k2'], {
            namespace: 'prod',
            templatePath: 'templates/cm-dup-b.yaml',
            documentIndex: 1,
          }),
        ],
        workloads: [
          workload(
            'api',
            [
              {
                volumeName: 'opt-vol',
                sourceKind: 'configMap',
                configMapName: 'optional-cm',
                optional: true,
                items: [{ key: 'missing-opt' }],
              },
              {
                volumeName: 'all-vol',
                sourceKind: 'projectedConfigMap',
                configMapName: 'unfiltered-cm',
              },
              {
                volumeName: 'opaque-vol',
                sourceKind: 'configMap',
                configMapName: 'opaque-cm',
                items: [{ key: 'needed' }],
              },
              {
                volumeName: 'dup-vol',
                sourceKind: 'configMap',
                configMapName: 'dup-cm',
                items: [{ key: 'k2' }],
              },
            ],
            { namespace: 'prod', templatePath: 'templates/api.yaml', documentIndex: 0 },
          ),
        ],
      }),
    );

    expect(result.missingKeys).toEqual([]);
    expect(result.optionalReferences).toEqual([
      {
        code: 'optional-missing-configmap-key',
        key: 'missing-opt',
        workload: {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          name: 'api',
          namespace: 'prod',
          source: { templatePath: 'templates/api.yaml', documentIndex: 0 },
        },
        volumeName: 'opt-vol',
        sourceKind: 'configMap',
        configMap: { name: 'optional-cm', namespace: 'prod' },
        configMapSource: { templatePath: 'templates/cm-opt.yaml', documentIndex: 0 },
        optional: true,
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.unfilteredMounts).toEqual([
      {
        code: 'unfiltered-configmap-mount',
        workload: {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          name: 'api',
          namespace: 'prod',
          source: { templatePath: 'templates/api.yaml', documentIndex: 0 },
        },
        volumeName: 'all-vol',
        sourceKind: 'projectedConfigMap',
        configMap: { name: 'unfiltered-cm', namespace: 'prod' },
        configMapSource: { templatePath: 'templates/cm-unfiltered.yaml', documentIndex: 0 },
        optional: false,
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.unavailableKeyInventories).toEqual([
      {
        code: 'configmap-key-inventory-unavailable',
        workload: {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          name: 'api',
          namespace: 'prod',
          source: { templatePath: 'templates/api.yaml', documentIndex: 0 },
        },
        volumeName: 'opaque-vol',
        sourceKind: 'configMap',
        configMap: { name: 'opaque-cm', namespace: 'prod' },
        configMapSource: { templatePath: 'templates/cm-opaque.yaml', documentIndex: 0 },
        optional: false,
        selectedKeys: ['needed'],
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.ambiguousResources).toEqual([
      {
        code: 'ambiguous-configmap-resource',
        workload: {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          name: 'api',
          namespace: 'prod',
          source: { templatePath: 'templates/api.yaml', documentIndex: 0 },
        },
        volumeName: 'dup-vol',
        sourceKind: 'configMap',
        configMap: { name: 'dup-cm', namespace: 'prod' },
        configMapSources: [
          { templatePath: 'templates/cm-dup-a.yaml', documentIndex: 0 },
          { templatePath: 'templates/cm-dup-b.yaml', documentIndex: 1 },
        ],
        optional: false,
        selectedKeys: ['k2'],
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.unresolvedResources).toEqual([]);
  });

  it('treats failed and incomplete renders as inconclusive without reporting missing keys', () => {
    for (const completeness of ['failed', 'incomplete'] as const) {
      const result = checkHelmVolumeKeyCoverage(
        inventoryInput({
          completeness,
          configMaps: [configMap('cfg', [], { namespace: 'prod' })],
          workloads: [
            workload(
              'app',
              [
                {
                  volumeName: 'v',
                  sourceKind: 'configMap',
                  configMapName: 'cfg',
                  items: [{ key: 'missing' }],
                },
              ],
              { namespace: 'prod' },
            ),
          ],
        }),
      );

      expect(result.status).toBe('inconclusive');
      expect(result.completeness).toBe(completeness);
      expect(result.missingKeys).toEqual([]);
      expect(result.diagnostics).toEqual([
        { code: 'render-unavailable', evidenceLevel: 'static_tool' },
      ]);
      expect(result.evidenceCeiling).toBe('static_tool');
    }
  });

  it('rejects Secrets, configuration values, inconsistent unavailable inventories and oversized inputs', () => {
    expect(() =>
      checkHelmVolumeKeyCoverage(
        inventoryInput({
          configMaps: [
            {
              ...configMap('secret-like', ['token']),
              kind: 'Secret',
            } as unknown as HelmConfigMapKeyInventoryEntry,
          ],
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      checkHelmVolumeKeyCoverage(
        inventoryInput({
          configMaps: [
            {
              ...configMap('with-values', ['api.url']),
              data: { 'api.url': 'https://example.invalid' },
            } as unknown as HelmConfigMapKeyInventoryEntry,
          ],
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      checkHelmVolumeKeyCoverage(
        inventoryInput({
          workloads: [
            workload('app', [
              {
                volumeName: 'sec',
                sourceKind: 'secret',
                configMapName: 'creds',
              } as unknown as HelmWorkloadVolumeDeclaration['volumeRefs'][number],
            ]),
          ],
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      checkHelmVolumeKeyCoverage(
        inventoryInput({
          configMaps: [
            {
              apiVersion: 'v1',
              kind: 'ConfigMap',
              name: 'bad-unavailable',
              source: { templatePath: 'templates/cm.yaml', documentIndex: 0 },
              keyInventoryStatus: 'unavailable',
              keys: ['stale'],
            },
          ],
        }),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      checkHelmVolumeKeyCoverage(
        inventoryInput({
          configMaps: Array.from({ length: HELM_VOLUME_KEY_LIMITS.maxConfigMaps + 1 }, (_, i) =>
            configMap(`cm-${i}`, ['k'], { documentIndex: i }),
          ),
        }),
      ),
    ).toThrow('invalid normalized input');
  });

  it('sorts findings deterministically regardless of input order', () => {
    const cmA = configMap('cm-a', ['present'], {
      namespace: 'prod',
      templatePath: 'templates/a.yaml',
      documentIndex: 0,
    });
    const cmB = configMap('cm-b', ['present'], {
      namespace: 'prod',
      templatePath: 'templates/b.yaml',
      documentIndex: 0,
    });
    const wA = workload(
      'alpha',
      [
        {
          volumeName: 'v1',
          sourceKind: 'configMap',
          configMapName: 'cm-a',
          items: [{ key: 'z-key' }, { key: 'a-key' }],
        },
      ],
      { namespace: 'prod', templatePath: 'templates/w-a.yaml', documentIndex: 0 },
    );
    const wB = workload(
      'beta',
      [
        {
          volumeName: 'v2',
          sourceKind: 'projectedConfigMap',
          configMapName: 'cm-b',
          items: [{ key: 'm-key' }],
        },
      ],
      { namespace: 'prod', templatePath: 'templates/w-b.yaml', documentIndex: 0 },
    );

    const first = checkHelmVolumeKeyCoverage(
      inventoryInput({ configMaps: [cmB, cmA], workloads: [wB, wA] }),
    );
    const second = checkHelmVolumeKeyCoverage(
      inventoryInput({ configMaps: [cmA, cmB], workloads: [wA, wB] }),
    );

    expect(first).toEqual(second);
    expect(first.missingKeys.map((entry) => [entry.workload.name, entry.key])).toEqual([
      ['alpha', 'a-key'],
      ['alpha', 'z-key'],
      ['beta', 'm-key'],
    ]);
  });
});
