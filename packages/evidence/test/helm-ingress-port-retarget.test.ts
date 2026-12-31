import { describe, expect, it } from 'vitest';
import { inspectHelmIngressPortRetargets } from '../src/helm-ingress-port-retarget.js';

type ServicePort = {
  readonly port: number;
  readonly name?: string;
  readonly targetPort?: number | string;
};

const service = (
  name: string,
  namespace: string | undefined,
  ports: readonly ServicePort[],
  documentIndex = 0,
  path = 'templates/services.yaml',
) => ({
  path,
  resource: {
    documentIndex,
    apiVersion: 'v1',
    kind: 'Service',
    name,
    ...(namespace === undefined ? {} : { namespace }),
  },
  ports,
});

const ingress = (
  namespace: string | undefined,
  spec: Record<string, unknown>,
  name = 'edge',
  documentIndex = 0,
  path = 'templates/ingress.yaml',
) => ({
  path,
  resource: {
    documentIndex,
    apiVersion: 'networking.k8s.io/v1',
    kind: 'Ingress',
    name,
    ...(namespace === undefined ? {} : { namespace }),
  },
  spec,
});

const backend = (name: string, port: { name: string } | { number: number }) => ({
  service: { name, port },
});

const pathRule = (
  host: string | undefined,
  path: string,
  pathType: 'Exact' | 'Prefix' | 'ImplementationSpecific',
  svcName: string,
  port: { name: string } | { number: number },
) => ({
  ...(host === undefined ? {} : { host }),
  http: { paths: [{ path, pathType, backend: backend(svcName, port) }] },
});

const render = (
  overrides: {
    completeNamespaces?: readonly string[];
    services?: readonly ReturnType<typeof service>[];
    ingresses?: readonly ReturnType<typeof ingress>[];
  } = {},
) => ({
  completeNamespaces: overrides.completeNamespaces ?? ['blue'],
  services: overrides.services ?? [
    service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 9000 }]),
  ],
  ingresses: overrides.ingresses ?? [
    ingress('blue', { rules: [pathRule('shop.example', '/', 'Prefix', 'api', { name: 'web' })] }),
  ],
});

