import { describe, expect, it } from 'vitest';
import { inspectHelmContainerVolumeSubpaths } from '../src/helm-container-volume-subpath.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '2.1.0' };
const podResource = (documentIndex: number, name: string) => ({
  documentIndex,
  apiVersion: 'apps/v1',
  kind: 'Deployment',
  name,
});
const inventory = (
  documents: ReturnType<typeof podResource>[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: 'render-42',
    completeness,
    templates: [{ path: 'templates/workloads.yaml', documents }],
    validation: { chart, renderRevision: 'render-42', report: [] },
  });
const inspect = (
  docs: ReturnType<typeof podResource>[],
  workloads: Parameters<typeof inspectHelmContainerVolumeSubpaths>[0]['workloads'],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) => inspectHelmContainerVolumeSubpaths({ inventory: inventory(docs, completeness), workloads });

describe('Helm container volume subPaths', () => {
  it('accepts nested files and directory prefixes in explicit projected item paths', () => {
    const result = inspect(
      [podResource(0, 'api')],
      [
        {
          templatePath: 'templates/workloads.yaml',
          documentIndex: 0,
          mountInventoryStatus: 'complete',
          volumeInventoryStatus: 'complete',
          volumes: [
            {
              name: 'settings',
              projections: [
                {
                  sourceKind: 'configMap',
                  itemInventoryStatus: 'complete',
                  items: [
                    { key: 'config', path: 'etc/app/config.yaml' },
                    { key: 'cert', path: 'etc/app/tls/cert.pem' },
                  ],
                },
              ],
            },
          ],
          mounts: [
            {
              volumeName: 'settings',
              containerGroup: 'containers',
              containerIndex: 0,
              mountIndex: 0,
              subPath: 'etc/app/config.yaml',
            },
            {
              volumeName: 'settings',
              containerGroup: 'containers',
              containerIndex: 0,
              mountIndex: 1,
              subPath: 'etc/app/tls',
            },
          ],
        },
      ],
    );
    expect(result.findings).toEqual([]);
    expect(result.status).toBe('complete');
  });

  it('detects a missing projected path even when its volume and original key exist', () => {
    const result = inspect(
      [podResource(0, 'api')],
      [
        {
          templatePath: 'templates/workloads.yaml',
          documentIndex: 0,
          mountInventoryStatus: 'complete',
          volumeInventoryStatus: 'complete',
          volumes: [
            {
              name: 'settings',
              projections: [
                {
                  sourceKind: 'secret',
                  itemInventoryStatus: 'complete',
                  items: [{ key: 'config', path: 'renamed/app.yaml' }],
                },
              ],
            },
          ],
          mounts: [
            {
              volumeName: 'settings',
              containerGroup: 'containers',
              containerIndex: 0,
              mountIndex: 0,
              subPath: 'config',
            },
          ],
        },
      ],
    );
    expect(result.findings).toMatchObject([
      {
        code: 'missing-projected-subpath',
        subPath: 'config',
        volumeName: 'settings',
        workload: { name: 'api' },
      },
    ]);
  });

  it('scopes matching volume names to their workload document', () => {
    const result = inspect(
      [podResource(0, 'good'), podResource(1, 'bad')],
      [
        {
          templatePath: 'templates/workloads.yaml',
          documentIndex: 0,
          mountInventoryStatus: 'complete',
          volumeInventoryStatus: 'complete',
          volumes: [
            {
              name: 'cfg',
              projections: [
                {
                  sourceKind: 'configMap',
                  itemInventoryStatus: 'complete',
                  items: [{ key: 'x', path: 'present' }],
                },
              ],
            },
          ],
          mounts: [
            {
              volumeName: 'cfg',
              containerGroup: 'containers',
              containerIndex: 0,
              mountIndex: 0,
              subPath: 'present',
            },
          ],
        },
        {
          templatePath: 'templates/workloads.yaml',
          documentIndex: 1,
          mountInventoryStatus: 'complete',
          volumeInventoryStatus: 'complete',
          volumes: [
            {
              name: 'cfg',
              projections: [
                {
                  sourceKind: 'configMap',
                  itemInventoryStatus: 'complete',
                  items: [{ key: 'x', path: 'elsewhere' }],
                },
              ],
            },
          ],
          mounts: [
            {
              volumeName: 'cfg',
              containerGroup: 'containers',
              containerIndex: 0,
              mountIndex: 0,
              subPath: 'present',
            },
          ],
        },
      ],
    );
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.workload.name).toBe('bad');
  });

  it('skips dynamic subPathExpr and reports unavailable projections as inconclusive', () => {
    const result = inspect(
      [podResource(0, 'api')],
      [
        {
          templatePath: 'templates/workloads.yaml',
          documentIndex: 0,
          mountInventoryStatus: 'complete',
          volumeInventoryStatus: 'complete',
          volumes: [
            {
              name: 'cfg',
              projections: [{ sourceKind: 'configMap', itemInventoryStatus: 'unavailable' }],
            },
          ],
          mounts: [
            {
              volumeName: 'cfg',
              containerGroup: 'containers',
              containerIndex: 0,
              mountIndex: 0,
              subPathExpr: '$(FILE)',
            },
            {
              volumeName: 'cfg',
              containerGroup: 'containers',
              containerIndex: 0,
              mountIndex: 1,
              subPath: 'settings.yaml',
            },
          ],
        },
      ],
    );
    expect(result.findings).toEqual([]);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      'projection-inventory-unavailable',
    );
  });

  it('requires complete per-document inventories and a complete render', () => {
    const docs = [podResource(0, 'api')];
    expect(inspect(docs, []).status).toBe('inconclusive');
    expect(
      inspect(docs, [
        {
          templatePath: 'templates/workloads.yaml',
          documentIndex: 0,
          mountInventoryStatus: 'unavailable',
          volumeInventoryStatus: 'complete',
          volumes: [],
          mounts: [],
        },
      ]).status,
    ).toBe('inconclusive');
    expect(inspect(docs, [], 'incomplete').findings).toEqual([]);
  });
});
