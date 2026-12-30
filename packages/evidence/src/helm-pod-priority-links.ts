import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = HelmRenderInventory['resources'][number];

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const sourceKey = (path: string, index: number) => JSON.stringify([path, index]);
const resourceKey = (resource: Resource) =>
  JSON.stringify([resource.apiVersion, resource.kind, resource.name, resource.namespace ?? null]);

/** Reviews explicit pod priorityClassName references using normalized render evidence. */
export function reviewHelmPodPriorityLinks(input: {
  readonly inventory: HelmRenderInventory;
  /** Normalized references extracted from rendered workload pod templates. */
  readonly workloads: readonly {
    readonly templatePath: string;
    readonly documentIndex: number;
    readonly priorityClassName?: string;
  }[];
  /** Independently supplied cluster scoped class identities, including built-ins. */
  readonly externalClasses?: readonly { readonly name: string }[];
  /** True only when externalClasses covers all classes in the target cluster. */
  readonly externalInventoryComplete?: boolean;
}) {
  if (
    !input ||
    !input.inventory ||
    !Array.isArray(input.workloads) ||
    input.workloads.length > LIMIT ||
    !Array.isArray(input.inventory.resources) ||
    input.inventory.resources.length > LIMIT ||
    (input.externalClasses !== undefined &&
      (!Array.isArray(input.externalClasses) || input.externalClasses.length > LIMIT)) ||
    (input.externalInventoryComplete !== undefined &&
      typeof input.externalInventoryComplete !== 'boolean')
  )
    throw new Error('invalid normalized input');

  const resources = new Set<string>();
  const renderedClasses = new Set<string>();
  for (const resource of input.inventory.resources) {
    const identity = resourceKey(resource);
    if (resources.has(identity)) throw new Error('invalid normalized input');
    resources.add(identity);
    if (resource.kind === 'PriorityClass' && resource.apiVersion === 'scheduling.k8s.io/v1') {
      if (resource.namespace !== undefined || !identifier(resource.name))
        throw new Error('invalid normalized input');
      if (renderedClasses.has(resource.name)) throw new Error('invalid normalized input');
      renderedClasses.add(resource.name);
    }
  }

  const externalClasses = new Set<string>();
  for (const item of input.externalClasses ?? []) {
    if (!item || !identifier(item.name) || externalClasses.has(item.name))
      throw new Error('invalid normalized input');
    externalClasses.add(item.name);
  }

  const bySource = new Map(
    input.inventory.resources.map((resource) => [
      sourceKey(resource.source.templatePath, resource.source.documentIndex),
      resource,
    ]),
  );
  const seen = new Set<string>();
  const diagnostics = [];
  for (const reference of input.workloads) {
    if (
      !reference ||
      typeof reference.templatePath !== 'string' ||
      !Number.isSafeInteger(reference.documentIndex) ||
      reference.documentIndex < 0
    )
      throw new Error('invalid normalized input');
    const key = sourceKey(reference.templatePath, reference.documentIndex);
    const workload = bySource.get(key);
    if (!workload || !isPodWorkload(workload) || seen.has(key))
      throw new Error('invalid normalized input');
    seen.add(key);
    if (reference.priorityClassName === undefined) continue;
    if (!identifier(reference.priorityClassName)) throw new Error('invalid normalized input');

    const name = reference.priorityClassName;
    let status: 'rendered' | 'external' | 'absent' | 'unresolved';
    if (renderedClasses.has(name)) status = 'rendered';
    else if (externalClasses.has(name)) status = 'external';
    else if (
      input.inventory.completeness === 'complete' &&
      input.externalInventoryComplete === true
    )
      status = 'absent';
    else status = 'unresolved';
    diagnostics.push({
      code: `priority-class-${status}` as const,
      chart: input.inventory.chart,
      workload: {
        apiVersion: workload.apiVersion,
        kind: workload.kind,
        name: workload.name,
        ...(workload.namespace === undefined ? {} : { namespace: workload.namespace }),
      },
      priorityClass: { name },
      templatePath: workload.source.templatePath,
      documentIndex: workload.source.documentIndex,
      evidenceLevel: 'static_tool' as const,
    });
  }

  diagnostics.sort(
    (left, right) =>
      (left.templatePath < right.templatePath
        ? -1
        : left.templatePath > right.templatePath
          ? 1
          : 0) || left.documentIndex - right.documentIndex,
  );
  return { diagnostics, evidenceCeiling: 'static_tool' as const };
}

function isPodWorkload(resource: Resource): boolean {
  return (
    (resource.apiVersion === 'apps/v1' &&
      ['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet'].includes(resource.kind)) ||
    (resource.apiVersion === 'batch/v1' && resource.kind === 'CronJob')
  );
}
