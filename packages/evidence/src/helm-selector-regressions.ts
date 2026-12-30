import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = HelmRenderInventory['resources'][number];
type WorkloadKind = 'Deployment' | 'DaemonSet' | 'StatefulSet';
interface SelectorRegression {
  readonly code: 'selector-template-mismatch';
  readonly apiVersion: string;
  readonly kind: WorkloadKind;
  readonly name: string;
  readonly namespace?: string;
  readonly selectorKey: string;
  readonly source: Resource['source'];
  readonly evidenceLevel: 'static_tool';
}
interface UnassessedSelector {
  readonly code:
    'unsupported-selector-expression' | 'render-data-unavailable' | 'prior-render-data-unavailable';
  readonly apiVersion: string;
  readonly kind: WorkloadKind;
  readonly name: string;
  readonly namespace?: string;
  readonly source: Resource['source'];
  readonly evidenceLevel: 'static_tool';
}

export interface HelmWorkloadObservation {
  readonly apiVersion: string;
  readonly kind: WorkloadKind;
  readonly name: string;
  readonly namespace?: string;
  readonly selector: {
    readonly matchLabels: Readonly<Record<string, string>>;
    readonly matchExpressions?: readonly unknown[];
  };
  readonly templateLabels: Readonly<Record<string, string>>;
}

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const resourceKey = (resource: Pick<Resource, 'apiVersion' | 'kind' | 'name' | 'namespace'>) =>
  JSON.stringify([resource.apiVersion, resource.kind, resource.name, resource.namespace ?? null]);
const workloadKinds = new Set<WorkloadKind>(['Deployment', 'DaemonSet', 'StatefulSet']);

function readLabels(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid normalized input');
  const entries = Object.entries(value);
  if (entries.length > LIMIT) throw new Error('invalid normalized input');
  const result: Record<string, string> = {};
  for (const [key, labelValue] of entries) {
    if (!identifier(key) || typeof labelValue !== 'string' || labelValue.length > 256)
      throw new Error('invalid normalized input');
    result[key] = labelValue;
  }
  return result;
}

function assess(inventory: HelmRenderInventory, observations: readonly HelmWorkloadObservation[]) {
  if (!Array.isArray(observations) || observations.length > LIMIT)
    throw new Error('invalid normalized input');
  const resources = new Map<string, Resource>();
  for (const resource of inventory.resources) {
    const id = resourceKey(resource);
    if (resources.has(id)) throw new Error('invalid normalized input');
    resources.set(id, resource);
  }
  const seen = new Set<string>();
  const assessments = new Map<
    string,
    {
      resource: Resource;
      mismatchKeys: string[];
      reason?: 'unsupported-selector-expression' | 'render-data-unavailable';
    }
  >();
  for (const observation of observations) {
    if (
      !observation ||
      !identifier(observation.apiVersion) ||
      !workloadKinds.has(observation.kind) ||
      !identifier(observation.name) ||
      (observation.namespace !== undefined && !identifier(observation.namespace)) ||
      !observation.selector ||
      (observation.selector.matchExpressions !== undefined &&
        (!Array.isArray(observation.selector.matchExpressions) ||
          observation.selector.matchExpressions.length > LIMIT))
    )
      throw new Error('invalid normalized input');
    const id = resourceKey(observation);
    const resource = resources.get(id);
    if (!resource || !workloadKinds.has(resource.kind as WorkloadKind) || seen.has(id))
      throw new Error('invalid normalized input');
    seen.add(id);
    const selector = readLabels(observation.selector.matchLabels);
    const labels = readLabels(observation.templateLabels);
    const reason: 'unsupported-selector-expression' | undefined = observation.selector
      .matchExpressions?.length
      ? 'unsupported-selector-expression'
      : undefined;
    const mismatchKeys = reason
      ? []
      : Object.keys(selector)
          .filter((key) => labels[key] !== selector[key])
          .sort();
    assessments.set(id, { resource, mismatchKeys, ...(reason ? { reason } : {}) });
  }
  for (const resource of resources.values()) {
    if (workloadKinds.has(resource.kind as WorkloadKind) && !seen.has(resourceKey(resource))) {
      assessments.set(resourceKey(resource), {
        resource,
        mismatchKeys: [],
        reason: 'render-data-unavailable',
      });
    }
  }
  return assessments;
}

/** Reports newly broken workload self-selectors across complete, locally rendered inventories. */
export function compareHelmSelectorRegressions(input: {
  readonly before: HelmRenderInventory;
  readonly after: HelmRenderInventory;
  readonly beforeObservations: readonly HelmWorkloadObservation[];
  readonly afterObservations: readonly HelmWorkloadObservation[];
  readonly renderContext: { readonly before: string; readonly after: string };
}) {
  if (
    !input ||
    !input.before ||
    !input.after ||
    !input.renderContext ||
    !identifier(input.renderContext.before) ||
    !identifier(input.renderContext.after) ||
    input.before.chart?.name !== input.after.chart?.name ||
    !Array.isArray(input.before.resources) ||
    !Array.isArray(input.after.resources) ||
    input.before.resources.length > LIMIT ||
    input.after.resources.length > LIMIT
  )
    throw new Error('invalid normalized input');
  const empty = (diagnostic: 'incomparable-render-context' | 'render-unavailable') => ({
    regressions: [],
    unassessed: [],
    diagnostics: [{ code: diagnostic, evidenceLevel: 'static_tool' as const }],
    evidenceCeiling: 'static_tool' as const,
  });
  if (input.renderContext.before !== input.renderContext.after)
    return empty('incomparable-render-context');
  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete')
    return empty('render-unavailable');

  const before = assess(input.before, input.beforeObservations);
  const after = assess(input.after, input.afterObservations);
  const regressions: SelectorRegression[] = [];
  const unassessed: UnassessedSelector[] = [];
  for (const [id, current] of after) {
    if (current.reason) {
      unassessed.push({
        code: current.reason,
        ...identityFields(current.resource),
        source: current.resource.source,
        evidenceLevel: 'static_tool' as const,
      });
      continue;
    }
    const prior = before.get(id);
    if (prior?.reason) {
      unassessed.push({
        code: 'prior-render-data-unavailable',
        ...identityFields(current.resource),
        source: current.resource.source,
        evidenceLevel: 'static_tool' as const,
      });
      continue;
    }
    const priorMismatches = new Set(prior?.mismatchKeys ?? []);
    for (const key of current.mismatchKeys) {
      if (!priorMismatches.has(key))
        regressions.push({
          code: 'selector-template-mismatch',
          ...identityFields(current.resource),
          selectorKey: key,
          source: current.resource.source,
          evidenceLevel: 'static_tool' as const,
        });
    }
  }
  return { regressions, unassessed, diagnostics: [], evidenceCeiling: 'static_tool' as const };
}

function identityFields(resource: Resource) {
  return {
    apiVersion: resource.apiVersion,
    kind: resource.kind as WorkloadKind,
    name: resource.name,
    ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
  };
}
