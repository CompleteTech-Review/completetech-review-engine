import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type Inventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = Inventory['resources'][number];
type Amount = number | string;

export interface HelmDaemonSetRolloutRecord {
  readonly renderRevision: string;
  readonly apiVersion: string;
  readonly kind: 'DaemonSet';
  readonly name: string;
  readonly namespace?: string;
  readonly desiredNodes?: number;
  readonly updateStrategy: {
    readonly type?: 'RollingUpdate' | 'OnDelete';
    readonly rollingUpdate?: {
      readonly maxSurge?: Amount;
      readonly maxUnavailable?: Amount;
    };
  };
}

type Reason =
  'on-delete-strategy' | 'desired-node-count-unavailable' | 'workload-record-unavailable';
const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const key = (value: Pick<Resource, 'apiVersion' | 'kind' | 'name' | 'namespace'>) =>
  JSON.stringify([value.apiVersion, value.kind, value.name, value.namespace ?? null]);

function amount(value: unknown, fallback: number): { value: number; percent: boolean } {
  if (value === undefined) return { value: fallback, percent: false };
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
    return { value, percent: false };
  if (typeof value === 'string' && /^(?:0|[1-9][0-9]?|100)%$/.test(value))
    return { value: Number(value.slice(0, -1)), percent: true };
  throw new Error('invalid normalized input');
}

function effective(input: { value: number; percent: boolean }, desiredNodes: number): number {
  return input.percent ? Math.ceil((input.value * desiredNodes) / 100) : input.value;
}

/** Reports only rendered DaemonSets whose configured rolling update has no progress allowance. */
export function assessHelmDaemonSetRolloutProgress(input: {
  readonly inventory: Inventory;
  readonly workloads: readonly HelmDaemonSetRolloutRecord[];
}) {
  if (
    !input?.inventory ||
    !Array.isArray(input.inventory.resources) ||
    input.inventory.resources.length > LIMIT ||
    !Array.isArray(input.workloads) ||
    input.workloads.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const resources = new Map<string, Resource>();
  for (const resource of input.inventory.resources) {
    const id = key(resource);
    if (resources.has(id)) throw new Error('invalid normalized input');
    resources.set(id, resource);
  }
  const records = new Map<string, HelmDaemonSetRolloutRecord>();
  for (const workload of input.workloads) {
    if (
      !workload ||
      !identifier(workload.renderRevision) ||
      workload.renderRevision !== input.inventory.renderRevision ||
      !identifier(workload.apiVersion) ||
      workload.kind !== 'DaemonSet' ||
      !identifier(workload.name) ||
      (workload.namespace !== undefined && !identifier(workload.namespace)) ||
      (workload.desiredNodes !== undefined &&
        (!Number.isSafeInteger(workload.desiredNodes) || workload.desiredNodes <= 0)) ||
      !workload.updateStrategy ||
      (workload.updateStrategy.type !== undefined &&
        !['RollingUpdate', 'OnDelete'].includes(workload.updateStrategy.type)) ||
      (workload.updateStrategy.rollingUpdate !== undefined &&
        (!workload.updateStrategy.rollingUpdate ||
          typeof workload.updateStrategy.rollingUpdate !== 'object' ||
          Array.isArray(workload.updateStrategy.rollingUpdate) ||
          Object.keys(workload.updateStrategy.rollingUpdate).some(
            (field) => field !== 'maxSurge' && field !== 'maxUnavailable',
          )))
    )
      throw new Error('invalid normalized input');
    const id = key(workload);
    if (!resources.has(id) || records.has(id)) throw new Error('invalid normalized input');
    records.set(id, workload);
  }

  const findings: Array<{
    readonly code: 'zero-rollout-progress-allowance';
    readonly apiVersion: string;
    readonly kind: 'DaemonSet';
    readonly name: string;
    readonly namespace?: string;
    readonly source: Resource['source'];
    readonly evidenceLevel: 'static_tool';
  }> = [];
  const unassessed: Array<{
    readonly code: Reason;
    readonly apiVersion: string;
    readonly kind: 'DaemonSet';
    readonly name: string;
    readonly namespace?: string;
    readonly source: Resource['source'];
    readonly evidenceLevel: 'static_tool';
  }> = [];
  const addUnassessed = (resource: Resource, code: Reason) =>
    unassessed.push({
      code,
      apiVersion: resource.apiVersion,
      kind: 'DaemonSet',
      name: resource.name,
      ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
      source: resource.source,
      evidenceLevel: 'static_tool',
    });

  if (input.inventory.completeness !== 'complete') {
    return {
      findings: [],
      unassessed: [],
      diagnostics: [{ code: 'render-unavailable' as const, evidenceLevel: 'static_tool' as const }],
      evidenceCeiling: 'static_tool' as const,
    };
  }

  for (const resource of resources.values()) {
    if (resource.kind !== 'DaemonSet') continue;
    const workload = records.get(key(resource));
    if (!workload) {
      addUnassessed(resource, 'workload-record-unavailable');
      continue;
    }
    if (workload.updateStrategy.type === 'OnDelete') {
      addUnassessed(resource, 'on-delete-strategy');
      continue;
    }
    const rollingUpdate = workload.updateStrategy.rollingUpdate;
    const surge = amount(rollingUpdate?.maxSurge, 0);
    const unavailable = amount(rollingUpdate?.maxUnavailable, 1);
    if ((surge.percent || unavailable.percent) && workload.desiredNodes === undefined) {
      addUnassessed(resource, 'desired-node-count-unavailable');
      continue;
    }
    const nodes = workload.desiredNodes ?? 1;
    if (effective(surge, nodes) !== 0 || effective(unavailable, nodes) !== 0) continue;
    findings.push({
      code: 'zero-rollout-progress-allowance',
      apiVersion: resource.apiVersion,
      kind: 'DaemonSet',
      name: resource.name,
      ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
      source: resource.source,
      evidenceLevel: 'static_tool',
    });
  }
  return {
    findings,
    unassessed,
    diagnostics: [],
    evidenceCeiling: 'static_tool' as const,
  };
}
