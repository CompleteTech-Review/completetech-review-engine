import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = HelmRenderInventory['resources'][number];

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const key = (namespace: string, name: string) => JSON.stringify([namespace, name]);
/** Reviews explicit pod serviceAccountName references using only normalized render evidence. */
export function reviewHelmServiceAccountLinks(input: {
  readonly inventory: HelmRenderInventory;
  readonly effectiveNamespace: string;
  /** Normalized references extracted from rendered workload pod templates. */
  readonly workloads: readonly {
    readonly templatePath: string;
    readonly documentIndex: number;
    readonly serviceAccountName?: string;
  }[];
  readonly externalAccounts?: readonly { readonly name: string; readonly namespace: string }[];
}) {
  if (
    !input ||
    !input.inventory ||
    !identifier(input.effectiveNamespace) ||
    !Array.isArray(input.workloads) ||
    input.workloads.length > 10000 ||
    !Array.isArray(input.inventory.resources) ||
    input.inventory.resources.length > 10000 ||
    (input.externalAccounts !== undefined &&
      (!Array.isArray(input.externalAccounts) || input.externalAccounts.length > 10000))
  )
    throw new Error('invalid normalized input');

  const accounts = new Set<string>();
  const resources = new Set<string>();
  for (const resource of input.inventory.resources) {
    const identity = JSON.stringify([
      resource.apiVersion,
      resource.kind,
      resource.name,
      resource.namespace ?? null,
    ]);
    if (resources.has(identity)) throw new Error('invalid normalized input');
    resources.add(identity);
    if (resource.apiVersion === 'v1' && resource.kind === 'ServiceAccount') {
      accounts.add(key(resource.namespace ?? input.effectiveNamespace, resource.name));
    }
  }

  const external = new Set<string>();
  for (const account of input.externalAccounts ?? []) {
    if (!account || !identifier(account.name) || !identifier(account.namespace))
      throw new Error('invalid normalized input');
    const identity = key(account.namespace, account.name);
    if (external.has(identity)) throw new Error('invalid normalized input');
    external.add(identity);
  }

  const bySource = new Map(
    input.inventory.resources.map((resource) => [
      JSON.stringify([resource.source.templatePath, resource.source.documentIndex]),
      resource,
    ]),
  );
  const seenWorkloads = new Set<string>();
  const links = [];
  for (const reference of input.workloads) {
    if (
      !reference ||
      typeof reference.templatePath !== 'string' ||
      !Number.isSafeInteger(reference.documentIndex) ||
      reference.documentIndex < 0
    )
      throw new Error('invalid normalized input');
    const sourceKey = JSON.stringify([reference.templatePath, reference.documentIndex]);
    const workload = bySource.get(sourceKey);
    if (!workload || !isPodWorkload(workload) || seenWorkloads.has(sourceKey))
      throw new Error('invalid normalized input');
    seenWorkloads.add(sourceKey);
    if (reference.serviceAccountName === undefined) continue;
    const name = reference.serviceAccountName;
    if (!identifier(name)) throw new Error('invalid normalized input');
    const namespace = workload.namespace ?? input.effectiveNamespace;
    let status: 'rendered' | 'external' | 'absent' | 'unresolved';
    if (input.inventory.completeness !== 'complete') status = 'unresolved';
    else if (accounts.has(key(namespace, name))) status = 'rendered';
    else if (external.has(key(namespace, name))) status = 'external';
    else status = input.externalAccounts === undefined ? 'unresolved' : 'absent';
    links.push({
      code: `service-account-${status}` as const,
      chart: input.inventory.chart,
      workload: {
        apiVersion: workload.apiVersion,
        kind: workload.kind,
        name: workload.name,
        namespace,
      },
      serviceAccount: { name, namespace },
      templatePath: workload.source.templatePath,
      documentIndex: workload.source.documentIndex,
      evidenceLevel: 'static_tool' as const,
    });
  }

  return { diagnostics: links, evidenceCeiling: 'static_tool' as const };
}

function isPodWorkload(resource: Resource): boolean {
  return (
    (resource.apiVersion === 'apps/v1' &&
      ['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet'].includes(resource.kind)) ||
    (resource.apiVersion === 'batch/v1' && resource.kind === 'CronJob')
  );
}
