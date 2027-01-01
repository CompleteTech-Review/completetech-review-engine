import { describe, expect, it } from 'vitest';
import {
  reviewHelmPodVolumeReadonlyFit,
  type HelmPodVolumeReadonlyTemplate,
} from '../src/helm-pod-volume-readonly-fit.js';

const template = (
  patch: Partial<HelmPodVolumeReadonlyTemplate> = {},
): HelmPodVolumeReadonlyTemplate => {
  const base: HelmPodVolumeReadonlyTemplate = {
    resource: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'api', namespace: 'prod' },
    source: { templatePath: 'templates/api.yaml', documentIndex: 0 },
    volumes: [
      {
        name: 'data',
        sourceKind: 'persistentVolumeClaim',
        sourceReadOnly: true,
        source: { templatePath: 'templates/api.yaml', documentIndex: 0, volumeIndex: 0 },
      },
    ],
    containers: [
      {
        kind: 'container',
        name: 'app',
        mounts: [
          {
            volumeName: 'data',
            mountPath: '/data',
            readOnly: false,
            source: { templatePath: 'templates/api.yaml', documentIndex: 0, mountIndex: 0 },
          },
        ],
      },
    ],
  };
  const value = { ...base, ...patch };
  return {
    ...value,
    volumes: value.volumes.map((v, volumeIndex) => ({
      ...v,
      source: {
        ...v.source,
        templatePath: value.source.templatePath,
        documentIndex: value.source.documentIndex,
        volumeIndex,
      },
    })),
    containers: value.containers.map((c) => ({
      ...c,
      mounts: c.mounts.map((m, mountIndex) => ({
        ...m,
        source: {
          ...m.source,
          templatePath: value.source.templatePath,
          documentIndex: value.source.documentIndex,
          mountIndex,
        },
      })),
    })),
  };
};
const review = (templates: readonly HelmPodVolumeReadonlyTemplate[] = [template()]) =>
  reviewHelmPodVolumeReadonlyFit({ completeness: 'complete', templates });

