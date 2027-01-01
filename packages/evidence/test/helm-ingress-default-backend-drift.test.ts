import { describe, expect, it } from 'vitest';
import {
  compareHelmIngressDefaultBackendDrift,
  type IngressDefaultBackendDeclaration,
  type ServicePortDeclaration,
} from '../src/helm-ingress-default-backend-drift.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'edge-chart', version: '1.0.0' };

const doc = (
  kind: 'Ingress' | 'Service',
  name: string,
  namespace: string | undefined,
  documentIndex = 0,
  apiVersion = kind === 'Ingress' ? 'networking.k8s.io/v1' : 'v1',
) => ({
  documentIndex,
  apiVersion,
  kind,
  name,
  ...(namespace === undefined ? {} : { namespace }),
});

const renderInventory = (
  revision: string,
  templates: readonly {
    readonly path: string;
    readonly documents: readonly ReturnType<typeof doc>[];
  }[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: revision,
    completeness,
    templates,
    validation: { chart, renderRevision: revision, report: [] },
  });

const serviceDecl = (
  name: string,
  namespace: string | undefined,
  ports: ServicePortDeclaration['ports'],
  options: { readonly path?: string; readonly documentIndex?: number } = {},
): ServicePortDeclaration => ({
  apiVersion: 'v1',
  kind: 'Service',
  name,
  ...(namespace === undefined ? {} : { namespace }),
  source: {
    templatePath: options.path ?? 'templates/services.yaml',
    documentIndex: options.documentIndex ?? 0,
  },
  ports,
});

const ingressDecl = (
  name: string,
  namespace: string | undefined,
  defaultBackend: IngressDefaultBackendDeclaration['defaultBackend'],
  options: {
    readonly path?: string;
    readonly documentIndex?: number;
    readonly rules?: readonly unknown[];
  } = {},
): IngressDefaultBackendDeclaration => ({
  apiVersion: 'networking.k8s.io/v1',
  kind: 'Ingress',
  name,
  ...(namespace === undefined ? {} : { namespace }),
  source: {
    templatePath: options.path ?? 'templates/ingress.yaml',
    documentIndex: options.documentIndex ?? 0,
  },
  ...(defaultBackend === undefined ? {} : { defaultBackend }),
  ...(options.rules === undefined ? {} : { rules: options.rules }),
});

const unchangedRules = [
  {
    host: 'app.example.test',
    http: {
      paths: [
        {
          path: '/api',
          pathType: 'Prefix',
          backend: { service: { name: 'api', port: { number: 8080 } } },
        },
      ],
    },
  },
];

