import { describe, expect, it } from 'vitest';
import { inspectHelmIngressBackends } from '../src/helm-ingress-backends.js';

const service = (
  name: string,
  namespace: string,
  ports: readonly { port: number; name?: string; targetPort?: number | string }[],
  documentIndex = 0,
) => ({
  path: 'templates/services.yaml',
  resource: { documentIndex, apiVersion: 'v1', kind: 'Service', name, namespace },
  ports,
});
const ingress = (namespace: string, spec: Record<string, unknown>, documentIndex = 0) => ({
  path: 'templates/ingress.yaml',
  resource: {
    documentIndex,
    apiVersion: 'networking.k8s.io/v1',
    kind: 'Ingress',
    name: 'edge',
    namespace,
  },
  spec,
});
const route = (name: string, port: unknown) => ({ service: { name, port } });
const input = (overrides: Record<string, unknown> = {}) => ({
  completeNamespaces: ['blue', 'green'],
  services: [service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 9000 }])],
  ingresses: [ingress('blue', { defaultBackend: route('api', { name: 'web' }) })],
  ...overrides,
});

describe('Helm Ingress backend observations', () => {
  it('resolves named and numeric ports against Service port, not targetPort', () => {
    const result = inspectHelmIngressBackends(
      input({
        ingresses: [
          ingress('blue', {
            defaultBackend: route('api', { name: 'web' }),
            rules: [
              {
                host: 'shop.example',
                http: {
                  paths: [
                    { path: '/', pathType: 'Prefix', backend: route('api', { number: 8080 }) },
                    { path: '/bad', pathType: 'Prefix', backend: route('api', { number: 9000 }) },
                  ],
                },
              },
            ],
          }),
        ],
      }),
    );
    expect(result.observations.map((item) => item.status)).toEqual([
      'resolved',
      'resolved',
      'missing-port',
    ]);
    expect(result.observations.map((item) => item.route.type)).toEqual(['default', 'path', 'path']);
    expect(result.observations.every((item) => item.evidenceLevel === 'static_tool')).toBe(true);
  });

  it('uses exact namespaces and caller supplied inventory scope', () => {
    const result = inspectHelmIngressBackends(
      input({
        services: [service('api', 'green', [{ port: 8080 }])],
        ingresses: [
          ingress('blue', { defaultBackend: route('api', { number: 8080 }) }),
          ingress('red', { defaultBackend: route('api', { number: 8080 }) }, 1),
        ],
      }),
    );
    expect(result.observations.map((item) => item.status)).toEqual([
      'missing-service',
      'unknown-external-dependency',
    ]);
  });

  it('does not treat resource backends as Services', () => {
    const result = inspectHelmIngressBackends(
      input({
        ingresses: [
          ingress('blue', {
            defaultBackend: {
              resource: { apiGroup: 'example.test', kind: 'Storage', name: 'bucket' },
            },
          }),
        ],
      }),
    );
    expect(result.observations).toEqual([]);
    expect(result.diagnostics.map((item) => item.code)).toEqual(['unsupported-resource-backend']);
  });

  it('reports duplicate Services as ambiguous', () => {
    const result = inspectHelmIngressBackends(
      input({
        services: [
          service('api', 'blue', [{ port: 8080 }]),
          service('api', 'blue', [{ port: 8080 }], 1),
        ],
      }),
    );
    expect(result.observations[0]?.status).toBe('ambiguous-service');
  });

  it('withholds missing claims for partial output', () => {
    const result = inspectHelmIngressBackends(input({ completeNamespaces: [], services: [] }));
    expect(result.observations[0]?.status).toBe('unknown-external-dependency');
  });

  it('rejects malformed ports and invalid normalized input', () => {
    for (const port of [
      {},
      { name: 'web', number: 8080 },
      { number: 0 },
      { number: 65536 },
      { name: 'bad name' },
    ]) {
      expect(() =>
        inspectHelmIngressBackends(
          input({
            ingresses: [ingress('blue', { defaultBackend: route('api', port) })],
          }),
        ),
      ).toThrow();
    }
    expect(() =>
      inspectHelmIngressBackends(input({ services: [service('api', 'blue', [{ port: 8080.5 }])] })),
    ).toThrow();
  });
});
