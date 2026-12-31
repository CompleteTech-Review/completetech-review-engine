import { describe, expect, it } from 'vitest';
import { inspectHelmIngressPathContracts } from '../src/helm-ingress-path-contracts.js';

const ingress = (spec: Record<string, unknown>, overrides: Record<string, unknown> = {}) => ({
  templatePath: 'templates/ingress.yaml',
  documentIndex: 2,
  apiVersion: 'networking.k8s.io/v1',
  kind: 'Ingress',
  name: 'edge',
  namespace: 'blue',
  spec,
  ...overrides,
});
const route = (path: unknown, pathType: unknown) => ({ path, pathType });
const render = (resources: readonly Record<string, unknown>[], renderRevision = 'render-r7') =>
  inspectHelmIngressPathContracts({ renderRevision, resources });
const specWith = (...paths: unknown[]) => ({
  rules: [{ host: 'shop.example', http: { paths } }],
});

describe('Helm Ingress path contracts', () => {
  it('accepts root and slash-prefixed Exact and Prefix paths', () => {
    expect(
      render([
        ingress(
          specWith(
            route('/', 'Prefix'),
            route('/ready', 'Exact'),
            route('/anything', 'ImplementationSpecific'),
          ),
        ),
      ]).diagnostics,
    ).toEqual([]);
  });

  it('reports missing and empty paths, missing and unsupported pathTypes, and missing leading slashes', () => {
    const result = render([
      ingress(
        specWith(
          { pathType: 'Prefix' },
          route('', 'Exact'),
          route('relative', 'Prefix'),
          route('relative', 'Exact'),
          route('/valid', undefined),
          route('/valid', 'Regexp'),
        ),
      ),
    ]);
    expect(result.diagnostics.map(({ routeIndex, code }) => [routeIndex, code])).toEqual([
      [0, 'path-missing'],
      [1, 'path-empty'],
      [2, 'path-must-start-with-slash'],
      [3, 'path-must-start-with-slash'],
      [4, 'path-type-missing'],
      [5, 'path-type-unsupported'],
    ]);
    expect(result.diagnostics[2]).toMatchObject({
      renderRevision: 'render-r7',
      resource: { namespace: 'blue', name: 'edge' },
      source: { templatePath: 'templates/ingress.yaml', documentIndex: 2 },
      routeIndex: 2,
      evidenceLevel: 'static_tool',
    });
  });

  it('uses a route index across rules, even when hosts repeat', () => {
    const result = render([
      ingress({
        rules: [
          { host: 'shop.example', http: { paths: [route('relative', 'Exact')] } },
          {
            host: 'shop.example',
            http: { paths: [route('/ok', 'Prefix'), route('bad', 'Prefix')] },
          },
        ],
      }),
    ]);
    expect(result.diagnostics.map((item) => item.routeIndex)).toEqual([0, 2]);
  });

  it('reports unsupported API versions and ignores default backends without path routes', () => {
    const result = render([
      ingress({ defaultBackend: { service: {} } }, { apiVersion: 'extensions/v1beta1' }),
      ingress({ defaultBackend: { service: {} } }, { documentIndex: 3 }),
    ]);
    expect(result.diagnostics).toMatchObject([
      {
        code: 'unsupported-api-version',
        resource: { namespace: 'blue', name: 'edge', apiVersion: 'extensions/v1beta1' },
        source: { templatePath: 'templates/ingress.yaml', documentIndex: 2 },
      },
    ]);
  });

  it('rejects malformed and overlarge normalized inputs', () => {
    expect(() => render([ingress({ rules: [{ http: { paths: 'bad' } }] })])).toThrow();
    expect(() => render([ingress(specWith(route('/ok', 'Prefix')))], '')).toThrow();
    expect(() =>
      render([ingress(specWith(route('/ok', 'Prefix')), { templatePath: '../ingress.yaml' })]),
    ).toThrow();
  });
});
