import { describe, expect, it } from 'vitest';
import {
  findHelmServiceExternalNameTransitions,
  type HelmExternalNameRevision,
  type HelmExternalNameService,
  type HelmExternalNameIngressReference,
} from '../src/helm-service-external-name-transition.js';

const service = (
  options: {
    type?: HelmExternalNameService['type'];
    namespace?: string;
    ports?: HelmExternalNameService['ports'];
    path?: string;
  } = {},
): HelmExternalNameService => ({
  source: {
    templatePath: options.path ?? 'templates/service.yaml',
    documentIndex: 0,
    apiVersion: 'v1',
    kind: 'Service',
    name: 'api',
    ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
  },
  ...(options.type === undefined ? {} : { type: options.type }),
  ports: options.ports ?? [{ name: 'http', port: 80 }, { port: 8080 }],
});
const ingressRef = (
  options: {
    namespace?: string;
    port?: HelmExternalNameIngressReference['port'];
    routeId?: string;
    path?: string;
    serviceName?: string;
  } = {},
): HelmExternalNameIngressReference => ({
  source: {
    templatePath: options.path ?? 'templates/ingress.yaml',
    documentIndex: 0,
    apiVersion: 'networking.k8s.io/v1',
    kind: 'Ingress',
    name: 'web',
    ...(options.namespace === undefined ? {} : { namespace: options.namespace }),
  },
  routeId: options.routeId ?? 'rule/0/path/0',
  namespace: options.namespace ?? 'default',
  serviceName: options.serviceName ?? 'api',
  port: options.port ?? { name: 'http' },
});
const revision = (
  services: HelmExternalNameService[],
  references: HelmExternalNameIngressReference[],
  completeness: HelmExternalNameRevision['completeness'] = 'complete',
): HelmExternalNameRevision => ({ completeness, services, references });
const transition = (
  beforeRef = ingressRef(),
  afterRef = ingressRef(),
  beforeService = service(),
  afterService = service({ type: 'ExternalName', ports: [] }),
) =>
  findHelmServiceExternalNameTransitions({
    before: revision([beforeService], [beforeRef]),
    after: revision([afterService], [afterRef]),
  });

describe('Helm Service ExternalName transitions', () => {
  it('reports retained named and numeric port references against the transitioned Service', () => {
    const refs = [ingressRef(), ingressRef({ routeId: 'rule/0/path/1', port: { number: 8080 } })];
    const result = findHelmServiceExternalNameTransitions({
      before: revision([service()], refs),
      after: revision([service({ type: 'ExternalName', ports: [] })], refs),
    });
    expect(result.status).toBe('complete');
    expect(result.findings).toHaveLength(2);
    expect(result.findings.map((f) => [f.reference.status, f.reference.oldPort])).toEqual([
      ['retained', { name: 'http' }],
      ['retained', { number: 8080 }],
    ]);
    expect(
      result.findings.every(
        (f) => f.afterType === 'ExternalName' && f.evidenceLevel === 'static_tool',
      ),
    ).toBe(true);
  });
  it('identifies a changed port reference while preserving its old port identity', () => {
    const result = transition(ingressRef(), ingressRef({ port: { number: 8080 } }));
    expect(result.findings[0]).toMatchObject({
      reference: { status: 'changed', oldPort: { name: 'http' }, newPort: { number: 8080 } },
    });
  });
  it('does not cross namespace boundaries and does not flag already external or non-transitioning Services', () => {
    const old = service({ namespace: 'blue' });
    const refOtherNamespace = ingressRef({ namespace: 'green' });
    expect(
      transition(
        refOtherNamespace,
        refOtherNamespace,
        old,
        service({ type: 'ExternalName', namespace: 'blue', ports: [] }),
      ).findings,
    ).toEqual([]);
    expect(
      transition(
        ingressRef({ namespace: 'blue' }),
        ingressRef({ namespace: 'blue' }),
        service({ type: 'ExternalName', namespace: 'blue' }),
        service({ type: 'ExternalName', namespace: 'blue' }),
      ).findings,
    ).toEqual([]);
    expect(
      transition(ingressRef(), ingressRef(), service(), service({ type: 'ClusterIP' })).findings,
    ).toEqual([]);
  });
  it('ignores references that are not retained against the transitioned Service', () => {
    expect(transition(ingressRef(), ingressRef({ serviceName: 'other' })).findings).toEqual([]);
    expect(transition(ingressRef(), ingressRef({ routeId: 'another-route' })).findings).toEqual([]);
  });
  it('returns an inconclusive diagnostic for incomplete inventories', () => {
    const result = findHelmServiceExternalNameTransitions({
      before: revision([service()], [ingressRef()], 'incomplete'),
      after: revision([service({ type: 'ExternalName' })], [ingressRef()]),
    });
    expect(result).toMatchObject({
      status: 'inconclusive',
      findings: [],
      diagnostics: [
        {
          code: 'render-unavailable',
          beforeCompleteness: 'incomplete',
          afterCompleteness: 'complete',
        },
      ],
    });
  });
  it('rejects malformed and duplicate normalized inputs', () => {
    expect(() =>
      findHelmServiceExternalNameTransitions({
        before: revision([service({ ports: [{ port: 0 }] })], []),
        after: revision([], []),
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      findHelmServiceExternalNameTransitions({
        before: revision([service(), service()], []),
        after: revision([], []),
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      findHelmServiceExternalNameTransitions({
        before: revision([], [ingressRef(), ingressRef()]),
        after: revision([], []),
      }),
    ).toThrow('invalid normalized input');
  });
  it('is deterministic across input permutations', () => {
    const svcBlue = service({ namespace: 'blue', path: 'templates/blue.yaml' });
    const svcGreen = service({ namespace: 'green', path: 'templates/green.yaml' });
    const blueRef = ingressRef({ namespace: 'blue', path: 'templates/blue-ingress.yaml' });
    const greenRef = ingressRef({ namespace: 'green', path: 'templates/green-ingress.yaml' });
    const compare = (
      services: HelmExternalNameService[],
      refs: HelmExternalNameIngressReference[],
    ) =>
      findHelmServiceExternalNameTransitions({
        before: revision(services, refs),
        after: revision(
          services.map((s) => ({ ...s, type: 'ExternalName', ports: [] })),
          refs,
        ),
      });
    expect(compare([svcBlue, svcGreen], [blueRef, greenRef])).toEqual(
      compare([svcGreen, svcBlue], [greenRef, blueRef]),
    );
  });
  it('accepts the exact evidence item ceiling and rejects over-limit input', () => {
    const refs = Array.from({ length: 10_000 }, (_, i) => ingressRef({ routeId: `route-${i}` }));
    expect(() =>
      findHelmServiceExternalNameTransitions({
        before: revision([service()], refs),
        after: revision([service({ type: 'ExternalName' })], refs),
      }),
    ).not.toThrow();
    expect(() =>
      findHelmServiceExternalNameTransitions({
        before: revision([service()], [...refs, ingressRef({ routeId: 'overflow' })]),
        after: revision([], []),
      }),
    ).toThrow('invalid normalized input');
  });
});
