import { describe, expect, it } from 'vitest';
import {
  inspectHelmIngressTlsReferences,
  type HelmIngressTlsIngress,
  type HelmIngressTlsRenderIdentity,
  type HelmIngressTlsSecret,
} from '../src/helm-ingress-tls-references.js';

const render: HelmIngressTlsRenderIdentity = {
  chart: { name: 'edge-chart', version: '1.2.3' },
  renderRevision: 'rev-1',
};

const secret = (
  name: string,
  namespace: string | undefined,
  options: {
    readonly path?: string;
    readonly documentIndex?: number;
    readonly render?: HelmIngressTlsRenderIdentity;
  } = {},
): HelmIngressTlsSecret => ({
  render: options.render ?? render,
  path: options.path ?? 'templates/secrets.yaml',
  resource: {
    documentIndex: options.documentIndex ?? 0,
    apiVersion: 'v1',
    kind: 'Secret',
    name,
    ...(namespace === undefined ? {} : { namespace }),
  },
});

const ingress = (
  name: string,
  namespace: string | undefined,
  tls: readonly { readonly hosts?: readonly string[]; readonly secretName?: string }[] | undefined,
  options: {
    readonly path?: string;
    readonly documentIndex?: number;
    readonly render?: HelmIngressTlsRenderIdentity;
  } = {},
): HelmIngressTlsIngress => ({
  render: options.render ?? render,
  path: options.path ?? 'templates/ingress.yaml',
  resource: {
    documentIndex: options.documentIndex ?? 0,
    apiVersion: 'networking.k8s.io/v1',
    kind: 'Ingress',
    name,
    ...(namespace === undefined ? {} : { namespace }),
  },
  spec: tls === undefined ? {} : { tls },
});

const baseInput = (overrides: Record<string, unknown> = {}) => ({
  render,
  completeNamespaces: ['blue', 'green'],
  secrets: [secret('edge-tls', 'blue')],
  ingresses: [ingress('edge', 'blue', [{ hosts: ['app.example'], secretName: 'edge-tls' }])],
  ...overrides,
});