describe('reviewHelmPodVolumeReadonlyFit', () => {
  it('reports explicit writable intent and attributes both declarations', () => {
    expect(review().findings).toMatchObject([
      {
        code: 'writable-mount-of-readonly-pvc',
        resource: { kind: 'Deployment', name: 'api' },
        container: { kind: 'container', name: 'app' },
        mountPath: '/data',
        volumeSource: { volumeIndex: 0 },
        mountSource: { mountIndex: 0 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });
  it('keeps omitted flags distinct and ignores non-PVC or explicitly writable PVC declarations', () => {
    const omittedMount = template({
      containers: [
        {
          kind: 'container',
          name: 'app',
          mounts: [
            {
              volumeName: 'data',
              mountPath: '/data',
              source: { templatePath: 'templates/api.yaml', documentIndex: 0, mountIndex: 0 },
            },
          ],
        },
      ],
    });
    expect(
      review([
        omittedMount,
        template({
          source: { templatePath: 'templates/other.yaml', documentIndex: 0 },
          volumes: [
            {
              name: 'data',
              sourceKind: 'persistentVolumeClaim',
              source: { templatePath: 'templates/other.yaml', documentIndex: 0, volumeIndex: 0 },
            },
          ],
        }),
        template({
          source: { templatePath: 'templates/third.yaml', documentIndex: 0 },
          volumes: [
            {
              name: 'data',
              sourceKind: 'emptyDir',
              sourceReadOnly: true,
              source: { templatePath: 'templates/third.yaml', documentIndex: 0, volumeIndex: 0 },
            },
          ],
        }),
      ]).findings,
    ).toEqual([]);
  });
  it('checks init containers and all consumers independently', () => {
    const t = template({
      containers: [
        {
          kind: 'initContainer',
          name: 'setup',
          mounts: [
            {
              volumeName: 'data',
              mountPath: '/seed',
              readOnly: false,
              source: { templatePath: 'templates/api.yaml', documentIndex: 0, mountIndex: 1 },
            },
          ],
        },
        {
          kind: 'container',
          name: 'reader',
          mounts: [
            {
              volumeName: 'data',
              mountPath: '/data',
              readOnly: true,
              source: { templatePath: 'templates/api.yaml', documentIndex: 0, mountIndex: 2 },
            },
          ],
        },
        {
          kind: 'container',
          name: 'writer',
          mounts: [
            {
              volumeName: 'data',
              mountPath: '/write',
              readOnly: false,
              source: { templatePath: 'templates/api.yaml', documentIndex: 0, mountIndex: 3 },
            },
          ],
        },
      ],
    });
    expect(review([t]).findings.map((f) => [f.container.kind, f.container.name])).toEqual([
      ['container', 'writer'],
      ['initContainer', 'setup'],
    ]);
  });
  it('scopes equal volume names to each template', () => {
    const t2 = template({
      source: { templatePath: 'templates/other.yaml', documentIndex: 0 },
      volumes: [
        {
          name: 'data',
          sourceKind: 'emptyDir',
          source: { templatePath: 'templates/other.yaml', documentIndex: 0, volumeIndex: 0 },
        },
      ],
      containers: [
        {
          kind: 'container',
          name: 'other',
          mounts: [
            {
              volumeName: 'data',
              mountPath: '/data',
              readOnly: false,
              source: { templatePath: 'templates/other.yaml', documentIndex: 0, mountIndex: 0 },
            },
          ],
        },
      ],
    });
    expect(review([template(), t2]).findings).toHaveLength(1);
  });
  it('reports unknown references and duplicate declarations without attributing an ambiguous source', () => {
    const t = template({
      volumes: [
        template().volumes[0]!,
        {
          ...template().volumes[0]!,
          source: { templatePath: 'templates/api.yaml', documentIndex: 0, volumeIndex: 1 },
        },
      ],
      containers: [
        {
          kind: 'container',
          name: 'app',
          mounts: [
            template().containers[0]!.mounts[0]!,
            {
              volumeName: 'missing',
              mountPath: '/missing',
              source: { templatePath: 'templates/api.yaml', documentIndex: 0, mountIndex: 2 },
            },
          ],
        },
      ],
    });
    const result = review([t]);
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'duplicate-volume-declaration',
      'unknown-volume-reference',
    ]);
  });
  it('returns inconclusive for incomplete and failed renders', () => {
    for (const completeness of ['incomplete', 'failed'] as const)
      expect(reviewHelmPodVolumeReadonlyFit({ completeness, templates: [] })).toMatchObject({
        status: 'inconclusive',
        findings: [],
        diagnostics: [{ code: 'render-unavailable', completeness }],
      });
  });
  it('is deterministic under template, volume and consumer permutations and does not mutate input', () => {
    const a = template();
    const b = template({
      resource: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'worker' },
      source: { templatePath: 'templates/worker.yaml', documentIndex: 0 },
      volumes: [
        {
          name: 'data',
          sourceKind: 'persistentVolumeClaim',
          sourceReadOnly: true,
          source: { templatePath: 'templates/worker.yaml', documentIndex: 0, volumeIndex: 0 },
        },
      ],
      containers: [
        {
          kind: 'container',
          name: 'app',
          mounts: [
            {
              volumeName: 'data',
              mountPath: '/data',
              readOnly: false,
              source: { templatePath: 'templates/worker.yaml', documentIndex: 0, mountIndex: 0 },
            },
          ],
        },
      ],
    });
    const input = { completeness: 'complete' as const, templates: [a, b] };
    const before = structuredClone(input);
    expect(reviewHelmPodVolumeReadonlyFit(input)).toEqual(
      reviewHelmPodVolumeReadonlyFit({ ...input, templates: [b, a] }),
    );
    expect(input).toEqual(before);
  });
  it('rejects malformed and sparse inputs and enforces exact input and output boundaries', () => {
    expect(() =>
      reviewHelmPodVolumeReadonlyFit({
        completeness: 'complete',
        templates: [
          template({
            containers: [
              {
                kind: 'container',
                name: 'app',
                mounts: [
                  {
                    volumeName: 'data',
                    mountPath: '/x',
                    readOnly: 'false' as unknown as boolean,
                    source: { templatePath: 'templates/api.yaml', documentIndex: 0 },
                  },
                ],
              },
            ],
          }),
        ],
      }),
    ).toThrow('invalid normalized input');
    const sparse = Array(1);
    expect(() =>
      reviewHelmPodVolumeReadonlyFit({
        completeness: 'complete',
        templates: sparse as unknown as readonly HelmPodVolumeReadonlyTemplate[],
      }),
    ).toThrow('invalid normalized input');
    expect(
      review(
        Array.from({ length: 10_000 }, (_, i) =>
          template({ source: { templatePath: `t${i}.yaml`, documentIndex: 0 } }),
        ),
      ),
    ).toMatchObject({ status: 'complete' });
    expect(() =>
      review(
        Array.from({ length: 10_001 }, (_, i) =>
          template({ source: { templatePath: `t${i}.yaml`, documentIndex: 0 } }),
        ),
      ),
    ).toThrow('invalid normalized input');
    const many = template({
      containers: [
        {
          kind: 'container',
          name: 'app',
          mounts: Array.from({ length: 256 }, (_, i) => ({
            volumeName: 'data',
            mountPath: `/data/${i}`,
            readOnly: false,
            source: { templatePath: 'templates/api.yaml', documentIndex: 0, mountIndex: i },
          })),
        },
      ],
    });
    expect(review([many]).findings).toHaveLength(256);
  });
});
