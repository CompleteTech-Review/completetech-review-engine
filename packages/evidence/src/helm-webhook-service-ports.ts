import { reviewHelmWebhookServiceLinks } from './helm-webhook-service-links.js';
import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type Inventory = ReturnType<typeof projectHelmRenderInventory>;
type WebhookConfigurationKind = 'ValidatingWebhookConfiguration' | 'MutatingWebhookConfiguration';
type WebhookTarget =
  | {
      readonly service: { readonly name: string; readonly namespace?: string };
      readonly port?: number;
    }
  | { readonly url: string };

const LIMIT = 10000;
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const sourceKey = (path: string, index: number) => JSON.stringify([path, index]);

/** Reviews webhook Service ports using the existing bound Service identity projection. */
export function reviewHelmWebhookServicePorts(input: {
  readonly inventory: Inventory;
  readonly effectiveNamespace: string;
  readonly configurations: readonly {
    readonly templatePath: string;
    readonly documentIndex: number;
    readonly kind: WebhookConfigurationKind;
    readonly webhooks: readonly WebhookTarget[];
  }[];
  readonly servicePorts: readonly {
    readonly templatePath: string;
    readonly documentIndex: number;
    readonly ports?: readonly { readonly port: number; readonly targetPort?: number }[];
  }[];
  readonly externalServices?: readonly { readonly name: string; readonly namespace: string }[];
}) {
  if (
    !input ||
    !Array.isArray(input.configurations) ||
    input.configurations.length > LIMIT ||
    !Array.isArray(input.servicePorts) ||
    input.servicePorts.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const portsBySource = new Map<
    string,
    readonly { readonly port: number; readonly targetPort?: number }[] | undefined
  >();
  for (const service of input.servicePorts) {
    if (
      !service ||
      !pathValid(service.templatePath) ||
      !Number.isSafeInteger(service.documentIndex) ||
      service.documentIndex < 0 ||
      (service.ports !== undefined &&
        (!Array.isArray(service.ports) ||
          service.ports.length > LIMIT ||
          service.ports.some(
            (port: { readonly port: number; readonly targetPort?: number }) =>
              !port ||
              typeof port !== 'object' ||
              Array.isArray(port) ||
              !Number.isSafeInteger(port.port) ||
              port.port < 1 ||
              port.port > 65535 ||
              (port.targetPort !== undefined &&
                (!Number.isSafeInteger(port.targetPort) ||
                  port.targetPort < 1 ||
                  port.targetPort > 65535)),
          )))
    )
      throw new Error('invalid normalized input');
    const key = sourceKey(service.templatePath, service.documentIndex);
    if (portsBySource.has(key)) throw new Error('invalid normalized input');
    portsBySource.set(key, service.ports);
  }

  const normalizedConfigurations = input.configurations.map((configuration) => {
    if (
      !configuration ||
      !Array.isArray(configuration.webhooks) ||
      configuration.webhooks.length > LIMIT
    )
      throw new Error('invalid normalized input');
    return {
      ...configuration,
      webhooks: configuration.webhooks.map((webhook: WebhookTarget) => {
        if (!webhook || typeof webhook !== 'object' || Array.isArray(webhook))
          throw new Error('invalid normalized input');
        if ('url' in webhook) {
          if (Object.keys(webhook).length !== 1) throw new Error('invalid normalized input');
          return { url: webhook.url } as const;
        }
        if (
          Object.keys(webhook).some((field) => field !== 'service' && field !== 'port') ||
          (webhook.port !== undefined &&
            (!Number.isSafeInteger(webhook.port) || webhook.port < 1 || webhook.port > 65535))
        )
          throw new Error('invalid normalized input');
        return { service: webhook.service } as const;
      }),
    };
  });
  const links = reviewHelmWebhookServiceLinks({
    inventory: input.inventory,
    effectiveNamespace: input.effectiveNamespace,
    configurations: normalizedConfigurations,
    ...(input.externalServices === undefined ? {} : { externalServices: input.externalServices }),
  });

  const observations = [];
  for (const diagnostic of links.diagnostics) {
    const configuration = input.configurations.find(
      (candidate) =>
        candidate.templatePath === diagnostic.templatePath &&
        candidate.documentIndex === diagnostic.documentIndex,
    )!;
    const webhook = configuration.webhooks[diagnostic.webhookIndex]!;
    const requestedPort = 'url' in webhook ? undefined : (webhook.port ?? 443);
    if (requestedPort === undefined) continue;
    let code:
      'webhook-service-port-match' | 'webhook-service-port-mismatch' | 'webhook-service-unresolved';
    if (diagnostic.code !== 'webhook-service-rendered' || !diagnostic.serviceSource) {
      code = 'webhook-service-unresolved';
    } else {
      const servicePorts = portsBySource.get(
        sourceKey(diagnostic.serviceSource.templatePath, diagnostic.serviceSource.documentIndex),
      );
      code =
        servicePorts === undefined
          ? 'webhook-service-unresolved'
          : servicePorts.some((port) => port.port === requestedPort)
            ? 'webhook-service-port-match'
            : 'webhook-service-port-mismatch';
    }
    observations.push({
      code,
      serviceLinkCode: diagnostic.code,
      chart: diagnostic.chart,
      configuration: diagnostic.configuration,
      service: diagnostic.service,
      requestedPort,
      templatePath: diagnostic.templatePath,
      documentIndex: diagnostic.documentIndex,
      webhookIndex: diagnostic.webhookIndex,
      ...(diagnostic.serviceSource ? { serviceSource: diagnostic.serviceSource } : {}),
      evidenceLevel: 'static_tool' as const,
    });
  }
  if (observations.length > LIMIT) throw new Error('invalid normalized input');
  return { observations, evidenceCeiling: 'static_tool' as const };
}
