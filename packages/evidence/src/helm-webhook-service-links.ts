import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type Inventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = Inventory['resources'][number];
type WebhookConfigurationKind = 'ValidatingWebhookConfiguration' | 'MutatingWebhookConfiguration';
type WebhookTarget =
  | { readonly service: { readonly name: string; readonly namespace?: string } }
  | { readonly url: string };

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const sourceKey = (path: string, index: number) => JSON.stringify([path, index]);
const serviceKey = (namespace: string, name: string) => JSON.stringify([namespace, name]);

/** Reviews normalized explicit webhook Service references against bound Helm render evidence. */
export function reviewHelmWebhookServiceLinks(input: {
  readonly inventory: Inventory;
  readonly effectiveNamespace: string;
  readonly configurations: readonly {
    readonly templatePath: string;
    readonly documentIndex: number;
    readonly kind: WebhookConfigurationKind;
    readonly webhooks: readonly WebhookTarget[];
  }[];
  readonly externalServices?: readonly { readonly name: string; readonly namespace: string }[];
}) {
  if (
    !input ||
    !input.inventory ||
    !identifier(input.effectiveNamespace) ||
    !Array.isArray(input.configurations) ||
    input.configurations.length > LIMIT ||
    !Array.isArray(input.inventory.resources) ||
    input.inventory.resources.length > LIMIT ||
    (input.externalServices !== undefined &&
      (!Array.isArray(input.externalServices) || input.externalServices.length > LIMIT))
  )
    throw new Error('invalid normalized input');

  const configurations = new Map<string, Resource>();
  const services = new Map<string, Resource[]>();
  for (const resource of input.inventory.resources) {
    const key = sourceKey(resource.source.templatePath, resource.source.documentIndex);
    if (
      resource.apiVersion === 'admissionregistration.k8s.io/v1' &&
      (resource.kind === 'ValidatingWebhookConfiguration' ||
        resource.kind === 'MutatingWebhookConfiguration')
    ) {
      if (configurations.has(key)) throw new Error('invalid normalized input');
      configurations.set(key, resource);
    }
    if (resource.apiVersion === 'v1' && resource.kind === 'Service') {
      const namespace = resource.namespace ?? input.effectiveNamespace;
      const identity = serviceKey(namespace, resource.name);
      services.set(identity, [...(services.get(identity) ?? []), resource]);
    }
  }

  const external = new Set<string>();
  for (const service of input.externalServices ?? []) {
    if (!service || !identifier(service.name) || !identifier(service.namespace))
      throw new Error('invalid normalized input');
    const identity = serviceKey(service.namespace, service.name);
    if (external.has(identity)) throw new Error('invalid normalized input');
    external.add(identity);
  }

  const seen = new Set<string>();
  const diagnostics: {
    code:
      | 'webhook-service-rendered'
      | 'webhook-service-external'
      | 'webhook-service-absent'
      | 'webhook-service-unresolved'
      | 'webhook-service-ambiguous';
    chart: Inventory['chart'];
    configuration: { kind: WebhookConfigurationKind; name: string };
    service: { name: string; namespace: string };
    templatePath: string;
    documentIndex: number;
    webhookIndex: number;
    serviceSource?: { templatePath: string; documentIndex: number };
    evidenceLevel: 'static_tool';
  }[] = [];

  for (const configuration of input.configurations) {
    if (
      !configuration ||
      !pathValid(configuration.templatePath) ||
      !Number.isSafeInteger(configuration.documentIndex) ||
      configuration.documentIndex < 0 ||
      !['ValidatingWebhookConfiguration', 'MutatingWebhookConfiguration'].includes(
        configuration.kind,
      ) ||
      !Array.isArray(configuration.webhooks) ||
      configuration.webhooks.length > LIMIT
    )
      throw new Error('invalid normalized input');
    const key = sourceKey(configuration.templatePath, configuration.documentIndex);
    const resource = configurations.get(key);
    if (
      !resource ||
      resource.kind !== configuration.kind ||
      resource.apiVersion !== 'admissionregistration.k8s.io/v1' ||
      seen.has(key)
    )
      throw new Error('invalid normalized input');
    seen.add(key);

    configuration.webhooks.forEach((webhook: WebhookTarget, webhookIndex: number) => {
      if (!webhook || typeof webhook !== 'object' || Array.isArray(webhook))
        throw new Error('invalid normalized input');
      if ('url' in webhook) {
        if (
          Object.keys(webhook).length !== 1 ||
          typeof webhook.url !== 'string' ||
          webhook.url.length > 2048
        )
          throw new Error('invalid normalized input');
        return;
      }
      if (
        Object.keys(webhook).length !== 1 ||
        !webhook.service ||
        typeof webhook.service !== 'object' ||
        Array.isArray(webhook.service) ||
        Object.keys(webhook.service).some((field) => field !== 'name' && field !== 'namespace') ||
        !identifier(webhook.service.name) ||
        (webhook.service.namespace !== undefined && !identifier(webhook.service.namespace))
      )
        throw new Error('invalid normalized input');
      const name = webhook.service.name;
      const namespace = webhook.service.namespace ?? input.effectiveNamespace;
      const candidates = services.get(serviceKey(namespace, name)) ?? [];
      let code: (typeof diagnostics)[number]['code'];
      let serviceSource: (typeof diagnostics)[number]['serviceSource'];
      if (input.inventory.completeness !== 'complete') code = 'webhook-service-unresolved';
      else if (candidates.length > 1) code = 'webhook-service-ambiguous';
      else if (candidates.length === 1) {
        code = 'webhook-service-rendered';
        serviceSource = {
          templatePath: candidates[0]!.source.templatePath,
          documentIndex: candidates[0]!.source.documentIndex,
        };
      } else if (external.has(serviceKey(namespace, name))) code = 'webhook-service-external';
      else
        code =
          input.externalServices === undefined
            ? 'webhook-service-unresolved'
            : 'webhook-service-absent';
      diagnostics.push({
        code,
        chart: input.inventory.chart,
        configuration: { kind: configuration.kind, name: resource.name },
        service: { name, namespace },
        templatePath: configuration.templatePath,
        documentIndex: configuration.documentIndex,
        webhookIndex,
        ...(serviceSource ? { serviceSource } : {}),
        evidenceLevel: 'static_tool',
      });
    });
  }
  if (diagnostics.length > LIMIT) throw new Error('invalid normalized input');
  return { diagnostics, evidenceCeiling: 'static_tool' as const };
}