describe('Helm Ingress TLS Secret reference observations', () => {
  it('resolves explicit TLS secretName references with exact namespace matching', () => {
    const result = inspectHelmIngressTlsReferences(baseInput());
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.render).toEqual(render);
    expect(result.skippedEntries).toBe(0);
    expect(result.observations).toEqual([
      {
        code: 'ingress-tls-secret',
        status: 'resolved',
        secret: { name: 'edge-tls', namespace: 'blue' },
        source: {
          path: 'templates/ingress.yaml',
          resource: {
            documentIndex: 0,
            apiVersion: 'networking.k8s.io/v1',
            kind: 'Ingress',
            name: 'edge',
            namespace: 'blue',
          },
        },
        tlsIndex: 0,
        hosts: ['app.example'],
        secretSource: {
          path: 'templates/secrets.yaml',
          resource: {
            documentIndex: 0,
            apiVersion: 'v1',
            kind: 'Secret',
            name: 'edge-tls',
            namespace: 'blue',
          },
        },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('defaults omitted namespaces to default for both Ingresses and Secrets', () => {
    const result = inspectHelmIngressTlsReferences(
      baseInput({
        completeNamespaces: ['default'],
        secrets: [secret('shared-tls', undefined)],
        ingresses: [ingress('root-edge', undefined, [{ secretName: 'shared-tls' }])],
      }),
    );
    expect(result.observations[0]?.status).toBe('resolved');
    expect(result.observations[0]?.secret).toEqual({ name: 'shared-tls', namespace: 'default' });
  });

  it('matches the same Secret name independently in two namespaces', () => {
    const result = inspectHelmIngressTlsReferences(
      baseInput({
        completeNamespaces: ['blue', 'green'],
        secrets: [
          secret('shared-tls', 'blue', { documentIndex: 0 }),
          secret('shared-tls', 'green', { documentIndex: 1 }),
        ],
        ingresses: [
          ingress('edge-green', 'green', [{ hosts: ['green.example'], secretName: 'shared-tls' }], {
            documentIndex: 1,
          }),
          ingress('edge-blue', 'blue', [{ hosts: ['blue.example'], secretName: 'shared-tls' }], {
            documentIndex: 0,
          }),
          ingress('edge-red', 'red', [{ hosts: ['red.example'], secretName: 'shared-tls' }], {
            documentIndex: 2,
          }),
        ],
      }),
    );
    expect(result.observations.map((item) => [item.source.resource.name, item.status])).toEqual([
      ['edge-blue', 'resolved'],
      ['edge-green', 'resolved'],
      ['edge-red', 'unknown-external-dependency'],
    ]);
    expect(result.observations[0]?.secretSource?.resource.namespace).toBe('blue');
    expect(result.observations[1]?.secretSource?.resource.namespace).toBe('green');
    expect(result.observations[2]?.secretSource).toBeUndefined();
  });

  it('allows multiple Ingresses to share the same TLS Secret reference', () => {
    const result = inspectHelmIngressTlsReferences(
      baseInput({
        completeNamespaces: ['blue'],
        secrets: [secret('wildcard-tls', 'blue')],
        ingresses: [
          ingress('api-edge', 'blue', [{ hosts: ['api.example'], secretName: 'wildcard-tls' }], {
            documentIndex: 0,
          }),
          ingress('web-edge', 'blue', [{ hosts: ['web.example'], secretName: 'wildcard-tls' }], {
            documentIndex: 1,
          }),
        ],
      }),
    );
    expect(result.observations).toHaveLength(2);
    expect(result.observations.every((item) => item.status === 'resolved')).toBe(true);
    expect(result.observations[0]?.secretSource).toEqual(result.observations[1]?.secretSource);
  });

  it('distinguishes missing, ambiguous and potentially external references', () => {
    const result = inspectHelmIngressTlsReferences(
      baseInput({
        completeNamespaces: ['blue'],
        secrets: [
          secret('dup-tls', 'blue', { path: 'templates/b.yaml', documentIndex: 0 }),
          secret('dup-tls', 'blue', { path: 'templates/a.yaml', documentIndex: 1 }),
        ],
        ingresses: [
          ingress('edge-blue', 'blue', [{ secretName: 'dup-tls' }, { secretName: 'absent-tls' }], {
            documentIndex: 0,
          }),
          ingress('edge-ext', 'external', [{ secretName: 'external-tls' }], { documentIndex: 1 }),
        ],
      }),
    );
    expect(result.observations.map((item) => [item.secret.name, item.status])).toEqual([
      ['dup-tls', 'ambiguous-secret'],
      ['absent-tls', 'missing-secret'],
      ['external-tls', 'unknown-external-dependency'],
    ]);
    expect(result.observations[0]?.secretSource).toBeUndefined();
    expect(result.observations[0]?.secretSources?.map((src) => src.path)).toEqual([
      'templates/a.yaml',
      'templates/b.yaml',
    ]);
  });

  it('withholds missing claims for incomplete renders', () => {
    const result = inspectHelmIngressTlsReferences(
      baseInput({
        completeNamespaces: [],
        secrets: [],
        ingresses: [ingress('edge', 'blue', [{ secretName: 'edge-tls' }])],
      }),
    );
    expect(result.observations[0]?.status).toBe('unknown-external-dependency');
  });

  it('skips TLS entries with no explicit secretName and tracks skipped count', () => {
    const result = inspectHelmIngressTlsReferences(
      baseInput({
        ingresses: [
          ingress('edge', 'blue', [
            { hosts: ['default-cert.example'] },
            {},
            { hosts: ['explicit.example'], secretName: 'edge-tls' },
          ]),
          ingress('no-tls', 'blue', undefined, { documentIndex: 1 }),
        ],
      }),
    );
    expect(result.skippedEntries).toBe(2);
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]?.tlsIndex).toBe(2);
    expect(result.observations[0]?.secret.name).toBe('edge-tls');
  });

  it('produces deterministic ordering independent of input order', () => {
    const first = inspectHelmIngressTlsReferences(
      baseInput({
        secrets: [
          secret('z-tls', 'blue', { documentIndex: 1 }),
          secret('a-tls', 'blue', { documentIndex: 0 }),
        ],
        ingresses: [
          ingress('edge-z', 'blue', [{ hosts: ['z.example', 'a.example'], secretName: 'z-tls' }], {
            path: 'templates/z.yaml',
            documentIndex: 2,
          }),
          ingress('edge-a', 'blue', [{ secretName: 'a-tls' }], {
            path: 'templates/a.yaml',
            documentIndex: 0,
          }),
        ],
      }),
    );
    const second = inspectHelmIngressTlsReferences(
      baseInput({
        secrets: [
          secret('a-tls', 'blue', { documentIndex: 0 }),
          secret('z-tls', 'blue', { documentIndex: 1 }),
        ],
        ingresses: [
          ingress('edge-a', 'blue', [{ secretName: 'a-tls' }], {
            path: 'templates/a.yaml',
            documentIndex: 0,
          }),
          ingress('edge-z', 'blue', [{ hosts: ['a.example', 'z.example'], secretName: 'z-tls' }], {
            path: 'templates/z.yaml',
            documentIndex: 2,
          }),
        ],
      }),
    );
    expect(first).toEqual(second);
    expect(first.observations.map((item) => item.source.path)).toEqual([
      'templates/a.yaml',
      'templates/z.yaml',
    ]);
    expect(first.observations[1]?.hosts).toEqual(['a.example', 'z.example']);
  });

  it('rejects render identity mismatches', () => {
    const otherRevision: HelmIngressTlsRenderIdentity = {
      chart: render.chart,
      renderRevision: 'rev-2',
    };
    const otherChart: HelmIngressTlsRenderIdentity = {
      chart: { name: 'other-chart', version: '1.2.3' },
      renderRevision: render.renderRevision,
    };
    expect(() =>
      inspectHelmIngressTlsReferences(
        baseInput({ secrets: [secret('edge-tls', 'blue', { render: otherRevision })] }),
      ),
    ).toThrow('render identity mismatch');
    expect(() =>
      inspectHelmIngressTlsReferences(
        baseInput({
          ingresses: [
            ingress('edge', 'blue', [{ secretName: 'edge-tls' }], { render: otherChart }),
          ],
        }),
      ),
    ).toThrow('render identity mismatch');
  });

  it('rejects certificate data and unexpected metadata fields on Secrets', () => {
    expect(() =>
      inspectHelmIngressTlsReferences(
        baseInput({
          secrets: [
            {
              ...secret('edge-tls', 'blue'),
              data: { 'tls.crt': 'redacted', 'tls.key': 'redacted' },
            },
          ],
        }),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      inspectHelmIngressTlsReferences(
        baseInput({
          secrets: [
            {
              ...secret('edge-tls', 'blue'),
              stringData: { 'tls.key': 'redacted' },
            },
          ],
        }),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      inspectHelmIngressTlsReferences(
        baseInput({
          secrets: [
            {
              ...secret('edge-tls', 'blue'),
              type: 'kubernetes.io/tls',
            },
          ],
        }),
      ),
    ).toThrow('invalid normalized input');
  });

  it('rejects invalid identifiers, duplicate coordinates, wrong kinds and oversized inputs', () => {
    expect(() =>
      inspectHelmIngressTlsReferences(
        baseInput({
          completeNamespaces: ['blue', 'blue'],
        }),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      inspectHelmIngressTlsReferences(
        baseInput({
          ingresses: [ingress('edge', 'blue', [{ secretName: 'bad name' }])],
        }),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      inspectHelmIngressTlsReferences(
        baseInput({
          ingresses: [ingress('edge', 'blue', [{ secretName: '' }])],
        }),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      inspectHelmIngressTlsReferences(
        baseInput({
          secrets: [
            secret('a', 'blue', { documentIndex: 0 }),
            secret('b', 'blue', { documentIndex: 0 }),
          ],
        }),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      inspectHelmIngressTlsReferences(
        baseInput({
          secrets: [
            {
              ...secret('edge-tls', 'blue'),
              resource: {
                documentIndex: 0,
                apiVersion: 'v1',
                kind: 'ConfigMap',
                name: 'edge-tls',
                namespace: 'blue',
              },
            },
          ],
        }),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      inspectHelmIngressTlsReferences(
        baseInput({
          completeNamespaces: Array.from({ length: 10001 }, (_, idx) => `ns-${idx}`),
        }),
      ),
    ).toThrow('invalid normalized input');
  });
});