describe('Helm Ingress port retarget detection', () => {
  it('detects a named target change and reports both resolved endpoints', () => {
    const result = inspectHelmIngressPortRetargets({
      before: render({
        services: [service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 9000 }])],
      }),
      after: render({
        services: [service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 'http-alt' }])],
      }),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      code: 'ingress-port-retarget',
      namespace: 'blue',
      ingressName: 'edge',
      route: { type: 'path', host: 'shop.example', path: '/', pathType: 'Prefix' },
      service: { name: 'api', namespace: 'blue' },
      before: {
        port: 8080,
        targetPort: 9000,
        portName: 'web',
        reference: { name: 'web' },
      },
      after: {
        port: 8080,
        targetPort: 'http-alt',
        portName: 'web',
        reference: { name: 'web' },
      },
      evidenceLevel: 'static_tool',
    });
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.before.observations[0]?.status).toBe('resolved');
    expect(result.after.observations[0]?.status).toBe('resolved');
  });

  it('detects numeric reference retargeting and omitted-targetPort changes', () => {
    const result = inspectHelmIngressPortRetargets({
      before: render({
        services: [service('api', 'blue', [{ port: 8080 }])],
        ingresses: [
          ingress('blue', {
            defaultBackend: backend('api', { number: 8080 }),
          }),
        ],
      }),
      after: render({
        services: [service('api', 'blue', [{ port: 8080, targetPort: 9443 }])],
        ingresses: [
          ingress('blue', {
            defaultBackend: backend('api', { number: 8080 }),
          }),
        ],
      }),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.before.targetPort).toBe(8080);
    expect(result.findings[0]?.after.targetPort).toBe(9443);
    expect(result.findings[0]?.route).toEqual({ type: 'default' });
  });

  it('detects when a named port reference moves to a different Service port number', () => {
    const result = inspectHelmIngressPortRetargets({
      before: render({
        services: [service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 9000 }])],
      }),
      after: render({
        services: [service('api', 'blue', [{ name: 'web', port: 8443, targetPort: 9000 }])],
      }),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.before.port).toBe(8080);
    expect(result.findings[0]?.after.port).toBe(8443);
  });

  it('ignores port reordering when the resolved target is unchanged', () => {
    const result = inspectHelmIngressPortRetargets({
      before: render({
        services: [
          service('api', 'blue', [
            { name: 'web', port: 8080, targetPort: 9000 },
            { name: 'metrics', port: 9090, targetPort: 9090 },
          ]),
        ],
      }),
      after: render({
        services: [
          service('api', 'blue', [
            { name: 'metrics', port: 9090, targetPort: 9090 },
            { name: 'web', port: 8080, targetPort: 9000 },
          ]),
        ],
      }),
    });

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('treats omitted targetPort and explicit default targetPort as equivalent', () => {
    const result = inspectHelmIngressPortRetargets({
      before: render({
        services: [service('api', 'blue', [{ name: 'web', port: 8080 }])],
      }),
      after: render({
        services: [service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 8080 }])],
      }),
    });

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('matches routes independently across multiple namespaces including default', () => {
    const result = inspectHelmIngressPortRetargets({
      before: render({
        completeNamespaces: ['default', 'blue', 'green'],
        services: [
          service('api', undefined, [{ name: 'web', port: 8080, targetPort: 8000 }]),
          service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 9000 }], 1),
          service('api', 'green', [{ name: 'web', port: 8080, targetPort: 7000 }], 2),
        ],
        ingresses: [
          ingress(
            undefined,
            { rules: [pathRule('app.example', '/', 'Prefix', 'api', { name: 'web' })] },
            'edge',
            0,
          ),
          ingress(
            'blue',
            { rules: [pathRule('app.example', '/', 'Prefix', 'api', { name: 'web' })] },
            'edge',
            1,
          ),
          ingress(
            'green',
            { rules: [pathRule('app.example', '/', 'Prefix', 'api', { name: 'web' })] },
            'edge',
            2,
          ),
        ],
      }),
      after: render({
        completeNamespaces: ['default', 'blue', 'green'],
        services: [
          service('api', undefined, [{ name: 'web', port: 8080, targetPort: 8000 }]),
          service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 9001 }], 1),
          service('api', 'green', [{ name: 'web', port: 8080, targetPort: 7000 }], 2),
        ],
        ingresses: [
          ingress(
            undefined,
            { rules: [pathRule('app.example', '/', 'Prefix', 'api', { name: 'web' })] },
            'edge',
            0,
          ),
          ingress(
            'blue',
            { rules: [pathRule('app.example', '/', 'Prefix', 'api', { name: 'web' })] },
            'edge',
            1,
          ),
          ingress(
            'green',
            { rules: [pathRule('app.example', '/', 'Prefix', 'api', { name: 'web' })] },
            'edge',
            2,
          ),
        ],
      }),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.namespace).toBe('blue');
    expect(result.findings[0]?.before.targetPort).toBe(9000);
    expect(result.findings[0]?.after.targetPort).toBe(9001);
  });

  it('does not cross-match routes with different host, path, pathType, or Ingress name', () => {
    const result = inspectHelmIngressPortRetargets({
      before: render({
        ingresses: [
          ingress(
            'blue',
            { rules: [pathRule('a.example', '/v1', 'Exact', 'api', { name: 'web' })] },
            'edge-a',
          ),
        ],
        services: [service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 9000 }])],
      }),
      after: render({
        ingresses: [
          ingress(
            'blue',
            { rules: [pathRule('b.example', '/v1', 'Exact', 'api', { name: 'web' })] },
            'edge-a',
            0,
          ),
          ingress(
            'blue',
            { rules: [pathRule('a.example', '/v2', 'Exact', 'api', { name: 'web' })] },
            'edge-a',
            1,
          ),
          ingress(
            'blue',
            { rules: [pathRule('a.example', '/v1', 'Prefix', 'api', { name: 'web' })] },
            'edge-a',
            2,
          ),
          ingress(
            'blue',
            { rules: [pathRule('a.example', '/v1', 'Exact', 'api', { name: 'web' })] },
            'edge-b',
            3,
          ),
        ],
        services: [service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 9001 }])],
      }),
    });

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('withholds retarget findings for incomplete renders', () => {
    const result = inspectHelmIngressPortRetargets({
      before: render({
        completeNamespaces: [],
        services: [service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 9000 }])],
      }),
      after: render({
        completeNamespaces: ['blue'],
        services: [service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 9001 }])],
      }),
    });

    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((item) => item.code)).toEqual(['incomplete-namespace']);
  });

  it('keeps missing Service observations separate from retarget findings', () => {
    const result = inspectHelmIngressPortRetargets({
      before: render({
        services: [service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 9000 }])],
      }),
      after: render({
        services: [],
      }),
    });

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.before.observations[0]?.status).toBe('resolved');
    expect(result.after.observations[0]?.status).toBe('missing-service');
  });

  it('withholds findings on conflicting routes, duplicate Services, and duplicate ports', () => {
    const dupRoute = inspectHelmIngressPortRetargets({
      before: render({
        ingresses: [
          ingress(
            'blue',
            { rules: [pathRule('shop.example', '/', 'Prefix', 'api', { name: 'web' })] },
            'edge',
            0,
          ),
          ingress(
            'blue',
            { rules: [pathRule('shop.example', '/', 'Prefix', 'api', { name: 'web' })] },
            'edge',
            1,
          ),
        ],
        services: [service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 9000 }])],
      }),
      after: render({
        services: [service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 9001 }])],
      }),
    });
    expect(dupRoute.findings).toEqual([]);
    expect(dupRoute.diagnostics.map((item) => item.code)).toEqual(['ambiguous-route']);

    const dupService = inspectHelmIngressPortRetargets({
      before: render({
        services: [
          service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 9000 }], 0),
          service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 9000 }], 1),
        ],
      }),
      after: render({
        services: [service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 9001 }])],
      }),
    });
    expect(dupService.findings).toEqual([]);
    expect(dupService.before.observations[0]?.status).toBe('ambiguous-service');

    const dupPort = inspectHelmIngressPortRetargets({
      before: render({
        services: [
          service('api', 'blue', [
            { name: 'web', port: 8080, targetPort: 9000 },
            { name: 'web', port: 8081, targetPort: 9001 },
          ]),
        ],
      }),
      after: render({
        services: [service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 9002 }])],
      }),
    });
    expect(dupPort.findings).toEqual([]);
    expect(dupPort.diagnostics.map((item) => item.code)).toEqual(['ambiguous-port']);
  });

  it('reports service-changed diagnostic when the route switches to a different Service', () => {
    const result = inspectHelmIngressPortRetargets({
      before: render({
        services: [service('api-v1', 'blue', [{ name: 'web', port: 8080, targetPort: 9000 }])],
        ingresses: [
          ingress('blue', {
            rules: [pathRule('shop.example', '/', 'Prefix', 'api-v1', { name: 'web' })],
          }),
        ],
      }),
      after: render({
        services: [service('api-v2', 'blue', [{ name: 'web', port: 8080, targetPort: 9001 }])],
        ingresses: [
          ingress('blue', {
            rules: [pathRule('shop.example', '/', 'Prefix', 'api-v2', { name: 'web' })],
          }),
        ],
      }),
    });

    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map((item) => item.code)).toEqual(['service-changed']);
  });

  it('ignores port name changes when referenced by number and target is unchanged', () => {
    const result = inspectHelmIngressPortRetargets({
      before: render({
        services: [service('api', 'blue', [{ name: 'http', port: 8080, targetPort: 9000 }])],
        ingresses: [ingress('blue', { defaultBackend: backend('api', { number: 8080 }) })],
      }),
      after: render({
        services: [service('api', 'blue', [{ name: 'web', port: 8080, targetPort: 9000 }])],
        ingresses: [ingress('blue', { defaultBackend: backend('api', { number: 8080 }) })],
      }),
    });

    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects missing before or after renders', () => {
    expect(() =>
      inspectHelmIngressPortRetargets({ before: render() } as unknown as Parameters<
        typeof inspectHelmIngressPortRetargets
      >[0]),
    ).toThrow('invalid normalized input');
  });
});
