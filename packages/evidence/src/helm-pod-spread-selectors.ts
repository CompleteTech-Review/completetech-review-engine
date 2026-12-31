import { projectHelmRenderInventory } from './helm-render-inventory.js';

type InventoryInput = Parameters<typeof projectHelmRenderInventory>[0];
type Resource = ReturnType<typeof projectHelmRenderInventory>['resources'][number];
type WorkloadKind = 'Deployment' | 'DaemonSet' | 'StatefulSet';

export interface HelmPodSpreadConstraint {
  readonly topologyKey?: unknown;
  readonly labelSelector?: unknown;
}

export interface HelmPodSpreadWorkload {
  readonly apiVersion: string;
  readonly kind: WorkloadKind;
  readonly name: string;
  readonly namespace?: string;
  readonly source: { readonly templatePath: string; readonly documentIndex: number };
  readonly templateLabels: Readonly<Record<string, string>>;
  readonly constraints: readonly HelmPodSpreadConstraint[];
}

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const workloadKinds = new Set<WorkloadKind>(['Deployment', 'DaemonSet', 'StatefulSet']);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const resourceId = (r: Pick<Resource, 'apiVersion' | 'kind' | 'name' | 'namespace'>) =>
  JSON.stringify([r.apiVersion, r.kind, r.name, r.namespace ?? null]);
const sourceId = (s: { templatePath: string; documentIndex: number }) =>
  JSON.stringify([s.templatePath, s.documentIndex]);

function labels(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid normalized input');
  const entries = Object.entries(value);
  if (
    entries.length > LIMIT ||
    entries.some(([k, v]) => !identifier(k) || typeof v !== 'string' || v.length > 256)
  )
    throw new Error('invalid normalized input');
  return Object.fromEntries(entries) as Record<string, string>;
}

type SelectorResult = 'match' | 'conflict' | 'inconclusive';
function matches(selector: unknown, podLabels: Record<string, string>): SelectorResult {
  if (!selector || typeof selector !== 'object' || Array.isArray(selector)) return 'inconclusive';
  const s = selector as { matchLabels?: unknown; matchExpressions?: unknown };
  let result: SelectorResult = 'match';
  let count = 0;
  if (s.matchLabels !== undefined) {
    const required = labels(s.matchLabels);
    count += Object.keys(required).length;
    if (Object.entries(required).some(([key, value]) => podLabels[key] !== value))
      result = 'conflict';
  }
  if (s.matchExpressions !== undefined) {
    if (!Array.isArray(s.matchExpressions) || s.matchExpressions.length > LIMIT)
      throw new Error('invalid normalized input');
    count += s.matchExpressions.length;
    for (const raw of s.matchExpressions) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        throw new Error('invalid normalized input');
      const e = raw as { key?: unknown; operator?: unknown; values?: unknown };
      if (!identifier(e.key) || typeof e.operator !== 'string')
        throw new Error('invalid normalized input');
      const exists = Object.hasOwn(podLabels, e.key);
      if (e.operator === 'In' || e.operator === 'NotIn') {
        if (
          !Array.isArray(e.values) ||
          e.values.length === 0 ||
          e.values.length > LIMIT ||
          e.values.some((v) => typeof v !== 'string')
        )
          throw new Error('invalid normalized input');
        const has = exists && (e.values as string[]).includes(podLabels[e.key]!);
        if ((e.operator === 'In' && !has) || (e.operator === 'NotIn' && has)) result = 'conflict';
      } else if (e.operator === 'Exists' || e.operator === 'DoesNotExist') {
        if (e.values !== undefined && (!Array.isArray(e.values) || e.values.length !== 0))
          throw new Error('invalid normalized input');
        if ((e.operator === 'Exists' && !exists) || (e.operator === 'DoesNotExist' && exists))
          result = 'conflict';
      } else return 'inconclusive';
    }
  }
  return count === 0 ? 'inconclusive' : result;
}

