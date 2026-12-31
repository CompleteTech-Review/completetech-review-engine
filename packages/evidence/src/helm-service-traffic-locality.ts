import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type Inventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = Inventory['resources'][number];
type SourceRef = { readonly templatePath: string; readonly documentIndex: number };
type Placement = SourceRef & {
  readonly namespace?: string;
  readonly allowedNodes?: readonly string[];
};
const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const labelKey = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 253 &&
  /^[A-Za-z0-9](?:[A-Za-z0-9_.:/-]*[A-Za-z0-9])?$/.test(value);
const labelValue = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 63 &&
  (value === '' || /^[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?$/.test(value));
const sourceKey = (source: SourceRef) =>
  JSON.stringify([source.templatePath, source.documentIndex]);
const identity = (resource: Resource, effectiveNamespace: string) => ({
  apiVersion: resource.apiVersion,
  kind: resource.kind,
  name: resource.name,
  namespace: resource.namespace ?? effectiveNamespace,
});
const namespaceOf = (resource: Resource, effectiveNamespace: string) =>
  resource.namespace ?? effectiveNamespace;
const isWorkload = (resource: Resource) =>
  resource.apiVersion === 'apps/v1' &&
  ['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet'].includes(resource.kind);
const labelsValid = (labels: unknown): labels is Readonly<Record<string, string>> =>
  Boolean(
    labels &&
    typeof labels === 'object' &&
    !Array.isArray(labels) &&
    Object.entries(labels).length <= LIMIT &&
    Object.entries(labels).every(([key, value]) => labelKey(key) && labelValue(value)),
  );
const matches = (
  selector: Readonly<Record<string, string>>,
  labels: Readonly<Record<string, string>>,
) =>
  Object.keys(selector).length > 0 &&
  Object.entries(selector).every(([key, value]) => labels[key] === value);
const intersects = (left: ReadonlySet<string>, right: ReadonlySet<string>) =>
  left.size <= right.size
    ? [...left].some((node) => right.has(node))
    : [...right].some((node) => left.has(node));

/** Reports only provable same-namespace Local Service placement conflicts from bounded offline inputs. */
export function inspectHelmServiceTrafficLocality(input: {
  readonly inventory: Inventory;
  readonly effectiveNamespace: string;
  readonly services: readonly (SourceRef & {
    readonly selector: Readonly<Record<string, string>>;
    readonly internalTrafficPolicy: 'Local' | 'Cluster';
  })[];
  readonly workloads: readonly (Placement & {
    readonly labels: Readonly<Record<string, string>>;
  })[];
  readonly clients: readonly Placement[];
}) {
  if (
    !input ||
    !input.inventory ||
    !identifier(input.effectiveNamespace) ||
    !Array.isArray(input.inventory.resources) ||
    input.inventory.resources.length > LIMIT ||
    !Array.isArray(input.services) ||
    input.services.length > LIMIT ||
    !Array.isArray(input.workloads) ||
    input.workloads.length > LIMIT ||
    !Array.isArray(input.clients) ||
    input.clients.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const bySource = new Map<string, Resource>();
  for (const resource of input.inventory.resources) {
    const key = sourceKey(resource.source);
    if (bySource.has(key)) throw new Error('invalid normalized input');
    bySource.set(key, resource);
  }
  const validateRef = (ref: SourceRef, expected: (resource: Resource) => boolean) => {
    if (
      !ref ||
      typeof ref.templatePath !== 'string' ||
      ref.templatePath.length > 512 ||
      !Number.isSafeInteger(ref.documentIndex) ||
      ref.documentIndex < 0
    )
      throw new Error('invalid normalized input');
    const resource = bySource.get(sourceKey(ref));
    if (!resource || !expected(resource)) throw new Error('invalid normalized input');
    return resource;
  };
  const serviceSources = new Set<string>();
  const services = input.services.map((service) => {
    const resource = validateRef(
      service,
      (candidate) => candidate.apiVersion === 'v1' && candidate.kind === 'Service',
    );
    const key = sourceKey(service);
    if (
      serviceSources.has(key) ||
      !labelsValid(service.selector) ||
      !['Local', 'Cluster'].includes(service.internalTrafficPolicy)
    )
      throw new Error('invalid normalized input');
    serviceSources.add(key);
    return { service, resource, namespace: namespaceOf(resource, input.effectiveNamespace) };
  });
  const workloadSources = new Set<string>();
  const workloads = input.workloads.map((workload) => {
    const resource = validateRef(workload, isWorkload);
    const key = sourceKey(workload);
    if (
      workloadSources.has(key) ||
      !labelsValid(workload.labels) ||
      !validPlacement(workload, namespaceOf(resource, input.effectiveNamespace))
    )
      throw new Error('invalid normalized input');
    workloadSources.add(key);
    return {
      workload,
      resource,
      namespace: namespaceOf(resource, input.effectiveNamespace),
      nodeSet: workload.allowedNodes ? new Set<string>(workload.allowedNodes) : undefined,
    };
  });
  const clientSources = new Set<string>();
  const clients = input.clients.map((client) => {
    const resource = validateRef(client, isWorkload);
    const key = sourceKey(client);
    if (
      clientSources.has(key) ||
      !validPlacement(client, namespaceOf(resource, input.effectiveNamespace))
    )
      throw new Error('invalid normalized input');
    clientSources.add(key);
    return {
      client,
      resource,
      namespace: namespaceOf(resource, input.effectiveNamespace),
      nodeSet: client.allowedNodes ? new Set<string>(client.allowedNodes) : undefined,
    };
  });

  const findings = [];
  let comparisons = 0;
  if (input.inventory.completeness === 'complete') {
    for (const { service, resource: serviceResource, namespace } of services) {
      if (service.internalTrafficPolicy !== 'Local' || Object.keys(service.selector).length === 0)
        continue;
      const selected = workloads.filter(
        (entry) =>
          entry.namespace === namespace && matches(service.selector, entry.workload.labels),
      );
      for (const client of clients) {
        if (client.namespace !== namespace || !client.nodeSet) continue;
        for (const target of selected) {
          if (!target.nodeSet) continue;
          comparisons += 1;
          if (comparisons > 100000) throw new Error('invalid normalized input');
          if (intersects(client.nodeSet, target.nodeSet)) continue;
          findings.push({
            code: 'service-local-endpoint-placement-conflict' as const,
            service: identity(serviceResource, input.effectiveNamespace),
            workload: identity(target.resource, input.effectiveNamespace),
            client: identity(client.resource, input.effectiveNamespace),
            serviceSource: {
              templatePath: service.templatePath,
              documentIndex: service.documentIndex,
            },
            workloadSource: {
              templatePath: target.workload.templatePath,
              documentIndex: target.workload.documentIndex,
            },
            clientSource: {
              templatePath: client.client.templatePath,
              documentIndex: client.client.documentIndex,
            },
            intersection: [] as string[],
            evidenceLevel: 'static_tool' as const,
          });
        }
      }
    }
  }
  findings.sort((a, b) => {
    const left = JSON.stringify([a.serviceSource, a.clientSource, a.workloadSource]);
    const right = JSON.stringify([b.serviceSource, b.clientSource, b.workloadSource]);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return {
    schemaVersion: 'helm-service-traffic-locality/v1' as const,
    chart: input.inventory.chart,
    renderRevision: input.inventory.renderRevision,
    findings,
    evidenceLevel: 'static_tool' as const,
  };
}

function validPlacement(placement: Placement, namespace: string) {
  return (
    (placement.namespace === undefined || placement.namespace === namespace) &&
    (placement.allowedNodes === undefined ||
      (Array.isArray(placement.allowedNodes) &&
        placement.allowedNodes.length > 0 &&
        placement.allowedNodes.length <= LIMIT &&
        placement.allowedNodes.every(identifier) &&
        new Set(placement.allowedNodes).size === placement.allowedNodes.length))
  );
}
