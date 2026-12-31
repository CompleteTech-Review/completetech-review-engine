import { describe, expect, it } from 'vitest';
import {
  HELM_INIT_VOLUME_MOUNT_LIMITS,
  reviewHelmContainerVolumeMounts,
  type HelmMountContainerKind,
  type HelmVolumeMountObservation,
} from '../src/helm-init-volume-mounts.js';

const chart = { name: 'shop', version: '2.1.0' };

const obs = (
  overrides: Partial<HelmVolumeMountObservation> & {
    readonly volumeName: string;
    readonly mountPath: string;
    readonly templatePath?: string;
    readonly documentIndex?: number;
    readonly mountIndex?: number;
    readonly workloadName?: string;
    readonly namespace?: string;
    readonly workloadKind?: string;
    readonly apiVersion?: string;
    readonly containerKind?: HelmMountContainerKind;
    readonly containerName?: string;
  },
): HelmVolumeMountObservation => {
  const {
    volumeName,
    mountPath,
    templatePath = 'templates/deployment.yaml',
    documentIndex = 0,
    mountIndex,
    workloadName = 'api',
    namespace = 'prod',
    workloadKind = 'Deployment',
    apiVersion = 'apps/v1',
    containerKind = 'container',
    containerName = 'app',
  } = overrides;

  return {
    workload: {
      apiVersion,
      kind: workloadKind,
      name: workloadName,
      ...(namespace === undefined ? {} : { namespace }),
    },
    container: {
      kind: containerKind,
      name: containerName,
    },
    volumeName,
    mountPath,
    source: {
      templatePath,
      documentIndex,
      ...(mountIndex === undefined ? {} : { mountIndex }),
    },
  };
};

