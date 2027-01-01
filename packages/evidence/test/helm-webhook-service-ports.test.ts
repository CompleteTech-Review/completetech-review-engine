import { describe, expect, it } from 'vitest';
import { reviewHelmWebhookServicePorts } from '../src/helm-webhook-service-ports.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const chart = { name: 'shop', version: '2.1.0' };
const project = (
  services: { name: string; namespace?: string; documentIndex?: number }[],
  completeness: 'complete' | 'incomplete' | 'failed' = 'complete',
) =>
  projectHelmRenderInventory({
    chart,
    renderRevision: 'render-one',
    completeness,
    templates: [
      {
        path: 'templates/admission.yaml',
        documents: [
          {
            documentIndex: 0,
            apiVersion: 'admissionregistration.k8s.io/v1',
            kind: 'ValidatingWebhookConfiguration',
            name: 'admission',
          },
        ],
      },
      {
        path: 'templates/services.yaml',
        documents: services.map((service, index) => ({
          documentIndex: service.documentIndex ?? index,
          apiVersion: 'v1',
          kind: 'Service',
          name: service.name,
          ...(service.namespace === undefined ? {} : { namespace: service.namespace }),
        })),
      },
    ],
    validation: { chart, renderRevision: 'render-one', report: [] },
  });
const review = (
  inventory: ReturnType<typeof project>,
  webhooks: ({ service: { name: string; namespace?: string }; port?: number } | { url: string })[],
  servicePorts: {
    templatePath: string;
    documentIndex: number;
    ports?: { port: number; targetPort?: number }[];
  }[],
  effectiveNamespace = 'demo',
) =>
  reviewHelmWebhookServicePorts({
    inventory,
    effectiveNamespace,
    configurations: [
      {
        templatePath: 'templates/admission.yaml',
        documentIndex: 0,
        kind: 'ValidatingWebhookConfiguration',
        webhooks,
      },
    ],
    servicePorts,
  });
const target = (name: string, port?: number, namespace?: string) => ({
  service: { name, ...(namespace === undefined ? {} : { namespace }) },
  ...(port === undefined ? {} : { port }),
});

describe('Helm webhook Service ports', () => {
  it('checks an explicit port and the default 443 against Service port numbers, not targetPort', () => {
    const result = review(
      project([{ name: 'guard' }]),
      [target('guard', 9443), target('guard')],
      [
        {
          templatePath: 'templates/services.yaml',
          documentIndex: 0,
          ports: [{ port: 9443 }, { port: 443, targetPort: 8443 }],
        },
      ],
    );
    expect(result.observations.map((item) => [item.requestedPort, item.code])).toEqual([
      [9443, 'webhook-service-port-match'],
      [443, 'webhook-service-port-match'],
    ]);
    expect(result.observations[0]).toMatchObject({
      serviceSource: { templatePath: 'templates/services.yaml', documentIndex: 0 },
      evidenceLevel: 'static_tool',
    });

    const mismatch = review(
      project([{ name: 'guard' }]),
      [target('guard', 8443)],
      [
        {
          templatePath: 'templates/services.yaml',
          documentIndex: 0,
          ports: [{ port: 443, targetPort: 8443 }],
        },
      ],
    );
    expect(mismatch.observations[0]?.code).toBe('webhook-service-port-mismatch');
  });

  it('keeps namespace matching, URLs, and non-rendered Service outcomes scoped', () => {
    const result = review(
      project([{ name: 'guard', namespace: 'green' }]),
      [
        target('guard', undefined, 'green'),
        target('guard'),
        { url: 'https://outside.invalid/hook' },
      ],
      [{ templatePath: 'templates/services.yaml', documentIndex: 0, ports: [{ port: 443 }] }],
      'blue',
    );
    expect(result.observations.map((item) => item.code)).toEqual([
      'webhook-service-port-match',
      'webhook-service-unresolved',
    ]);
    expect(result.observations[1]).toMatchObject({ service: { name: 'guard', namespace: 'blue' } });
  });

  it('leaves missing port metadata, incomplete evidence and duplicate Service identities unresolved', () => {
    const webhook = [target('guard')];
    expect(review(project([{ name: 'guard' }]), webhook, []).observations[0]?.code).toBe(
      'webhook-service-unresolved',
    );
    expect(
      review(project([{ name: 'guard' }], 'incomplete'), webhook, [
        { templatePath: 'templates/services.yaml', documentIndex: 0, ports: [{ port: 443 }] },
      ]).observations[0]?.code,
    ).toBe('webhook-service-unresolved');
    expect(
      review(project([{ name: 'guard' }, { name: 'guard' }]), webhook, []).observations[0]?.code,
    ).toBe('webhook-service-unresolved');
  });

  it('rejects invalid ports and duplicate source document identities', () => {
    const inventory = project([{ name: 'guard' }]);
    expect(() => review(inventory, [target('guard', 0)], [])).toThrow('invalid normalized input');
    expect(() =>
      review(
        inventory,
        [target('guard')],
        [
          { templatePath: 'templates/services.yaml', documentIndex: 0, ports: [{ port: 443 }] },
          { templatePath: 'templates/services.yaml', documentIndex: 0, ports: [{ port: 8443 }] },
        ],
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      review(
        inventory,
        [target('guard')],
        [{ templatePath: 'templates/services.yaml', documentIndex: 0, ports: [{ port: 70000 }] }],
      ),
    ).toThrow('invalid normalized input');
  });
});
