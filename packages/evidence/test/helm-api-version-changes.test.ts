import { describe, expect, it } from 'vitest';
import {
  compareHelmApiVersionChanges,
  type HelmApiVersionResource,
  type HelmApiVersionSnapshot,
} from '../src/helm-api-version-changes.js';

const snapshot = (
  resources: readonly HelmApiVersionResource[],
  overrides: Partial<HelmApiVersionSnapshot> = {},
): HelmApiVersionSnapshot => ({
  chart: { name: 'shop', version: '1.0.0' },
  renderRevision: 'rev-1',
  renderContext: 'prod-values-v1',
  completeness: 'complete',
  resources,
  ...overrides,
});

const resource = (
  apiVersion: string | undefined,
  kind: string | undefined,
  name: string | undefined,
  templatePath: string,
  documentIndex: number,
  namespace?: string,
): HelmApiVersionResource => ({
  ...(apiVersion === undefined ? {} : { apiVersion }),
  ...(kind === undefined ? {} : { kind }),
  ...(name === undefined ? {} : { name }),
  ...(namespace === undefined ? {} : { namespace }),
  source: { templatePath, documentIndex },
});

describe('Helm API version change comparison', () => {
  it('ignores an object moving templates without a version change', () => {
    const result = compareHelmApiVersionChanges({
      base: snapshot([
        resource('apps/v1', 'Deployment', 'api', 'templates/workloads.yaml', 0, 'prod'),
        resource('v1', 'ConfigMap', 'settings', 'templates/config.yaml', 0, 'prod'),
      ]),
      head: snapshot(
        [
          resource('apps/v1', 'Deployment', 'api', 'templates/api/deployment.yaml', 2, 'prod'),
          resource('v1', 'ConfigMap', 'settings', 'templates/shared/settings.yaml', 4, 'prod'),
        ],
        { chart: { name: 'shop', version: '1.1.0' }, renderRevision: 'rev-2' },
      ),
    });

    expect(result).toEqual({
      changes: [],
      diagnostics: [],
      evidenceCeiling: 'static_tool',
    });
  });

  it('reports a version change in place and preserves both template coordinates', () => {
    const result = compareHelmApiVersionChanges({
      base: snapshot([
        resource(
          'autoscaling/v2beta2',
          'HorizontalPodAutoscaler',
          'api',
          'templates/hpa.yaml',
          1,
          'prod',
        ),
      ]),
      head: snapshot(
        [
          resource(
            'autoscaling/v2',
            'HorizontalPodAutoscaler',
            'api',
            'templates/hpa.yaml',
            1,
            'prod',
          ),
        ],
        { renderRevision: 'rev-2' },
      ),
    });

    expect(result).toEqual({
      changes: [
        {
          code: 'api-version-changed',
          group: 'autoscaling',
          isCore: false,
          kind: 'HorizontalPodAutoscaler',
          name: 'api',
          namespace: 'prod',
          fromVersion: 'v2beta2',
          toVersion: 'v2',
          fromApiVersion: 'autoscaling/v2beta2',
          toApiVersion: 'autoscaling/v2',
          baseSource: { templatePath: 'templates/hpa.yaml', documentIndex: 1 },
          headSource: { templatePath: 'templates/hpa.yaml', documentIndex: 1 },
          evidenceLevel: 'static_tool',
        },
      ],
      diagnostics: [],
      evidenceCeiling: 'static_tool',
    });
  });

  it('tracks version changes across template moves with distinct coordinates', () => {
    const result = compareHelmApiVersionChanges({
      base: snapshot([
        resource('networking.k8s.io/v1beta1', 'Ingress', 'edge', 'templates/old.yaml', 0, 'prod'),
      ]),
      head: snapshot(
        [resource('networking.k8s.io/v1', 'Ingress', 'edge', 'templates/new.yaml', 3, 'prod')],
        { renderRevision: 'rev-2' },
      ),
    });

    expect(result.changes).toEqual([
      {
        code: 'api-version-changed',
        group: 'networking.k8s.io',
        isCore: false,
        kind: 'Ingress',
        name: 'edge',
        namespace: 'prod',
        fromVersion: 'v1beta1',
        toVersion: 'v1',
        fromApiVersion: 'networking.k8s.io/v1beta1',
        toApiVersion: 'networking.k8s.io/v1',
        baseSource: { templatePath: 'templates/old.yaml', documentIndex: 0 },
        headSource: { templatePath: 'templates/new.yaml', documentIndex: 3 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('handles equal names in separate namespaces independently', () => {
    const result = compareHelmApiVersionChanges({
      base: snapshot([
        resource(
          'autoscaling/v2beta2',
          'HorizontalPodAutoscaler',
          'api',
          'templates/a.yaml',
          0,
          'alpha',
        ),
        resource('autoscaling/v2', 'HorizontalPodAutoscaler', 'api', 'templates/b.yaml', 0, 'beta'),
      ]),
      head: snapshot(
        [
          resource(
            'autoscaling/v2',
            'HorizontalPodAutoscaler',
            'api',
            'templates/a.yaml',
            0,
            'alpha',
          ),
          resource(
            'autoscaling/v2',
            'HorizontalPodAutoscaler',
            'api',
            'templates/b.yaml',
            0,
            'beta',
          ),
        ],
        { renderRevision: 'rev-2' },
      ),
    });

    expect(result.changes).toHaveLength(1);
    expect(result.changes[0]?.namespace).toBe('alpha');
    expect(result.changes[0]?.fromVersion).toBe('v2beta2');
    expect(result.changes[0]?.toVersion).toBe('v2');
  });

  it('does not invent a version change when the API group changes', () => {
    const result = compareHelmApiVersionChanges({
      base: snapshot([
        resource('extensions/v1beta1', 'Ingress', 'edge', 'templates/ingress.yaml', 0, 'prod'),
        resource('v1', 'Service', 'web', 'templates/service.yaml', 0, 'prod'),
      ]),
      head: snapshot(
        [
          resource('networking.k8s.io/v1', 'Ingress', 'edge', 'templates/ingress.yaml', 0, 'prod'),
          resource('core/v1', 'Service', 'web', 'templates/service.yaml', 0, 'prod'),
        ],
        { renderRevision: 'rev-2' },
      ),
    });

    expect(result.changes).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('handles core API group versions explicitly', () => {
    const result = compareHelmApiVersionChanges({
      base: snapshot([resource('v1beta1', 'ExampleCore', 'item', 'templates/core.yaml', 0)]),
      head: snapshot([resource('v1', 'ExampleCore', 'item', 'templates/core.yaml', 2)], {
        renderRevision: 'rev-2',
      }),
    });

    expect(result.changes).toEqual([
      {
        code: 'api-version-changed',
        group: '',
        isCore: true,
        kind: 'ExampleCore',
        name: 'item',
        fromVersion: 'v1beta1',
        toVersion: 'v1',
        fromApiVersion: 'v1beta1',
        toApiVersion: 'v1',
        baseSource: { templatePath: 'templates/core.yaml', documentIndex: 0 },
        headSource: { templatePath: 'templates/core.yaml', documentIndex: 2 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps a failed head render visible without inventing changes', () => {
    const result = compareHelmApiVersionChanges({
      base: snapshot([
        resource('apps/v1beta1', 'Deployment', 'api', 'templates/deployment.yaml', 0, 'prod'),
      ]),
      head: snapshot(
        [resource('apps/v1', 'Deployment', 'api', 'templates/deployment.yaml', 0, 'prod')],
        { renderRevision: 'rev-2', completeness: 'failed' },
      ),
    });

    expect(result).toEqual({
      changes: [],
      diagnostics: [
        {
          code: 'render-unavailable',
          side: 'head',
          completeness: 'failed',
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    });
  });

  it('keeps incomplete renders on either side visible without inventing changes', () => {
    const result = compareHelmApiVersionChanges({
      base: snapshot([], { completeness: 'incomplete' }),
      head: snapshot([], { renderRevision: 'rev-2', completeness: 'failed' }),
    });

    expect(result.changes).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'render-unavailable',
        side: 'base',
        completeness: 'incomplete',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'render-unavailable',
        side: 'head',
        completeness: 'failed',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps ambiguous duplicates visible without inventing changes', () => {
    const result = compareHelmApiVersionChanges({
      base: snapshot([
        resource('apps/v1beta1', 'Deployment', 'api', 'templates/b.yaml', 1, 'prod'),
        resource('apps/v1', 'Deployment', 'api', 'templates/a.yaml', 0, 'prod'),
      ]),
      head: snapshot([resource('apps/v1', 'Deployment', 'api', 'templates/a.yaml', 0, 'prod')], {
        renderRevision: 'rev-2',
      }),
    });

    expect(result.changes).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-duplicate',
        side: 'base',
        group: 'apps',
        isCore: false,
        kind: 'Deployment',
        name: 'api',
        namespace: 'prod',
        sources: [
          { templatePath: 'templates/a.yaml', documentIndex: 0 },
          { templatePath: 'templates/b.yaml', documentIndex: 1 },
        ],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps missing or malformed identity fields visible without inventing changes', () => {
    const result = compareHelmApiVersionChanges({
      base: snapshot([
        resource(undefined, 'Deployment', 'api', 'templates/missing.yaml', 0, 'prod'),
        resource('a/b/c', 'Deployment', 'bad-api', 'templates/malformed.yaml', 1, 'prod'),
        resource('apps/v1', undefined, '', 'templates/empty.yaml', 2, ''),
      ]),
      head: snapshot([], { renderRevision: 'rev-2' }),
    });

    expect(result.changes).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-identity',
        side: 'base',
        fields: ['kind', 'name', 'namespace'],
        source: { templatePath: 'templates/empty.yaml', documentIndex: 2 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'missing-identity',
        side: 'base',
        fields: ['apiVersion'],
        source: { templatePath: 'templates/malformed.yaml', documentIndex: 1 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'missing-identity',
        side: 'base',
        fields: ['apiVersion'],
        source: { templatePath: 'templates/missing.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects incomparable render contexts and produces deterministic ordering', () => {
    const mismatch = compareHelmApiVersionChanges({
      base: snapshot([], { renderContext: 'ctx-a' }),
      head: snapshot([], { renderContext: 'ctx-b' }),
    });
    expect(mismatch).toEqual({
      changes: [],
      diagnostics: [{ code: 'incomparable-render-context', evidenceLevel: 'static_tool' }],
      evidenceCeiling: 'static_tool',
    });

    const ordered = compareHelmApiVersionChanges({
      base: snapshot([
        resource(
          'autoscaling/v2beta2',
          'HorizontalPodAutoscaler',
          'z-app',
          'templates/z.yaml',
          0,
          'prod',
        ),
        resource(
          'autoscaling/v2beta2',
          'HorizontalPodAutoscaler',
          'a-app',
          'templates/a.yaml',
          0,
          'prod',
        ),
      ]),
      head: snapshot(
        [
          resource(
            'autoscaling/v2',
            'HorizontalPodAutoscaler',
            'z-app',
            'templates/z.yaml',
            0,
            'prod',
          ),
          resource(
            'autoscaling/v2',
            'HorizontalPodAutoscaler',
            'a-app',
            'templates/a.yaml',
            0,
            'prod',
          ),
        ],
        { renderRevision: 'rev-2' },
      ),
    });

    expect(ordered.changes.map((change) => change.name)).toEqual(['a-app', 'z-app']);
  });

  it('rejects mismatched charts, invalid source paths, and oversized snapshots', () => {
    expect(() =>
      compareHelmApiVersionChanges({
        base: snapshot([]),
        head: snapshot([], { chart: { name: 'other', version: '1.0.0' } }),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmApiVersionChanges({
        base: snapshot([resource('v1', 'ConfigMap', 'cfg', '../escape.yaml', 0)]),
        head: snapshot([]),
      }),
    ).toThrow('invalid normalized input');

    const oversized = Array.from({ length: 10001 }, (_, index) =>
      resource('v1', 'ConfigMap', `cfg-${index}`, 'templates/cm.yaml', index),
    );
    expect(() =>
      compareHelmApiVersionChanges({
        base: snapshot(oversized),
        head: snapshot([]),
      }),
    ).toThrow('invalid normalized input');
  });
});
