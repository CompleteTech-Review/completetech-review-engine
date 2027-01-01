import { describe, expect, it } from 'vitest';
import {
  HELM_CONFIGMAP_IMMUTABLE_DELTA_LIMITS,
  compareHelmConfigMapImmutableDelta,
  type HelmConfigMapRenderObservation,
} from '../src/helm-configmap-immutable-delta.js';

const chart = { name: 'shop', version: '1.0.0' };
const renderContext = { before: 'prod-us-east-1', after: 'prod-us-east-1' };

const configMap = (
  name: string,
  options: {
    namespace?: string;
    immutable?: unknown;
    data?: Record<string, unknown>;
    binaryData?: Record<string, unknown>;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
  } = {},
) => ({
  apiVersion: 'v1',
  kind: 'ConfigMap',
  metadata: {
    name,
    ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
    ...(options.labels === undefined ? {} : { labels: options.labels }),
    ...(options.annotations === undefined ? {} : { annotations: options.annotations }),
  },
  ...(options.immutable === undefined ? {} : { immutable: options.immutable }),
  ...(options.data === undefined ? {} : { data: options.data }),
  ...(options.binaryData === undefined ? {} : { binaryData: options.binaryData }),
});

const obs = (
  overrides: Partial<HelmConfigMapRenderObservation> & {
    templates?: HelmConfigMapRenderObservation['templates'];
  } = {},
): HelmConfigMapRenderObservation => ({
  chart,
  renderRevision: 'rev-1',
  completeness: 'complete',
  templates: [],
  ...overrides,
});

