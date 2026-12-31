import { describe, expect, it } from 'vitest';
import { reviewHelmWebhookServiceLinks } from '../src/helm-webhook-service-links.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '2.1.0' };
const resource = (documentIndex: number, kind: string, name: string, namespace?: string) => ({
  documentIndex,
  apiVersion: kind.endsWith('WebhookConfiguration') ? 'admissionregistration.k8s.io/v1' : 'v1',
  kind,
  name,
  ...(namespace === undefined ? {} : { namespace }),
});
const project = (
  documents: ReturnType<typeof resource>[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: 'render-one',
    completeness,
    templates: [
      {
        path: 'templates/admission.yaml',
        documents: documents.filter((d) => d.kind.includes('Webhook')),
      },
      { path: 'templates/services.yaml', documents: documents.filter((d) => d.kind === 'Service') },
    ],
    validation: { chart, renderRevision: 'render-one', report: [] },
  });
const configuration = (
  templatePath: string,
  documentIndex: number,
  kind: 'ValidatingWebhookConfiguration' | 'MutatingWebhookConfiguration',
  webhooks: ({ service: { name: string; namespace?: string } } | { url: string })[],
) => ({
  templatePath,
  documentIndex,
  kind,
  webhooks,
});
const service = (name: string, namespace?: string) => ({
  service: { name, ...(namespace ? { namespace } : {}) },
});

const review = (
  inventory: ReturnType<typeof project>,
  configurations: ReturnType<typeof configuration>[],
  externalServices?: { name: string; namespace: string }[],
  effectiveNamespace = 'demo',
) =>
  reviewHelmWebhookServiceLinks({
    inventory,
    effectiveNamespace,
    configurations,
    ...(externalServices === undefined ? {} : { externalServices }),
  });

describe('Helm webhook Service links', () => {
  it('binds multiple validating and mutating webhooks to their configuration document and webhook index', () => {
    const result = review(
      project([
        resource(0, 'ValidatingWebhookConfiguration', 'admission'),
        resource(1, 'MutatingWebhookConfiguration', 'mutation'),
        resource(0, 'Service', 'guard', 'demo'),
      ]),
      [
        configuration('templates/admission.yaml', 0, 'ValidatingWebhookConfiguration', [
          service('guard'),
          service('missing'),
          { url: 'https://outside.invalid/hook' },
        ]),
        configuration('templates/admission.yaml', 1, 'MutatingWebhookConfiguration', [
          service('guard'),
        ]),
      ],
      [],
    );
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'webhook-service-rendered',
      'webhook-service-absent',
      'webhook-service-rendered',
    ]);
    expect(result.diagnostics.map((d) => [d.documentIndex, d.webhookIndex])).toEqual([
      [0, 0],
      [0, 1],
      [1, 0],
    ]);
    expect(result.diagnostics[0]).toMatchObject({
      service: { name: 'guard', namespace: 'demo' },
      serviceSource: { templatePath: 'templates/services.yaml', documentIndex: 0 },
      evidenceLevel: 'static_tool',
    });
  });

  it('uses explicit service namespaces and never borrows the configuration namespace', () => {
    const result = review(
      project([
        resource(0, 'ValidatingWebhookConfiguration', 'admission', 'wrong'),
        resource(0, 'Service', 'guard', 'blue'),
        resource(1, 'Service', 'guard', 'green'),
      ]),
      [
        configuration('templates/admission.yaml', 0, 'ValidatingWebhookConfiguration', [
          service('guard', 'green'),
          service('guard'),
        ]),
      ],
      [],
      'blue',
    );
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'webhook-service-rendered',
      'webhook-service-rendered',
    ]);
    expect(result.diagnostics.map((d) => d.service.namespace)).toEqual(['green', 'blue']);
  });

  it('distinguishes trusted external, missing external inventory, and incomplete or failed renders', () => {
    const config = [
      configuration('templates/admission.yaml', 0, 'ValidatingWebhookConfiguration', [
        service('remote'),
      ]),
    ];
    const inventory = project([resource(0, 'ValidatingWebhookConfiguration', 'admission')]);
    expect(
      review(inventory, config, [{ name: 'remote', namespace: 'demo' }]).diagnostics[0]?.code,
    ).toBe('webhook-service-external');
    expect(review(inventory, config).diagnostics[0]?.code).toBe('webhook-service-unresolved');
    for (const completeness of ['incomplete', 'failed'] as const) {
      expect(
        review(
          project([resource(0, 'ValidatingWebhookConfiguration', 'admission')], completeness),
          config,
          [{ name: 'remote', namespace: 'demo' }],
        ).diagnostics[0]?.code,
      ).toBe('webhook-service-unresolved');
    }
  });

  it('reports duplicate matching Service identities as ambiguous', () => {
    const result = review(
      project([
        resource(0, 'ValidatingWebhookConfiguration', 'admission'),
        resource(0, 'Service', 'guard', 'demo'),
        resource(1, 'Service', 'guard', 'demo'),
      ]),
      [
        configuration('templates/admission.yaml', 0, 'ValidatingWebhookConfiguration', [
          service('guard'),
        ]),
      ],
    );
    expect(result.diagnostics[0]?.code).toBe('webhook-service-ambiguous');
    expect(result.diagnostics[0]).not.toHaveProperty('serviceSource');
  });

  it('rejects mismatched source kinds, invalid webhook targets, and duplicate configuration sources', () => {
    const inventory = project([resource(0, 'ValidatingWebhookConfiguration', 'admission')]);
    expect(() =>
      review(inventory, [
        configuration('templates/admission.yaml', 0, 'MutatingWebhookConfiguration', []),
      ]),
    ).toThrow('invalid normalized input');
    expect(() =>
      review(inventory, [
        configuration('templates/admission.yaml', 0, 'ValidatingWebhookConfiguration', [
          service('bad name'),
        ]),
      ]),
    ).toThrow('invalid normalized input');
    expect(() =>
      review(inventory, [
        configuration('templates/admission.yaml', 0, 'ValidatingWebhookConfiguration', []),
        configuration('templates/admission.yaml', 0, 'ValidatingWebhookConfiguration', []),
      ]),
    ).toThrow('invalid normalized input');
  });
});