/** Finds rendered topology spread selectors that exclude their declaring workload's own pods. */
export function findHelmPodSpreadSelectorConflicts(input: {
  readonly render: InventoryInput;
  readonly workloads: readonly HelmPodSpreadWorkload[];
}) {
  const inventory = projectHelmRenderInventory(input.render);
  if (!Array.isArray(input.workloads) || input.workloads.length > LIMIT)
    throw new Error('invalid normalized input');
  const empty = (completeness: 'incomplete' | 'failed') => ({
    chart: inventory.chart,
    renderRevision: inventory.renderRevision,
    completeness,
    status: 'inconclusive' as const,
    conflicts: [],
    unassessed: [],
    diagnostics: [{ code: 'render-unavailable' as const, evidenceLevel: 'static_tool' as const }],
    validationDiagnostics: inventory.diagnostics,
    evidenceCeiling: 'static_tool' as const,
  });
  if (inventory.completeness !== 'complete') return empty(inventory.completeness);

  const projected = new Map<string, Resource>();
  for (const resource of inventory.resources) {
    const id = JSON.stringify([
      resourceId(resource),
      sourceId({
        templatePath: resource.source.templatePath,
        documentIndex: resource.source.documentIndex,
      }),
    ]);
    if (projected.has(id)) throw new Error('invalid normalized input');
    projected.set(id, resource);
  }
  const seen = new Set<string>();
  const conflicts: Record<string, unknown>[] = [];
  const unassessed: Record<string, unknown>[] = [];
  const workloads = input.workloads as readonly HelmPodSpreadWorkload[];
  for (const workload of workloads) {
    if (
      !workload ||
      !identifier(workload.apiVersion) ||
      !workloadKinds.has(workload.kind) ||
      !identifier(workload.name) ||
      (workload.namespace !== undefined && !identifier(workload.namespace)) ||
      !workload.source ||
      !pathValid(workload.source.templatePath) ||
      !Number.isSafeInteger(workload.source.documentIndex) ||
      workload.source.documentIndex < 0 ||
      !Array.isArray(workload.constraints) ||
      workload.constraints.length > LIMIT
    )
      throw new Error('invalid normalized input');
    const id = JSON.stringify([resourceId(workload), sourceId(workload.source)]);
    const resource = projected.get(id);
    if (!resource || seen.has(id)) throw new Error('invalid normalized input');
    seen.add(id);
    const podLabels = labels(workload.templateLabels);
    const constraints = workload.constraints as readonly HelmPodSpreadConstraint[];
    constraints.forEach((constraint, constraintIndex) => {
      if (!constraint || !identifier(constraint.topologyKey))
        throw new Error('invalid normalized input');
      const outcome = matches(constraint.labelSelector, podLabels);
      const base = {
        workload: {
          apiVersion: resource.apiVersion,
          kind: resource.kind,
          name: resource.name,
          ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
        },
        templatePath: resource.source.templatePath,
        documentIndex: resource.source.documentIndex,
        constraintIndex,
        topologyKey: constraint.topologyKey,
        evidenceLevel: 'static_tool' as const,
      };
      if (outcome === 'conflict') conflicts.push({ code: 'pod-spread-selector-mismatch', ...base });
      else if (outcome === 'inconclusive')
        unassessed.push({ code: 'selector-inconclusive', ...base });
    });
  }
  const order = (a: Record<string, unknown>, b: Record<string, unknown>) => {
    const aw = a.workload as Record<string, string>;
    const bw = b.workload as Record<string, string>;
    return (
      compare(aw.apiVersion!, bw.apiVersion!) ||
      compare(aw.kind!, bw.kind!) ||
      compare(aw.namespace ?? '', bw.namespace ?? '') ||
      compare(aw.name!, bw.name!) ||
      compare(a.templatePath as string, b.templatePath as string) ||
      (a.documentIndex as number) - (b.documentIndex as number) ||
      (a.constraintIndex as number) - (b.constraintIndex as number) ||
      compare(a.topologyKey as string, b.topologyKey as string)
    );
  };
  conflicts.sort(order);
  unassessed.sort(order);
  return {
    chart: inventory.chart,
    renderRevision: inventory.renderRevision,
    completeness: inventory.completeness,
    status: 'complete' as const,
    conflicts,
    unassessed,
    diagnostics: [],
    validationDiagnostics: inventory.diagnostics,
    evidenceCeiling: 'static_tool' as const,
  };
}