describe('Helm ConfigMap immutable delta', () => {
  it('reports added, removed, and changed data and binaryData keys without leaking values', () => {
    const secretLike = 'super-sensitive-config-value-xyz';
    const result = compareHelmConfigMapImmutableDelta({
      renderContext,
      before: obs({
        renderRevision: 'rev-1',
        templates: [
          {
            path: 'templates/config.yaml',
            documents: [
              configMap('app-config', {
                namespace: 'prod',
                immutable: true,
                data: { keep: 'same', change: 'old-value', drop: secretLike },
                binaryData: { 'cert.der': 'YWJj', 'old.bin': 'b2xk' },
              }),
            ],
          },
        ],
      }),
      after: obs({
        chart: { name: 'shop', version: '1.1.0' },
        renderRevision: 'rev-2',
        templates: [
          {
            path: 'templates/renamed-config.yaml',
            documents: [
              { apiVersion: 'v1', kind: 'Service', metadata: { name: 'web', namespace: 'prod' } },
              configMap('app-config', {
                namespace: 'prod',
                immutable: true,
                data: { keep: 'same', change: 'new-value', add: 'added-secret-value' },
                binaryData: { 'cert.der': 'ZGVm', 'new.bin': 'bmV3' },
              }),
            ],
          },
        ],
      }),
    });

    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([]);
    expect(result.findings).toEqual([
      {
        code: 'immutable-payload-change',
        resource: { apiVersion: 'v1', kind: 'ConfigMap', name: 'app-config', namespace: 'prod' },
        beforeSource: { templatePath: 'templates/config.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/renamed-config.yaml', documentIndex: 1 },
        data: { addedKeys: ['add'], removedKeys: ['drop'], changedKeys: ['change'] },
        binaryData: { addedKeys: ['new.bin'], removedKeys: ['old.bin'], changedKeys: ['cert.der'] },
        evidenceLevel: 'static_tool',
      },
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(secretLike);
    expect(serialized).not.toContain('old-value');
    expect(serialized).not.toContain('new-value');
    expect(serialized).not.toContain('added-secret-value');
    expect(serialized).not.toContain('YWJj');
    expect(serialized).not.toContain('ZGVm');
  });

  it('reports attempted removal of immutable flag separately from payload changes', () => {
    const result = compareHelmConfigMapImmutableDelta({
      renderContext,
      before: obs({
        templates: [
          {
            path: 'templates/config.yaml',
            documents: [
              configMap('set-false', { namespace: 'prod', immutable: true, data: { a: '1' } }),
              configMap('omitted-flag', { namespace: 'prod', immutable: true, data: { a: '1' } }),
              configMap('flag-only', { namespace: 'prod', immutable: true, data: { a: '1' } }),
            ],
          },
        ],
      }),
      after: obs({
        templates: [
          {
            path: 'templates/config.yaml',
            documents: [
              configMap('set-false', { namespace: 'prod', immutable: false, data: { a: '2' } }),
              configMap('omitted-flag', { namespace: 'prod', data: { a: '1', b: '2' } }),
              configMap('flag-only', { namespace: 'prod', immutable: false, data: { a: '1' } }),
            ],
          },
        ],
      }),
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([
      {
        code: 'immutable-flag-removed',
        resource: { apiVersion: 'v1', kind: 'ConfigMap', name: 'flag-only', namespace: 'prod' },
        beforeSource: { templatePath: 'templates/config.yaml', documentIndex: 2 },
        afterSource: { templatePath: 'templates/config.yaml', documentIndex: 2 },
        beforeImmutable: true,
        afterImmutable: false,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'immutable-flag-removed',
        resource: { apiVersion: 'v1', kind: 'ConfigMap', name: 'omitted-flag', namespace: 'prod' },
        beforeSource: { templatePath: 'templates/config.yaml', documentIndex: 1 },
        afterSource: { templatePath: 'templates/config.yaml', documentIndex: 1 },
        beforeImmutable: true,
        afterImmutable: null,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'immutable-payload-change',
        resource: { apiVersion: 'v1', kind: 'ConfigMap', name: 'omitted-flag', namespace: 'prod' },
        beforeSource: { templatePath: 'templates/config.yaml', documentIndex: 1 },
        afterSource: { templatePath: 'templates/config.yaml', documentIndex: 1 },
        data: { addedKeys: ['b'], removedKeys: [], changedKeys: [] },
        binaryData: { addedKeys: [], removedKeys: [], changedKeys: [] },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'immutable-flag-removed',
        resource: { apiVersion: 'v1', kind: 'ConfigMap', name: 'set-false', namespace: 'prod' },
        beforeSource: { templatePath: 'templates/config.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/config.yaml', documentIndex: 0 },
        beforeImmutable: true,
        afterImmutable: false,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'immutable-payload-change',
        resource: { apiVersion: 'v1', kind: 'ConfigMap', name: 'set-false', namespace: 'prod' },
        beforeSource: { templatePath: 'templates/config.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/config.yaml', documentIndex: 0 },
        data: { addedKeys: [], removedKeys: [], changedKeys: ['a'] },
        binaryData: { addedKeys: [], removedKeys: [], changedKeys: [] },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores metadata-only edits and key order changes', () => {
    const result = compareHelmConfigMapImmutableDelta({
      renderContext,
      before: obs({
        templates: [
          {
            path: 'templates/config.yaml',
            documents: [
              configMap('app-config', {
                namespace: 'prod',
                immutable: true,
                labels: { version: '1' },
                annotations: { note: 'old' },
                data: { z: 'last', a: 'first' },
                binaryData: { b: 'Mg==', a: 'MQ==' },
              }),
            ],
          },
        ],
      }),
      after: obs({
        templates: [
          {
            path: 'templates/config.yaml',
            documents: [
              configMap('app-config', {
                namespace: 'prod',
                immutable: true,
                labels: { version: '2', extra: 'label' },
                annotations: { note: 'new' },
                data: { a: 'first', z: 'last' },
                binaryData: { a: 'MQ==', b: 'Mg==' },
              }),
            ],
          },
        ],
      }),
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.evidenceCeiling).toBe('static_tool');
  });

  it('matches same name independently across namespaces and omitted namespace', () => {
    const result = compareHelmConfigMapImmutableDelta({
      renderContext,
      before: obs({
        templates: [
          {
            path: 'templates/config.yaml',
            documents: [
              configMap('shared', { namespace: 'alpha', immutable: true, data: { k: 'v1' } }),
              configMap('shared', { namespace: 'beta', immutable: true, data: { k: 'v1' } }),
              configMap('shared', { immutable: true, data: { k: 'v1' } }),
            ],
          },
        ],
      }),
      after: obs({
        templates: [
          {
            path: 'templates/config.yaml',
            documents: [
              configMap('shared', { namespace: 'alpha', immutable: true, data: { k: 'v1' } }),
              configMap('shared', { namespace: 'beta', immutable: true, data: { k: 'v2' } }),
              configMap('shared', { namespace: 'default', immutable: true, data: { k: 'v9' } }),
            ],
          },
        ],
      }),
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([
      {
        code: 'immutable-payload-change',
        resource: { apiVersion: 'v1', kind: 'ConfigMap', name: 'shared', namespace: 'beta' },
        beforeSource: { templatePath: 'templates/config.yaml', documentIndex: 1 },
        afterSource: { templatePath: 'templates/config.yaml', documentIndex: 1 },
        data: { addedKeys: [], removedKeys: [], changedKeys: ['k'] },
        binaryData: { addedKeys: [], removedKeys: [], changedKeys: [] },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('allows newly immutable objects and hash-suffixed resource replacement', () => {
    const result = compareHelmConfigMapImmutableDelta({
      renderContext,
      before: obs({
        templates: [
          {
            path: 'templates/config.yaml',
            documents: [
              configMap('mutable-to-immutable', {
                namespace: 'prod',
                immutable: false,
                data: { mode: 'old' },
              }),
              configMap('unset-to-immutable', {
                namespace: 'prod',
                data: { mode: 'old' },
              }),
              configMap('hashed-aaa', {
                namespace: 'prod',
                immutable: true,
                data: { mode: 'old' },
              }),
            ],
          },
        ],
      }),
      after: obs({
        templates: [
          {
            path: 'templates/config.yaml',
            documents: [
              configMap('mutable-to-immutable', {
                namespace: 'prod',
                immutable: true,
                data: { mode: 'new' },
              }),
              configMap('unset-to-immutable', {
                namespace: 'prod',
                immutable: true,
                data: { mode: 'new' },
              }),
              configMap('hashed-bbb', {
                namespace: 'prod',
                immutable: true,
                data: { mode: 'new' },
              }),
            ],
          },
        ],
      }),
    });

    expect(result.status).toBe('complete');
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('isolates duplicate identities with null evidence and continues checking others', () => {
    const result = compareHelmConfigMapImmutableDelta({
      renderContext,
      before: obs({
        templates: [
          {
            path: 'templates/z.yaml',
            documents: [configMap('dup', { namespace: 'prod', immutable: true, data: { k: '1' } })],
          },
          {
            path: 'templates/a.yaml',
            documents: [
              configMap('dup', { namespace: 'prod', immutable: true, data: { k: '1' } }),
              configMap('unique', { namespace: 'prod', immutable: true, data: { k: '1' } }),
            ],
          },
        ],
      }),
      after: obs({
        templates: [
          {
            path: 'templates/a.yaml',
            documents: [
              configMap('dup', { namespace: 'prod', immutable: true, data: { k: '2' } }),
              configMap('unique', { namespace: 'prod', immutable: true, data: { k: '2' } }),
            ],
          },
        ],
      }),
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'duplicate-identity',
        side: 'before',
        resource: { apiVersion: 'v1', kind: 'ConfigMap', name: 'dup', namespace: 'prod' },
        sources: [
          { templatePath: 'templates/a.yaml', documentIndex: 0 },
          { templatePath: 'templates/z.yaml', documentIndex: 0 },
        ],
        evidenceLevel: null,
      },
    ]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.resource.name).toBe('unique');
    expect(result.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('does not assign static_tool for failed/incomplete renders or mismatched context', () => {
    const failed = compareHelmConfigMapImmutableDelta({
      renderContext,
      before: obs({
        templates: [
          {
            path: 'templates/config.yaml',
            documents: [configMap('app', { immutable: true, data: { k: '1' } })],
          },
        ],
      }),
      after: obs({ completeness: 'failed', templates: [] }),
    });
    expect(failed.status).toBe('inconclusive');
    expect(failed.findings).toEqual([]);
    expect(failed.evidenceCeiling).toBeNull();
    expect(failed.diagnostics).toEqual([
      { code: 'render-failed', side: 'after', evidenceLevel: null },
    ]);

    const incomplete = compareHelmConfigMapImmutableDelta({
      renderContext,
      before: obs({ completeness: 'incomplete', templates: [] }),
      after: obs({ completeness: 'complete', templates: [] }),
    });
    expect(incomplete.status).toBe('inconclusive');
    expect(incomplete.evidenceCeiling).toBeNull();
    expect(incomplete.diagnostics).toEqual([
      { code: 'render-incomplete', side: 'before', evidenceLevel: null },
    ]);

    const contextMismatch = compareHelmConfigMapImmutableDelta({
      renderContext: { before: 'staging', after: 'prod' },
      before: obs(),
      after: obs(),
    });
    expect(contextMismatch.status).toBe('inconclusive');
    expect(contextMismatch.evidenceCeiling).toBeNull();
    expect(contextMismatch.diagnostics).toEqual([
      { code: 'incomparable-render-context', side: 'both', evidenceLevel: null },
    ]);
  });

  it('diagnoses malformed ConfigMaps with null evidence without failing unrelated checks', () => {
    const result = compareHelmConfigMapImmutableDelta({
      renderContext,
      before: obs({
        templates: [
          {
            path: 'templates/config.yaml',
            documents: [
              configMap('bad-flag', { immutable: 'true', data: { k: '1' } }),
              configMap('bad-data', { immutable: true, data: { k: 123 } }),
              configMap('valid', { immutable: true, data: { k: '1' } }),
            ],
          },
        ],
      }),
      after: obs({
        templates: [
          {
            path: 'templates/config.yaml',
            documents: [
              configMap('bad-flag', { immutable: true, data: { k: '2' } }),
              configMap('bad-data', { immutable: true, data: { k: '2' } }),
              configMap('valid', { immutable: true, data: { k: '2' } }),
            ],
          },
        ],
      }),
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'malformed-configmap',
        side: 'before',
        resource: { apiVersion: 'v1', kind: 'ConfigMap', name: 'bad-data' },
        source: { templatePath: 'templates/config.yaml', documentIndex: 1 },
        evidenceLevel: null,
      },
      {
        code: 'malformed-configmap',
        side: 'before',
        resource: { apiVersion: 'v1', kind: 'ConfigMap', name: 'bad-flag' },
        source: { templatePath: 'templates/config.yaml', documentIndex: 0 },
        evidenceLevel: null,
      },
    ]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.resource.name).toBe('valid');
  });

  it('rejects invalid envelopes, mismatched chart names, and oversized inputs', () => {
    expect(() =>
      compareHelmConfigMapImmutableDelta({
        renderContext,
        before: obs({ chart: { name: 'chart-a', version: '1.0.0' } }),
        after: obs({ chart: { name: 'chart-b', version: '1.0.0' } }),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmConfigMapImmutableDelta({
        renderContext,
        before: obs({
          templates: Array(HELM_CONFIGMAP_IMMUTABLE_DELTA_LIMITS.maxTemplates + 1).fill({
            path: 'templates/a.yaml',
            documents: [],
          }),
        }),
        after: obs(),
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmConfigMapImmutableDelta({
        renderContext,
        before: obs({
          templates: [
            { path: 'templates/a.yaml', documents: [] },
            { path: 'templates/a.yaml', documents: [] },
          ],
        }),
        after: obs(),
      }),
    ).toThrow('invalid normalized input');

    const tooManyKeys: Record<string, string> = {};
    for (let i = 0; i <= HELM_CONFIGMAP_IMMUTABLE_DELTA_LIMITS.maxKeysPerConfigMap; i += 1) {
      tooManyKeys[`k${i}`] = 'v';
    }
    expect(() =>
      compareHelmConfigMapImmutableDelta({
        renderContext,
        before: obs({
          templates: [
            {
              path: 'templates/config.yaml',
              documents: [configMap('huge', { immutable: true, data: tooManyKeys })],
            },
          ],
        }),
        after: obs(),
      }),
    ).toThrow('resource limit');
  });
});