describe('Helm Ingress default backend drift', () => {
  it('treats equivalent named and numeric Service ports as unchanged', () => {
    const before = renderInventory('r1', [
      {
        path: 'templates/ingress.yaml',
        documents: [doc('Ingress', 'edge', 'web', 0)],
      },
      {
        path: 'templates/services.yaml',
        documents: [doc('Service', 'fallback', 'web', 0)],
      },
    ]);
    const after = renderInventory('r2', [
      {
        path: 'templates/ingress.yaml',
        documents: [doc('Ingress', 'edge', 'web', 0)],
      },
      {
        path: 'templates/services.yaml',
        documents: [doc('Service', 'fallback', 'web', 0)],
      },
    ]);

    const result = compareHelmIngressDefaultBackendDrift({
      before,
      after,
      renderContext: { before: 'prod', after: 'prod' },
      beforeDeclarations: {
        ingresses: [
          ingressDecl(
            'edge',
            'web',
            { service: { name: 'fallback', port: { name: 'http' } } },
            { rules: unchangedRules },
          ),
        ],
        services: [serviceDecl('fallback', 'web', [{ name: 'http', port: 8080 }])],
      },
      afterDeclarations: {
        ingresses: [
          ingressDecl(
            'edge',
            'web',
            { service: { name: 'fallback', port: { number: 8080 } } },
            { rules: unchangedRules },
          ),
        ],
        services: [serviceDecl('fallback', 'web', [{ name: 'http', port: 8080 }])],
      },
    });

    expect(result).toEqual({
      schemaVersion: 'helm-ingress-default-backend-drift/v1',
      status: 'complete',
      findings: [],
      added: [],
      unassessed: [],
      diagnostics: [],
      evidenceCeiling: 'static_tool',
    });
  });

  it('detects a default Service exchange even when named host and path rules are unchanged', () => {
    const before = renderInventory('r1', [
      { path: 'templates/ingress.yaml', documents: [doc('Ingress', 'edge', 'web', 0)] },
      {
        path: 'templates/services.yaml',
        documents: [
          doc('Service', 'old-fallback', 'web', 0),
          doc('Service', 'new-fallback', 'web', 1),
        ],
      },
    ]);
    const after = renderInventory('r2', [
      { path: 'templates/ingress.yaml', documents: [doc('Ingress', 'edge', 'web', 2)] },
      {
        path: 'templates/services.yaml',
        documents: [
          doc('Service', 'old-fallback', 'web', 0),
          doc('Service', 'new-fallback', 'web', 1),
        ],
      },
    ]);

    const result = compareHelmIngressDefaultBackendDrift({
      before,
      after,
      renderContext: { before: 'prod', after: 'prod' },
      beforeDeclarations: {
        ingresses: [
          ingressDecl(
            'edge',
            'web',
            { service: { name: 'old-fallback', port: { name: 'http' } } },
            { rules: unchangedRules },
          ),
        ],
        services: [
          serviceDecl('old-fallback', 'web', [{ name: 'http', port: 80 }], { documentIndex: 0 }),
          serviceDecl('new-fallback', 'web', [{ name: 'http', port: 8080 }], { documentIndex: 1 }),
        ],
      },
      afterDeclarations: {
        ingresses: [
          ingressDecl(
            'edge',
            'web',
            { service: { name: 'new-fallback', port: { number: 8080 } } },
            { documentIndex: 2, rules: unchangedRules },
          ),
        ],
        services: [
          serviceDecl('old-fallback', 'web', [{ name: 'http', port: 80 }], { documentIndex: 0 }),
          serviceDecl('new-fallback', 'web', [{ name: 'http', port: 8080 }], { documentIndex: 1 }),
        ],
      },
    });

    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.findings).toEqual([
      {
        code: 'default-backend-changed',
        apiVersion: 'networking.k8s.io/v1',
        kind: 'Ingress',
        name: 'edge',
        namespace: 'web',
        beforeDestination: { namespace: 'web', service: 'old-fallback', port: 80 },
        afterDestination: { namespace: 'web', service: 'new-fallback', port: 8080 },
        beforeBackend: { service: { name: 'old-fallback', port: { name: 'http' } } },
        afterBackend: { service: { name: 'new-fallback', port: { number: 8080 } } },
        beforeSource: { templatePath: 'templates/ingress.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/ingress.yaml', documentIndex: 2 },
        beforeServiceSource: { templatePath: 'templates/services.yaml', documentIndex: 0 },
        afterServiceSource: { templatePath: 'templates/services.yaml', documentIndex: 1 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.unassessed).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('detects fallback removal even with an unchanged rule list', () => {
    const docs = [
      { path: 'templates/ingress.yaml', documents: [doc('Ingress', 'edge', 'web', 0)] },
      { path: 'templates/services.yaml', documents: [doc('Service', 'fallback', 'web', 0)] },
    ];
    const before = renderInventory('r1', docs);
    const after = renderInventory('r2', docs);

    const result = compareHelmIngressDefaultBackendDrift({
      before,
      after,
      renderContext: { before: 'prod', after: 'prod' },
      beforeDeclarations: {
        ingresses: [
          ingressDecl(
            'edge',
            'web',
            { service: { name: 'fallback', port: { number: 80 } } },
            { rules: unchangedRules },
          ),
        ],
        services: [serviceDecl('fallback', 'web', [{ port: 80 }])],
      },
      afterDeclarations: {
        ingresses: [ingressDecl('edge', 'web', null, { rules: unchangedRules })],
        services: [serviceDecl('fallback', 'web', [{ port: 80 }])],
      },
    });

    expect(result.findings).toEqual([
      {
        code: 'default-backend-removed',
        apiVersion: 'networking.k8s.io/v1',
        kind: 'Ingress',
        name: 'edge',
        namespace: 'web',
        beforeDestination: { namespace: 'web', service: 'fallback', port: 80 },
        beforeBackend: { service: { name: 'fallback', port: { number: 80 } } },
        beforeSource: { templatePath: 'templates/ingress.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/ingress.yaml', documentIndex: 0 },
        beforeServiceSource: { templatePath: 'templates/services.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not resolve a Service in another namespace and reports a newly lost destination', () => {
    const before = renderInventory('r1', [
      { path: 'templates/ingress.yaml', documents: [doc('Ingress', 'edge', 'web', 0)] },
      { path: 'templates/services.yaml', documents: [doc('Service', 'fallback', 'web', 0)] },
    ]);
    const after = renderInventory('r2', [
      { path: 'templates/ingress.yaml', documents: [doc('Ingress', 'edge', 'web', 0)] },
      { path: 'templates/services.yaml', documents: [doc('Service', 'fallback', 'other', 0)] },
    ]);

    const result = compareHelmIngressDefaultBackendDrift({
      before,
      after,
      renderContext: { before: 'prod', after: 'prod' },
      beforeDeclarations: {
        ingresses: [
          ingressDecl(
            'edge',
            'web',
            { service: { name: 'fallback', port: { name: 'http' } } },
            { rules: unchangedRules },
          ),
        ],
        services: [serviceDecl('fallback', 'web', [{ name: 'http', port: 80 }])],
      },
      afterDeclarations: {
        ingresses: [
          ingressDecl(
            'edge',
            'web',
            { service: { name: 'fallback', port: { name: 'http' } } },
            { rules: unchangedRules },
          ),
        ],
        services: [serviceDecl('fallback', 'other', [{ name: 'http', port: 80 }])],
      },
    });

    expect(result.findings).toEqual([
      {
        code: 'default-backend-lost',
        reason: 'missing-service',
        apiVersion: 'networking.k8s.io/v1',
        kind: 'Ingress',
        name: 'edge',
        namespace: 'web',
        beforeDestination: { namespace: 'web', service: 'fallback', port: 80 },
        beforeBackend: { service: { name: 'fallback', port: { name: 'http' } } },
        afterBackend: { service: { name: 'fallback', port: { name: 'http' } } },
        beforeSource: { templatePath: 'templates/ingress.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/ingress.yaml', documentIndex: 0 },
        beforeServiceSource: { templatePath: 'templates/services.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('detects a newly lost default destination when the referenced Service port disappears', () => {
    const docs = [
      { path: 'templates/ingress.yaml', documents: [doc('Ingress', 'edge', 'web', 0)] },
      { path: 'templates/services.yaml', documents: [doc('Service', 'fallback', 'web', 0)] },
    ];
    const before = renderInventory('r1', docs);
    const after = renderInventory('r2', docs);

    const result = compareHelmIngressDefaultBackendDrift({
      before,
      after,
      renderContext: { before: 'prod', after: 'prod' },
      beforeDeclarations: {
        ingresses: [
          ingressDecl('edge', 'web', { service: { name: 'fallback', port: { name: 'http' } } }),
        ],
        services: [serviceDecl('fallback', 'web', [{ name: 'http', port: 80 }])],
      },
      afterDeclarations: {
        ingresses: [
          ingressDecl('edge', 'web', { service: { name: 'fallback', port: { name: 'http' } } }),
        ],
        services: [serviceDecl('fallback', 'web', [{ name: 'https', port: 443 }])],
      },
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      code: 'default-backend-lost',
      reason: 'missing-port',
      beforeDestination: { namespace: 'web', service: 'fallback', port: 80 },
    });
  });

  it('reports unsupported resource backends as diagnostics and unassessed without inferring destinations', () => {
    const docs = [
      { path: 'templates/ingress.yaml', documents: [doc('Ingress', 'edge', 'web', 0)] },
      { path: 'templates/services.yaml', documents: [doc('Service', 'fallback', 'web', 0)] },
    ];
    const before = renderInventory('r1', docs);
    const after = renderInventory('r2', docs);

    const result = compareHelmIngressDefaultBackendDrift({
      before,
      after,
      renderContext: { before: 'prod', after: 'prod' },
      beforeDeclarations: {
        ingresses: [
          ingressDecl('edge', 'web', { service: { name: 'fallback', port: { number: 80 } } }),
        ],
        services: [serviceDecl('fallback', 'web', [{ port: 80 }])],
      },
      afterDeclarations: {
        ingresses: [
          ingressDecl('edge', 'web', {
            resource: { apiGroup: 'k8s.example.test', kind: 'StorageBucket', name: 'static' },
          }),
        ],
        services: [serviceDecl('fallback', 'web', [{ port: 80 }])],
      },
    });

    expect(result.findings).toEqual([]);
    expect(result.unassessed).toEqual([
      {
        code: 'unsupported-resource-backend',
        side: 'after',
        apiVersion: 'networking.k8s.io/v1',
        kind: 'Ingress',
        name: 'edge',
        namespace: 'web',
        beforeSource: { templatePath: 'templates/ingress.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/ingress.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'unsupported-resource-backend',
        side: 'after',
        apiVersion: 'networking.k8s.io/v1',
        kind: 'Ingress',
        name: 'edge',
        namespace: 'web',
        source: { templatePath: 'templates/ingress.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('marks duplicate Services in the Ingress namespace as ambiguous-service', () => {
    const before = renderInventory('r1', [
      { path: 'templates/ingress.yaml', documents: [doc('Ingress', 'edge', 'web', 0)] },
      { path: 'templates/services.yaml', documents: [doc('Service', 'fallback', 'web', 0)] },
    ]);
    const after = renderInventory('r2', [
      { path: 'templates/ingress.yaml', documents: [doc('Ingress', 'edge', 'web', 0)] },
      {
        path: 'templates/services.yaml',
        documents: [doc('Service', 'fallback', 'web', 0), doc('Service', 'fallback', 'web', 1)],
      },
    ]);

    const result = compareHelmIngressDefaultBackendDrift({
      before,
      after,
      renderContext: { before: 'prod', after: 'prod' },
      beforeDeclarations: {
        ingresses: [
          ingressDecl('edge', 'web', { service: { name: 'fallback', port: { number: 80 } } }),
        ],
        services: [serviceDecl('fallback', 'web', [{ port: 80 }], { documentIndex: 0 })],
      },
      afterDeclarations: {
        ingresses: [
          ingressDecl('edge', 'web', { service: { name: 'fallback', port: { number: 80 } } }),
        ],
        services: [
          serviceDecl('fallback', 'web', [{ port: 80 }], { documentIndex: 0 }),
          serviceDecl('fallback', 'web', [{ port: 8080 }], { documentIndex: 1 }),
        ],
      },
    });

    expect(result.findings).toEqual([]);
    expect(result.unassessed).toEqual([
      {
        code: 'ambiguous-service',
        side: 'after',
        apiVersion: 'networking.k8s.io/v1',
        kind: 'Ingress',
        name: 'edge',
        namespace: 'web',
        beforeSource: { templatePath: 'templates/ingress.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/ingress.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns inconclusive for partial or failed renders', () => {
    const complete = renderInventory('r1', [], 'complete');
    const incomplete = renderInventory('r2', [], 'incomplete');
    const failed = renderInventory('r2', [], 'failed');

    const partialResult = compareHelmIngressDefaultBackendDrift({
      before: complete,
      after: incomplete,
      renderContext: { before: 'prod', after: 'prod' },
      beforeDeclarations: { ingresses: [], services: [] },
      afterDeclarations: { ingresses: [], services: [] },
    });
    expect(partialResult).toEqual({
      schemaVersion: 'helm-ingress-default-backend-drift/v1',
      status: 'inconclusive',
      findings: [],
      added: [],
      unassessed: [],
      diagnostics: [
        {
          code: 'render-unavailable',
          beforeCompleteness: 'complete',
          afterCompleteness: 'incomplete',
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    });

    const failedResult = compareHelmIngressDefaultBackendDrift({
      before: failed,
      after: complete,
      renderContext: { before: 'prod', after: 'prod' },
      beforeDeclarations: { ingresses: [], services: [] },
      afterDeclarations: { ingresses: [], services: [] },
    });
    expect(failedResult.status).toBe('inconclusive');
    expect(failedResult.diagnostics).toEqual([
      {
        code: 'render-unavailable',
        beforeCompleteness: 'failed',
        afterCompleteness: 'complete',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns inconclusive when render contexts are incomparable', () => {
    const before = renderInventory('r1', []);
    const after = renderInventory('r2', []);
    const result = compareHelmIngressDefaultBackendDrift({
      before,
      after,
      renderContext: { before: 'staging', after: 'prod' },
      beforeDeclarations: { ingresses: [], services: [] },
      afterDeclarations: { ingresses: [], services: [] },
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      { code: 'incomparable-render-context', evidenceLevel: 'static_tool' },
    ]);
  });

  it('defaults omitted namespaces to default and tracks added default backends separately', () => {
    const docs = [
      { path: 'templates/ingress.yaml', documents: [doc('Ingress', 'root', undefined, 0)] },
      { path: 'templates/services.yaml', documents: [doc('Service', 'fallback', undefined, 0)] },
    ];
    const before = renderInventory('r1', docs);
    const after = renderInventory('r2', docs);

    const result = compareHelmIngressDefaultBackendDrift({
      before,
      after,
      renderContext: { before: 'prod', after: 'prod' },
      beforeDeclarations: {
        ingresses: [ingressDecl('root', undefined, undefined)],
        services: [serviceDecl('fallback', undefined, [{ port: 80 }])],
      },
      afterDeclarations: {
        ingresses: [
          ingressDecl('root', undefined, { service: { name: 'fallback', port: { number: 80 } } }),
        ],
        services: [serviceDecl('fallback', undefined, [{ port: 80 }])],
      },
    });

    expect(result.findings).toEqual([]);
    expect(result.added).toEqual([
      {
        code: 'default-backend-added',
        apiVersion: 'networking.k8s.io/v1',
        kind: 'Ingress',
        name: 'root',
        afterDestination: { namespace: 'default', service: 'fallback', port: 80 },
        afterBackend: { service: { name: 'fallback', port: { number: 80 } } },
        beforeSource: { templatePath: 'templates/ingress.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/ingress.yaml', documentIndex: 0 },
        afterServiceSource: { templatePath: 'templates/services.yaml', documentIndex: 0 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('produces deterministic ordering independent of input order and ignores non-retained Ingresses', () => {
    const before = renderInventory('r1', [
      {
        path: 'templates/ingress.yaml',
        documents: [
          doc('Ingress', 'z-edge', 'web', 0),
          doc('Ingress', 'a-edge', 'web', 1),
          doc('Ingress', 'removed-edge', 'web', 2),
        ],
      },
      { path: 'templates/services.yaml', documents: [doc('Service', 'fallback', 'web', 0)] },
    ]);
    const after = renderInventory('r2', [
      {
        path: 'templates/ingress.yaml',
        documents: [
          doc('Ingress', 'a-edge', 'web', 0),
          doc('Ingress', 'z-edge', 'web', 1),
          doc('Ingress', 'added-edge', 'web', 2),
        ],
      },
      { path: 'templates/services.yaml', documents: [doc('Service', 'fallback', 'web', 0)] },
    ]);

    const result = compareHelmIngressDefaultBackendDrift({
      before,
      after,
      renderContext: { before: 'prod', after: 'prod' },
      beforeDeclarations: {
        ingresses: [
          ingressDecl(
            'z-edge',
            'web',
            { service: { name: 'fallback', port: { number: 80 } } },
            { documentIndex: 0 },
          ),
          ingressDecl(
            'a-edge',
            'web',
            { service: { name: 'fallback', port: { number: 80 } } },
            { documentIndex: 1 },
          ),
          ingressDecl(
            'removed-edge',
            'web',
            { service: { name: 'fallback', port: { number: 80 } } },
            { documentIndex: 2 },
          ),
        ],
        services: [serviceDecl('fallback', 'web', [{ port: 80 }])],
      },
      afterDeclarations: {
        ingresses: [
          ingressDecl('z-edge', 'web', null, { documentIndex: 1 }),
          ingressDecl('a-edge', 'web', null, { documentIndex: 0 }),
          ingressDecl('added-edge', 'web', null, { documentIndex: 2 }),
        ],
        services: [serviceDecl('fallback', 'web', [{ port: 80 }])],
      },
    });

    expect(result.findings.map((finding) => finding.name)).toEqual(['a-edge', 'z-edge']);
  });

  it('reports missing declarations on retained Ingresses as unassessed', () => {
    const docs = [
      { path: 'templates/ingress.yaml', documents: [doc('Ingress', 'edge', 'web', 0)] },
    ];
    const before = renderInventory('r1', docs);
    const after = renderInventory('r2', docs);

    const missingAfter = compareHelmIngressDefaultBackendDrift({
      before,
      after,
      renderContext: { before: 'prod', after: 'prod' },
      beforeDeclarations: {
        ingresses: [ingressDecl('edge', 'web', null)],
        services: [],
      },
      afterDeclarations: { ingresses: [], services: [] },
    });
    expect(missingAfter.unassessed).toMatchObject([
      { code: 'render-data-unavailable', side: 'after', name: 'edge' },
    ]);

    const missingBefore = compareHelmIngressDefaultBackendDrift({
      before,
      after,
      renderContext: { before: 'prod', after: 'prod' },
      beforeDeclarations: { ingresses: [], services: [] },
      afterDeclarations: {
        ingresses: [ingressDecl('edge', 'web', null)],
        services: [],
      },
    });
    expect(missingBefore.unassessed).toMatchObject([
      { code: 'prior-render-data-unavailable', side: 'before', name: 'edge' },
    ]);
  });

  it('rejects unbound declarations, mismatched coordinates, and invalid port specs', () => {
    const docs = [
      { path: 'templates/ingress.yaml', documents: [doc('Ingress', 'edge', 'web', 0)] },
      { path: 'templates/services.yaml', documents: [doc('Service', 'fallback', 'web', 0)] },
    ];
    const before = renderInventory('r1', docs);
    const after = renderInventory('r2', docs);

    expect(() =>
      compareHelmIngressDefaultBackendDrift({
        before,
        after,
        renderContext: { before: 'prod', after: 'prod' },
        beforeDeclarations: {
          ingresses: [ingressDecl('ghost', 'web', null)],
          services: [],
        },
        afterDeclarations: { ingresses: [], services: [] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmIngressDefaultBackendDrift({
        before,
        after,
        renderContext: { before: 'prod', after: 'prod' },
        beforeDeclarations: {
          ingresses: [ingressDecl('edge', 'web', null, { documentIndex: 99 })],
          services: [],
        },
        afterDeclarations: { ingresses: [], services: [] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareHelmIngressDefaultBackendDrift({
        before,
        after,
        renderContext: { before: 'prod', after: 'prod' },
        beforeDeclarations: {
          ingresses: [
            ingressDecl('edge', 'web', { service: { name: 'fallback', port: { number: 0 } } }),
          ],
          services: [serviceDecl('fallback', 'web', [{ port: 80 }])],
        },
        afterDeclarations: {
          ingresses: [ingressDecl('edge', 'web', null)],
          services: [serviceDecl('fallback', 'web', [{ port: 80 }])],
        },
      }),
    ).toThrow('invalid normalized input');
  });
});
