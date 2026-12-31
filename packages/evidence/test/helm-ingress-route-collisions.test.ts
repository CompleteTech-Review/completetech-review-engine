import { describe, expect, it } from 'vitest';
import { inspectHelmIngressRouteCollisions } from '../src/helm-ingress-route-collisions.js';

const namespaceField = (namespace: string | undefined): { namespace?: string } =>
  namespace === undefined ? {} : { namespace };
const service = (
  name: string,
  port = 80,
  documentIndex = 0,
  namespace: string | null = 'blue',
) => ({
  path: `templates/${name}.yaml`,
  resource: {
    documentIndex,
    apiVersion: 'v1',
    kind: 'Service',
    name,
    ...namespaceField(namespace ?? undefined),
  },
  ports: [{ port, name: 'http' }],
});
const ingress = (
  name: string,
  namespace: string | undefined,
  className: string | undefined,
  paths: readonly Record<string, unknown>[],
  documentIndex = 0,
) => ({
  path: `templates/${name}.yaml`,
  resource: {
    documentIndex,
    apiVersion: 'networking.k8s.io/v1',
    kind: 'Ingress',
    name,
    ...namespaceField(namespace),
  },
  spec: {
    ...(className === undefined ? {} : { ingressClassName: className }),
    rules: [{ host: 'SHOP.example.', http: { paths } }],
  },
});
const path = (serviceName: string, port: unknown = { number: 80 }, pathType = 'Exact') => ({
  path: '/cart',
  pathType,
  backend: { service: { name: serviceName, port } },
});
const snapshot = (
  ingresses: readonly ReturnType<typeof ingress>[],
  services = [service('one'), service('two')],
) => ({
  ingresses,
  services,
});
const inspect = (before: ReturnType<typeof snapshot>, after: ReturnType<typeof snapshot>) =>
  inspectHelmIngressRouteCollisions({ before, after });

describe('offline Helm Ingress exact route collisions', () => {
  it('reports a new exact route with distinct resolved destinations and both sources', () => {
    const result = inspect(
      snapshot([]),
      snapshot([
        ingress('one', 'blue', 'public', [path('one')], 2),
        ingress('two', 'blue', 'public', [path('two')], 4),
      ]),
    );
    expect(result.collisions).toHaveLength(1);
    expect(result.collisions[0]).toMatchObject({
      route: { ingressClassName: 'public', namespace: 'blue', host: 'shop.example', path: '/cart' },
      sources: [
        { path: 'templates/one.yaml', resource: { documentIndex: 2 } },
        { path: 'templates/two.yaml', resource: { documentIndex: 4 } },
      ],
      evidenceLevel: 'static_tool',
    });
  });

  it('ignores duplicated equivalent destinations, including named and numbered Service ports', () => {
    const duplicateServices = [service('one'), service('two')];
    const result = inspect(
      snapshot([]),
      snapshot(
        [
          ingress('one', 'blue', 'public', [path('one', { name: 'http' })]),
          ingress('same', 'blue', 'public', [path('one', { number: 80 })], 1),
        ],
        duplicateServices,
      ),
    );
    expect(result.collisions).toEqual([]);
  });

  it('does not compare routes across classes or namespaces', () => {
    const result = inspect(
      snapshot([]),
      snapshot([
        ingress('one', 'blue', 'public', [path('one')]),
        ingress('two', 'blue', 'internal', [path('two')], 1),
        ingress('three', 'green', 'public', [path('two')], 2),
      ]),
    );
    expect(result.collisions).toEqual([]);
  });

  it('keeps routes with missing namespaces inconclusive in default and release namespaces', () => {
    for (const namespace of ['default', 'blue']) {
      const services = [service('one'), service('two')].map((item) => ({
        ...item,
        resource: { ...item.resource, namespace },
      }));
      const one = ingress('one', namespace, 'public', [path('one')]);
      const two = ingress('two', undefined, 'public', [path('two')]);
      expect(inspect(snapshot([]), snapshot([one, two], services)).collisions).toEqual([]);
      expect(
        inspect(
          snapshot([]),
          snapshot([one, { ...two, resource: { ...two.resource, namespace } }], services),
        ).collisions,
      ).toHaveLength(1);
    }
  });

  it('does not resolve a namespace-less Service as a default namespace Service', () => {
    const services = [service('one', 80, 0, 'default'), service('two', 80, 0, null)];
    const routes = [
      ingress('one', 'default', 'public', [path('one')]),
      ingress('two', 'default', 'public', [path('two')]),
    ];
    expect(inspect(snapshot([]), snapshot(routes, services)).collisions).toEqual([]);
  });

  it('reports routes added across separate templates and leaves a pre-existing pair out', () => {
    const existing = [
      ingress('one', 'blue', 'public', [path('one')], 0),
      ingress('two', 'blue', 'public', [path('two')], 1),
    ];
    const result = inspect(
      snapshot(existing),
      snapshot([...existing, ingress('three', 'blue', 'public', [path('one')], 3)]),
    );
    expect(result.collisions).toHaveLength(1);
    expect(result.collisions[0]?.sources.map((source) => source.resource.documentIndex)).toEqual([
      1, 3,
    ]);
  });

  it('excludes a pre-existing pair when an Ingress moves to another template', () => {
    const one = ingress('one', 'blue', 'public', [path('one')]);
    const two = ingress('two', 'blue', 'public', [path('two')]);
    const moved = { ...two, path: 'templates/moved/two-ingress.yaml' };
    expect(inspect(snapshot([one, two]), snapshot([moved, one])).collisions).toEqual([]);
  });

  it('excludes a pre-existing pair when a document is inserted above an Ingress', () => {
    const one = ingress('one', 'blue', 'public', [path('one')]);
    const two = ingress('two', 'blue', 'public', [path('two')]);
    const shifted = { ...two, resource: { ...two.resource, documentIndex: 1 } };
    expect(inspect(snapshot([one, two]), snapshot([one, shifted])).collisions).toEqual([]);
  });

  it('reports a new pair when an Ingress is renamed despite unchanged source locations', () => {
    const one = ingress('one', 'blue', 'public', [path('one')]);
    const two = ingress('two', 'blue', 'public', [path('two')]);
    const renamed = { ...two, resource: { ...two.resource, name: 'replacement' } };
    expect(inspect(snapshot([one, two]), snapshot([one, renamed])).collisions).toHaveLength(1);
  });

  it('keeps missing classes, wildcard hosts, ambiguous ports and non-Exact paths inconclusive', () => {
    const ambiguous = [service('one'), service('two')];
    ambiguous.push(service('one', 8080, 1));
    const result = inspect(
      snapshot([]),
      snapshot(
        [
          ingress('missing-class-a', 'blue', undefined, [path('one')]),
          ingress('missing-class-b', 'blue', undefined, [path('two')], 1),
          ingress('wild-a', 'blue', 'public', [path('one')], 2),
          {
            ...ingress('wild-b', 'blue', 'public', [path('two')], 3),
            spec: {
              ingressClassName: 'public',
              rules: [{ host: '*.example', http: { paths: [path('two')] } }],
            },
          },
          ingress('ambiguous-a', 'blue', 'public', [path('one', { number: 80 })], 4),
          ingress('ambiguous-b', 'blue', 'public', [path('two')], 5),
          ingress('prefix-a', 'blue', 'public', [path('one', { number: 80 }, 'Prefix')], 6),
          ingress('prefix-b', 'blue', 'public', [path('two')], 7),
        ],
        ambiguous,
      ),
    );
    expect(result.collisions).toEqual([]);
  });
});