const review = (
  observations: readonly HelmVolumeMountObservation[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
  renderRevision = 'render-42',
) =>
  reviewHelmContainerVolumeMounts({
    chart,
    renderRevision,
    completeness,
    observations,
  });

describe('Helm container volume mount path collision review', () => {
  it('detects collisions when different volume sources share the exact same canonical mount path in one container', () => {
    const result = review([
      obs({
        volumeName: 'config-v1',
        mountPath: '/etc/app',
        templatePath: 'templates/a.yaml',
        documentIndex: 0,
        mountIndex: 0,
      }),
      obs({
        volumeName: 'config-v2',
        mountPath: '/etc/app',
        templatePath: 'templates/b.yaml',
        documentIndex: 1,
        mountIndex: 2,
      }),
    ]);

    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
    expect(result.uncertainMounts).toEqual([]);
    expect(result.duplicateObservationCount).toBe(0);
    expect(result.collisions).toEqual([
      {
        code: 'volume-mount-path-collision',
        evidenceLevel: 'static_tool',
        workload: {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          name: 'api',
          namespace: 'prod',
        },
        container: { kind: 'container', name: 'app' },
        mountPath: '/etc/app',
        volumes: [
          {
            volumeName: 'config-v1',
            sources: [{ templatePath: 'templates/a.yaml', documentIndex: 0, mountIndex: 0 }],
          },
          {
            volumeName: 'config-v2',
            sources: [{ templatePath: 'templates/b.yaml', documentIndex: 1, mountIndex: 2 }],
          },
        ],
      },
    ]);
    expect(result.groups).toHaveLength(1);
    expect(result.groups[0]?.mounts).toHaveLength(2);
  });

  it('detects collisions inside an init container independently from regular containers', () => {
    const result = review([
      obs({
        containerKind: 'initContainer',
        containerName: 'app',
        volumeName: 'seed-a',
        mountPath: '/etc/app',
        templatePath: 'templates/init-a.yaml',
      }),
      obs({
        containerKind: 'initContainer',
        containerName: 'app',
        volumeName: 'seed-b',
        mountPath: '/etc/app',
        templatePath: 'templates/init-b.yaml',
      }),
      obs({
        containerKind: 'container',
        containerName: 'app',
        volumeName: 'runtime-cfg',
        mountPath: '/etc/app',
        templatePath: 'templates/app.yaml',
      }),
    ]);

    expect(result.status).toBe('complete');
    expect(result.groups).toHaveLength(2);
    expect(result.collisions).toHaveLength(1);
    expect(result.collisions[0]?.container).toEqual({ kind: 'initContainer', name: 'app' });
    expect(result.collisions[0]?.volumes.map((entry) => entry.volumeName)).toEqual([
      'seed-a',
      'seed-b',
    ]);
  });

  it('separates regular and init containers with the same name and allows the same path in siblings', () => {
    const result = review([
      obs({
        containerKind: 'initContainer',
        containerName: 'shared',
        volumeName: 'init-vol',
        mountPath: '/data',
      }),
      obs({
        containerKind: 'container',
        containerName: 'shared',
        volumeName: 'app-vol',
        mountPath: '/data',
      }),
      obs({
        containerKind: 'container',
        containerName: 'sidecar',
        volumeName: 'sidecar-vol',
        mountPath: '/data',
      }),
    ]);

    expect(result.status).toBe('complete');
    expect(result.collisions).toEqual([]);
    expect(result.groups).toHaveLength(3);
  });

  it('groups by workload and namespace so different workloads or namespaces do not collide', () => {
    const result = review([
      obs({ workloadName: 'api', namespace: 'prod', volumeName: 'vol-a', mountPath: '/data' }),
      obs({ workloadName: 'api', namespace: 'staging', volumeName: 'vol-b', mountPath: '/data' }),
      obs({ workloadName: 'worker', namespace: 'prod', volumeName: 'vol-c', mountPath: '/data' }),
      obs({
        workloadName: 'api',
        namespace: 'prod',
        workloadKind: 'StatefulSet',
        volumeName: 'vol-d',
        mountPath: '/data',
      }),
    ]);

    expect(result.status).toBe('complete');
    expect(result.collisions).toEqual([]);
    expect(result.groups).toHaveLength(4);
  });

  it('distinguishes nested absolute paths and root path without reporting false collisions', () => {
    const result = review([
      obs({ volumeName: 'root-vol', mountPath: '/' }),
      obs({ volumeName: 'parent-vol', mountPath: '/data' }),
      obs({ volumeName: 'child-vol', mountPath: '/data/sub' }),
      obs({ volumeName: 'sibling-prefix-vol', mountPath: '/data2' }),
    ]);

    expect(result.status).toBe('complete');
    expect(result.collisions).toEqual([]);
    expect(result.uncertainMounts).toEqual([]);
    expect(result.groups[0]?.mounts.map((mount) => mount.mountPath)).toEqual([
      '/',
      '/data',
      '/data/sub',
      '/data2',
    ]);
  });

  it('leaves dynamic and noncanonical mount paths uncertain instead of normalizing them', () => {
    const result = review([
      obs({ volumeName: 'canonical-vol', mountPath: '/etc/app', mountIndex: 0 }),
      obs({ volumeName: 'trailing-vol', mountPath: '/etc/app/', mountIndex: 1 }),
      obs({ volumeName: 'double-slash-vol', mountPath: '/etc//app', mountIndex: 2 }),
      obs({ volumeName: 'dot-vol', mountPath: '/etc/./app', mountIndex: 3 }),
      obs({ volumeName: 'dotdot-vol', mountPath: '/etc/other/../app', mountIndex: 4 }),
      obs({ volumeName: 'relative-vol', mountPath: 'etc/app', mountIndex: 5 }),
      obs({ volumeName: 'helm-template-vol', mountPath: '/etc/{{ .Values.dir }}', mountIndex: 6 }),
      obs({ volumeName: 'env-var-vol', mountPath: '/etc/$(APP_DIR)', mountIndex: 7 }),
      obs({ volumeName: 'brace-var-vol', mountPath: '/etc/${APP_DIR}', mountIndex: 8 }),
    ]);

    expect(result.status).toBe('inconclusive');
    expect(result.collisions).toEqual([]);
    expect(result.uncertainMounts).toHaveLength(8);
    expect(result.uncertainMounts.map((item) => [item.mountPath, item.reason])).toEqual([
      ['/etc/$(APP_DIR)', 'dynamic-mount-path'],
      ['/etc/${APP_DIR}', 'dynamic-mount-path'],
      ['/etc/{{ .Values.dir }}', 'dynamic-mount-path'],
      ['/etc/./app', 'noncanonical-mount-path'],
      ['/etc//app', 'noncanonical-mount-path'],
      ['/etc/app/', 'noncanonical-mount-path'],
      ['/etc/other/../app', 'noncanonical-mount-path'],
      ['etc/app', 'noncanonical-mount-path'],
    ]);
  });

  it('marks incomplete and failed renders inconclusive with no collisions', () => {
    const sample = [
      obs({ volumeName: 'vol-a', mountPath: '/etc/app', templatePath: 'templates/a.yaml' }),
      obs({ volumeName: 'vol-b', mountPath: '/etc/app', templatePath: 'templates/b.yaml' }),
    ];

    for (const completeness of ['incomplete', 'failed'] as const) {
      const result = review(sample, completeness);
      expect(result.completeness).toBe(completeness);
      expect(result.status).toBe('inconclusive');
      expect(result.collisions).toEqual([]);
      expect(result.uncertainMounts).toEqual([]);
      expect(result.groups).toEqual([]);
      expect(result.diagnostics).toEqual([
        { code: 'render-unavailable', completeness, evidenceLevel: 'static_tool' },
      ]);
      expect(result.evidenceCeiling).toBe('static_tool');
    }
  });

  it('deduplicates exact duplicate observations and does not treat the same volume source as a collision', () => {
    const result = review([
      obs({
        volumeName: 'config',
        mountPath: '/etc/app',
        templatePath: 'templates/a.yaml',
        documentIndex: 0,
        mountIndex: 0,
      }),
      obs({
        volumeName: 'config',
        mountPath: '/etc/app',
        templatePath: 'templates/a.yaml',
        documentIndex: 0,
        mountIndex: 0,
      }),
      obs({
        volumeName: 'config',
        mountPath: '/etc/app',
        templatePath: 'templates/b.yaml',
        documentIndex: 1,
        mountIndex: 0,
      }),
    ]);

    expect(result.status).toBe('complete');
    expect(result.duplicateObservationCount).toBe(1);
    expect(result.collisions).toEqual([]);
    expect(result.groups[0]?.mounts).toHaveLength(2);
  });

  it('returns deterministic results regardless of input order', () => {
    const entries = [
      obs({
        workloadName: 'worker',
        containerKind: 'container',
        containerName: 'main',
        volumeName: 'z-vol',
        mountPath: '/var/data',
        templatePath: 'templates/z.yaml',
        documentIndex: 2,
      }),
      obs({
        workloadName: 'api',
        containerKind: 'initContainer',
        containerName: 'init',
        volumeName: 'b-vol',
        mountPath: '/etc/cfg',
        templatePath: 'templates/b.yaml',
        documentIndex: 1,
      }),
      obs({
        workloadName: 'api',
        containerKind: 'initContainer',
        containerName: 'init',
        volumeName: 'a-vol',
        mountPath: '/etc/cfg',
        templatePath: 'templates/a.yaml',
        documentIndex: 0,
      }),
      obs({
        workloadName: 'api',
        containerKind: 'container',
        containerName: 'app',
        volumeName: 'dyn',
        mountPath: '/opt/$(DIR)',
        templatePath: 'templates/c.yaml',
      }),
      obs({
        workloadName: 'worker',
        containerKind: 'container',
        containerName: 'main',
        volumeName: 'a-vol',
        mountPath: '/var/data',
        templatePath: 'templates/a.yaml',
        documentIndex: 0,
      }),
    ];

    const forward = review(entries);
    const reversed = review([...entries].reverse());
    const shuffled = review([entries[3]!, entries[1]!, entries[4]!, entries[0]!, entries[2]!]);

    expect(reversed).toEqual(forward);
    expect(shuffled).toEqual(forward);
  });

  it('rejects forbidden content fields and malformed inputs', () => {
    const base = obs({ volumeName: 'secret-vol', mountPath: '/etc/secret' });

    for (const forbiddenKey of ['data', 'content', 'contents', 'value', 'values', 'secret']) {
      expect(() =>
        review([{ ...base, [forbiddenKey]: 'should-not-be-read' } as HelmVolumeMountObservation]),
      ).toThrow('invalid normalized input');
    }

    expect(() =>
      review([obs({ volumeName: 'bad', mountPath: '/etc/app', templatePath: '../escape.yaml' })]),
    ).toThrow('invalid normalized input');

    expect(() => review([obs({ volumeName: '', mountPath: '/etc/app' })])).toThrow(
      'invalid normalized input',
    );
  });

  it('enforces the observation size limit', () => {
    const oversized = Array.from(
      { length: HELM_INIT_VOLUME_MOUNT_LIMITS.maxObservations + 1 },
      (_, index) =>
        obs({
          workloadName: `workload-${index}`,
          volumeName: 'vol',
          mountPath: '/data',
          templatePath: 'templates/many.yaml',
          documentIndex: index,
        }),
    );

    expect(() => review(oversized)).toThrow('invalid normalized input');
  });
});
