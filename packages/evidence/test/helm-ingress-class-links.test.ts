import { describe, expect, it } from 'vitest';
import { inspectHelmIngressClassLinks } from '../src/helm-ingress-class-links.js';

const ingress = (name: string, namespace: string, className?: string, documentIndex = 0) => ({
  path: 'templates/ingress.yaml',
  resource: {
    documentIndex,
    apiVersion: 'networking.k8s.io/v1',
    kind: 'Ingress',
    name,
    namespace,
  },
  spec: className === undefined ? {} : { ingressClassName: className },
});

const ingressClass = (name: string, path = 'templates/classes.yaml', documentIndex = 0) => ({
  path,
  resource: {
    documentIndex,
    apiVersion: 'networking.k8s.io/v1',
    kind: 'IngressClass',
    name,
  },
});

const inspect = (overrides: Record<string, unknown> = {}) =>
  inspectHelmIngressClassLinks({
    inventory: [ingressClass('public')],
    completeClassInventory: true,
    ingresses: [ingress('edge', 'blue', 'public')],
    ...overrides,
  });

describe('Helm IngressClass links', () => {
  it('resolves one cluster-scoped class shared by Ingresses in separate namespaces', () => {
    const result = inspect({
      ingresses: [ingress('blue-edge', 'blue', 'public'), ingress('green-edge', 'green', 'public')],
    });
    expect(result.observations.map((item) => item.status)).toEqual(['resolved', 'resolved']);
    expect(result.observations.map((item) => item.classSource?.path)).toEqual([
      'templates/classes.yaml',
      'templates/classes.yaml',
    ]);
  });

  it('reports a class removed from the current complete render as missing', () => {
    expect(inspect().observations[0]?.status).toBe('resolved');
    expect(inspect({ inventory: [] }).observations[0]?.status).toBe('missing-class');
  });

  it('does not match an unrelated resource with the same name', () => {
    expect(
      inspect({
        inventory: [
          {
            path: 'templates/other.yaml',
            resource: {
              documentIndex: 0,
              apiVersion: 'example.test/v1',
              kind: 'Other',
              name: 'public',
            },
          },
        ],
      }).observations[0]?.status,
    ).toBe('missing-class');
  });

  it('distinguishes duplicate class declarations and missing explicit selection', () => {
    expect(
      inspect({
        inventory: [ingressClass('public'), ingressClass('public', 'templates/duplicate.yaml')],
      }).observations[0]?.status,
    ).toBe('duplicate-class');
    expect(inspect({ ingresses: [ingress('edge', 'blue')] }).observations[0]?.status).toBe(
      'missing-explicit-selection',
    );
  });

  it('withholds missing claims when class inventory scope is incomplete', () => {
    expect(inspect({ inventory: [], completeClassInventory: false }).observations[0]?.status).toBe(
      'unknown-external-dependency',
    );
  });

  it('sorts observations deterministically by template and document position', () => {
    const result = inspect({
      ingresses: [
        { ...ingress('later', 'blue', 'public', 2), path: 'templates/z.yaml' },
        { ...ingress('first', 'green', 'public', 1), path: 'templates/a.yaml' },
        { ...ingress('middle', 'blue', 'public', 0), path: 'templates/a.yaml' },
      ],
    });
    expect(
      result.observations.map((item) => [item.source.path, item.source.resource.documentIndex]),
    ).toEqual([
      ['templates/a.yaml', 0],
      ['templates/a.yaml', 1],
      ['templates/z.yaml', 2],
    ]);
  });
});
