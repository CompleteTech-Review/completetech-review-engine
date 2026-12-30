import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type Inventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = Inventory['resources'][number];
type SourceRef = { readonly templatePath: string; readonly documentIndex: number };
type ServiceInput = SourceRef & {
  readonly selector?: Readonly<Record<string, string>>;
  readonly type?: string;
  readonly externalName?: string;
};
type WorkloadInput = SourceRef & { readonly labels?: Readonly<Record<string, string>> };
type SideInput = {
  readonly inventory: Inventory;
  readonly services: readonly ServiceInput[];
  readonly workloads: readonly WorkloadInput[];
};

const LIMIT = 10000;
const LABEL_LIMIT = 1000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const sourceKey = (source: SourceRef) =>
  JSON.stringify([source.templatePath, source.documentIndex]);
const object = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value));
const isPodWorkload = (resource: Resource) =>
  (resource.apiVersion === 'apps/v1' &&
    ['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet'].includes(resource.kind)) ||
  (resource.apiVersion === 'batch/v1' && resource.kind === 'CronJob');

function validateLabels(value: unknown): value is Readonly<Record<string, string>> {
  return (
    object(value) &&
    Object.keys(value).length <= LABEL_LIMIT &&
    Object.entries(value).every(([key, label]) => identifier(key) && identifier(label))
  );
}

function prepare(side: SideInput, effectiveNamespace: string) {
  if (
    !side ||
    !side.inventory ||
    !Array.isArray(side.inventory.resources) ||
    side.inventory.resources.length > LIMIT ||
    !Array.isArray(side.services) ||
    side.services.length > LIMIT ||
    !Array.isArray(side.workloads) ||
    side.workloads.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const resources = new Map<string, Resource>();
  for (const resource of side.inventory.resources) {
    const key = sourceKey(resource.source);
    if (resources.has(key)) throw new Error('invalid normalized input');
    resources.set(key, resource);
  }

  const services = new Map<
    string,
    { resource: Resource; selector?: Readonly<Record<string, string>>; type?: string }
  >();
  for (const service of side.services) {
    if (
      !service ||
      typeof service.templatePath !== 'string' ||
      !Number.isSafeInteger(service.documentIndex) ||
      service.documentIndex < 0
    )
      throw new Error('invalid normalized input');
    const key = sourceKey(service);
    const resource = resources.get(key);
    if (
      !resource ||
      resource.apiVersion !== 'v1' ||
      resource.kind !== 'Service' ||
      services.has(key)
    )
      throw new Error('invalid normalized input');
    if (
      (service.type !== undefined && !identifier(service.type)) ||
      (service.externalName !== undefined && !identifier(service.externalName)) ||
      (service.selector !== undefined && !validateLabels(service.selector))
    )
      throw new Error('invalid normalized input');
    services.set(key, {
      resource,
      ...(service.selector === undefined ? {} : { selector: service.selector }),
      ...(service.type === undefined ? {} : { type: service.type }),
    });
  }

  const workloads = new Map<
    string,
    { resource: Resource; labels?: Readonly<Record<string, string>> }
  >();
  for (const workload of side.workloads) {
    if (
      !workload ||
      typeof workload.templatePath !== 'string' ||
      !Number.isSafeInteger(workload.documentIndex) ||
      workload.documentIndex < 0
    )
      throw new Error('invalid normalized input');
    const key = sourceKey(workload);
    const resource = resources.get(key);
    if (
      !resource ||
      !isPodWorkload(resource) ||
      workloads.has(key) ||
      (workload.labels !== undefined && !validateLabels(workload.labels))
    )
      throw new Error('invalid normalized input');
    workloads.set(key, {
      resource,
      ...(workload.labels === undefined ? {} : { labels: workload.labels }),
    });
  }

  // A declared workload inventory must account for every rendered pod workload.
  for (const [key, resource] of resources) {
    if (isPodWorkload(resource) && !workloads.has(key)) throw new Error('invalid normalized input');
  }

  return { services, workloads, completeness: side.inventory.completeness, effectiveNamespace };
}

function matches(
  selector: Readonly<Record<string, string>>,
  labels: Readonly<Record<string, string>>,
) {
  return Object.entries(selector).every(([key, value]) => labels[key] === value);
}

/** Reports a rendered Service selector transition only when its declared workloads lose every known match. */
export function compareHelmServiceSelectorOrphans(input: {
  readonly before: SideInput;
  readonly after: SideInput;
  readonly effectiveNamespace: string;
}) {
  if (!input || !identifier(input.effectiveNamespace)) throw new Error('invalid normalized input');
  const before = prepare(input.before, input.effectiveNamespace);
  const after = prepare(input.after, input.effectiveNamespace);
  const diagnostics: {
    code: 'service-selector-orphan-transition';
    service: { apiVersion: string; kind: 'Service'; name: string; namespace: string };
    templatePath: string;
    documentIndex: number;
    evidenceLevel: 'static_tool';
  }[] = [];

  for (const [key, prior] of before.services) {
    const current = after.services.get(key);
    if (
      !current ||
      !prior.selector ||
      !current.selector ||
      Object.keys(prior.selector).length === 0 ||
      Object.keys(current.selector).length === 0 ||
      prior.resource.name !== current.resource.name ||
      prior.resource.namespace !== current.resource.namespace ||
      (prior.type ?? 'ClusterIP') === 'ExternalName' ||
      (current.type ?? 'ClusterIP') === 'ExternalName' ||
      before.completeness !== 'complete' ||
      after.completeness !== 'complete'
    )
      continue;
    const namespace = prior.resource.namespace ?? input.effectiveNamespace;
    if (namespace !== (current.resource.namespace ?? input.effectiveNamespace)) continue;
    const priorWorkloads = [...before.workloads.values()].filter(
      ({ resource }) => (resource.namespace ?? input.effectiveNamespace) === namespace,
    );
    const currentWorkloads = [...after.workloads.values()].filter(
      ({ resource }) => (resource.namespace ?? input.effectiveNamespace) === namespace,
    );
    if (
      priorWorkloads.some((workload) => workload.labels === undefined) ||
      currentWorkloads.some((workload) => workload.labels === undefined)
    )
      continue;
    const hadMatch = priorWorkloads.some((workload) => matches(prior.selector!, workload.labels!));
    const hasMatch = currentWorkloads.some((workload) =>
      matches(current.selector!, workload.labels!),
    );
    if (hadMatch && !hasMatch) {
      diagnostics.push({
        code: 'service-selector-orphan-transition',
        service: { apiVersion: 'v1', kind: 'Service', name: prior.resource.name, namespace },
        templatePath: prior.resource.source.templatePath,
        documentIndex: prior.resource.source.documentIndex,
        evidenceLevel: 'static_tool',
      });
    }
  }
  diagnostics.sort(
    (a, b) =>
      a.service.namespace.localeCompare(b.service.namespace) ||
      a.service.name.localeCompare(b.service.name) ||
      a.templatePath.localeCompare(b.templatePath) ||
      a.documentIndex - b.documentIndex,
  );
  return { diagnostics, evidenceCeiling: 'static_tool' as const };
}
