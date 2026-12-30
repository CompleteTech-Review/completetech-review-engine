import { describe, expect, it } from 'vitest';
import { validateHelmBlockVolumeDevices } from '../src/helm-block-volume-devices.js';

const chart = { name: 'shop', version: '2.1.0' };
const pod = (name: string, spec: Record<string, unknown>, namespace?: string) => ({
  apiVersion: 'v1',
  kind: 'Pod',
  metadata: { name, ...(namespace ? { namespace } : {}) },
  spec,
});
const check = (
  documents: readonly unknown[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  validateHelmBlockVolumeDevices({
    chart,
    renderRevision: 'render-42',
    completeness,
    templates: [{ path: 'templates/pods.yaml', documents }],
  });

describe('Helm block volume device validation', () => {
  it('accepts Block claims and reports explicit Filesystem claims as invalid devices', () => {
    const result = check([
      {
        apiVersion: 'v1',
        kind: 'PersistentVolumeClaim',
        metadata: { name: 'block', namespace: 'db' },
        spec: { volumeMode: 'Block' },
      },
      {
        apiVersion: 'v1',
        kind: 'PersistentVolumeClaim',
        metadata: { name: 'files', namespace: 'db' },
        spec: { volumeMode: 'Filesystem' },
      },
      pod(
        'disk-user',
        {
          volumes: [
            { name: 'ok', persistentVolumeClaim: { claimName: 'block' } },
            { name: 'bad', persistentVolumeClaim: { claimName: 'files' } },
          ],
          containers: [
            {
              name: 'app',
              volumeDevices: [
                { name: 'ok', devicePath: '/dev/ok' },
                { name: 'bad', devicePath: '/dev/bad' },
              ],
            },
          ],
        },
        'db',
      ),
    ]);
    expect(result.findings.map((f) => f.code)).toEqual(['filesystem-claim-used-as-device']);
    expect(result.findings[0]).toMatchObject({
      templatePath: 'templates/pods.yaml',
      documentIndex: 2,
      devicePath: '/dev/bad',
    });
  });

  it('reports dangling devices, duplicate paths and device/mount conflicts within a container', () => {
    const result = check([
      pod('worker', {
        volumes: [{ name: 'disk', emptyDir: {} }],
        containers: [
          {
            name: 'app',
            volumeDevices: [
              { name: 'disk', devicePath: '/dev/x' },
              { name: 'missing', devicePath: '/dev/x' },
            ],
            volumeMounts: [{ name: 'disk', mountPath: '/data' }],
          },
        ],
        initContainers: [
          { name: 'init', volumeDevices: [{ name: 'ghost', devicePath: '/dev/g' }] },
        ],
      }),
    ]);
    expect(result.findings.map((f) => f.code)).toEqual([
      'dangling-volume-device',
      'dangling-volume-device',
    ]);
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'device-mount-conflict',
      'duplicate-device-path',
    ]);
  });

  it('keeps external and unknown-mode claims inconclusive and isolates same names by pod', () => {
    const result = check([
      { apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: { name: 'shared' }, spec: {} },
      pod('one', {
        volumes: [{ name: 'v', persistentVolumeClaim: { claimName: 'shared' } }],
        containers: [{ volumeDevices: [{ name: 'v', devicePath: '/dev/v' }] }],
      }),
      pod('two', { containers: [{ volumeDevices: [{ name: 'v', devicePath: '/dev/v' }] }] }),
    ]);
    expect(result.findings.map((f) => f.code)).toEqual(['dangling-volume-device']);
    expect(result.diagnostics.map((d) => d.code)).toEqual(['claim-mode-unknown']);
  });

  it('handles StatefulSet claim templates and suppresses findings for incomplete render data', () => {
    const stateful = {
      apiVersion: 'apps/v1',
      kind: 'StatefulSet',
      metadata: { name: 'db' },
      spec: {
        volumeClaimTemplates: [{ metadata: { name: 'data' }, spec: { volumeMode: 'Block' } }],
        template: {
          spec: {
            containers: [
              { name: 'db', volumeDevices: [{ name: 'data', devicePath: '/dev/data' }] },
            ],
          },
        },
      },
    };
    expect(check([stateful]).findings).toEqual([]);
    expect(
      check(
        [
          pod('x', {
            containers: [{ volumeDevices: [{ name: 'gone', devicePath: '/dev/gone' }] }],
          }),
        ],
        'incomplete',
      ).findings,
    ).toEqual([]);
  });
});
