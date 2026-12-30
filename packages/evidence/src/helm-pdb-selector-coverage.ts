import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = HelmRenderInventory['resources'][number];

export interface HelmPdbResourceIdentity {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmPdbWorkloadTemplate {
  readonly resource: HelmPdbResourceIdentity;
  readonly podLabels: Readonly<Record<string, string>>;
}

export interface HelmPdbBudget {
  readonly resource: HelmPdbResourceIdentity;
  readonly apiVersion: string;
  readonly selector: {
    readonly matchLabels?: Readonly<Record<string, string>>;
    readonly matchExpressions?: readonly unknown[];
  };
}

export interface HelmPdbRenderRelationships {
  readonly inventory: HelmRenderInventory;
  readonly workloadsComplete: boolean;
  readonly workloads: readonly HelmPdbWorkloadTemplate[];
  readonly budgets: readonly HelmPdbBudget[];
}

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const identityKey = (resource: HelmPdbResourceIdentity) =>
  JSON.stringify([resource.apiVersion, resource.kind, resource.name, resource.namespace ?? null]);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const labelsValid = (labels: Readonly<Record<string, string>>) =>
  labels !== null &&
  typeof labels === 'object' &&
  !Array.isArray(labels) &&
  Object.keys(labels).length <= LIMIT &&
  Object.entries(labels).every(
    ([key, value]) => identifier(key) && typeof value === 'string' && value.length <= 256,
  );
const resourceValid = (resource: HelmPdbResourceIdentity) =>
  resource &&
  identifier(resource.apiVersion) &&
  identifier(resource.kind) &&
  identifier(resource.name) &&
  (resource.namespace === undefined || identifier(resource.namespace));

function validateRender(render: HelmPdbRenderRelationships): Map<string, Resource> | undefined {
  if (
    !render ||
    !render.inventory ||
    typeof render.workloadsComplete !== 'boolean' ||
    !Array.isArray(render.inventory.resources) ||
    render.inventory.resources.length > LIMIT ||
    !Array.isArray(render.workloads) ||
    render.workloads.length > LIMIT ||
    !Array.isArray(render.budgets) ||
    render.budgets.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const resources = new Map<string, Resource>();
  for (const resource of render.inventory.resources) {
    const id = identityKey(resource);
    if (resources.has(id)) return undefined;
    resources.set(id, resource);
  }
  let relationshipCount = 0;
  let labelCount = 0;
  const seen = new Set<string>();
  for (const workload of render.workloads) {
    if (!workload || !resourceValid(workload.resource) || !labelsValid(workload.podLabels))
      throw new Error('invalid normalized input');
    const id = identityKey(workload.resource);
    if (seen.has(id) || !resources.has(id)) return undefined;
    seen.add(id);
    relationshipCount += 1;
    labelCount += Object.keys(workload.podLabels).length;
  }
  seen.clear();
  for (const budget of render.budgets) {
    if (
      !budget ||
      !resourceValid(budget.resource) ||
      !identifier(budget.apiVersion) ||
      !budget.selector ||
      (budget.selector.matchLabels !== undefined && !labelsValid(budget.selector.matchLabels)) ||
      (budget.selector.matchExpressions !== undefined &&
        (!Array.isArray(budget.selector.matchExpressions) ||
          budget.selector.matchExpressions.length > LIMIT))
    )
      throw new Error('invalid normalized input');
    const id = identityKey(budget.resource);
    if (seen.has(id) || !resources.has(id)) return undefined;
    seen.add(id);
    relationshipCount += 1;
    labelCount += Object.keys(budget.selector.matchLabels ?? {}).length;
    if (relationshipCount > LIMIT || labelCount > LIMIT)
      throw new Error('invalid normalized input');
  }
  return resources;
}

const selectorMatches = (
  selector: Readonly<Record<string, string>>,
  labels: Readonly<Record<string, string>>,
) => Object.entries(selector).every(([key, value]) => labels[key] === value);

/** Compares normalized PDB to pod-template relationships from two offline Helm renders. */
export function compareHelmPdbSelectorCoverage(input: {
  readonly before: HelmPdbRenderRelationships;
  readonly after: HelmPdbRenderRelationships;
  readonly renderContext: { readonly before: string; readonly after: string };
}) {
  if (
    !input ||
    !input.before ||
    !input.after ||
    !input.renderContext ||
    !identifier(input.renderContext.before) ||
    !identifier(input.renderContext.after) ||
    input.before.inventory?.chart?.name !== input.after.inventory?.chart?.name
  )
    throw new Error('invalid normalized input');

  const inconclusive = (
    code:
      | 'render-unavailable'
      | 'workload-inventory-incomplete'
      | 'incomparable-render-context'
      | 'ambiguous-resource-identity',
  ) => ({
    regressions: [],
    diagnostics: [{ code, evidenceLevel: 'static_tool' as const }],
    evidenceCeiling: 'static_tool' as const,
  });
  if (input.renderContext.before !== input.renderContext.after)
    return inconclusive('incomparable-render-context');
  if (
    input.before.inventory.completeness !== 'complete' ||
    input.after.inventory.completeness !== 'complete'
  )
    return inconclusive('render-unavailable');
  if (!input.before.workloadsComplete || !input.after.workloadsComplete)
    return inconclusive('workload-inventory-incomplete');

  const beforeResources = validateRender(input.before);
  const afterResources = validateRender(input.after);
  if (!beforeResources || !afterResources) return inconclusive('ambiguous-resource-identity');

  const afterWorkloads = new Map(
    input.after.workloads.map((workload) => [identityKey(workload.resource), workload]),
  );
  const afterBudgets = new Map(
    input.after.budgets.map((budget) => [identityKey(budget.resource), budget]),
  );
  const regressions = [];

  for (const beforeBudget of input.before.budgets) {
    if (
      beforeBudget.apiVersion !== 'policy/v1' ||
      beforeBudget.resource.kind !== 'PodDisruptionBudget' ||
      !beforeBudget.selector.matchLabels ||
      Object.keys(beforeBudget.selector.matchLabels).length === 0 ||
      (beforeBudget.selector.matchExpressions?.length ?? 0) !== 0
    )
      continue;
    const id = identityKey(beforeBudget.resource);
    const afterBudget = afterBudgets.get(id);
    if (
      !afterBudget ||
      afterBudget.apiVersion !== 'policy/v1' ||
      afterBudget.resource.kind !== 'PodDisruptionBudget' ||
      !afterBudget.selector.matchLabels ||
      Object.keys(afterBudget.selector.matchLabels).length === 0 ||
      (afterBudget.selector.matchExpressions?.length ?? 0) !== 0
    )
      continue;

    const priorMatches = input.before.workloads.filter(
      (workload) =>
        workload.resource.namespace === beforeBudget.resource.namespace &&
        selectorMatches(beforeBudget.selector.matchLabels!, workload.podLabels),
    );
    if (!priorMatches.some((workload) => afterWorkloads.has(identityKey(workload.resource))))
      continue;

    const remaining = input.after.workloads.filter(
      (workload) =>
        workload.resource.namespace === afterBudget.resource.namespace &&
        selectorMatches(afterBudget.selector.matchLabels!, workload.podLabels),
    );
    if (remaining.length !== 0) continue;

    regressions.push({
      code: 'pdb-selector-matches-no-workloads' as const,
      beforeChart: input.before.inventory.chart,
      afterChart: input.after.inventory.chart,
      budget: {
        apiVersion: beforeBudget.resource.apiVersion,
        kind: beforeBudget.resource.kind,
        name: beforeBudget.resource.name,
        ...(beforeBudget.resource.namespace === undefined
          ? {}
          : { namespace: beforeBudget.resource.namespace }),
      },
      beforeSource: beforeResources.get(id)!.source,
      afterSource: afterResources.get(id)!.source,
      previouslyMatchedWorkloads: priorMatches
        .filter((workload) => afterWorkloads.has(identityKey(workload.resource)))
        .map((workload) => {
          const workloadId = identityKey(workload.resource);
          return {
            apiVersion: workload.resource.apiVersion,
            kind: workload.resource.kind,
            name: workload.resource.name,
            ...(workload.resource.namespace === undefined
              ? {}
              : { namespace: workload.resource.namespace }),
            beforeSource: beforeResources.get(workloadId)!.source,
            afterSource: afterResources.get(workloadId)!.source,
          };
        })
        .sort(
          (a, b) =>
            compare(a.kind, b.kind) ||
            compare(a.namespace ?? '', b.namespace ?? '') ||
            compare(a.name, b.name),
        ),
      evidenceLevel: 'static_tool' as const,
    });
  }
  regressions.sort(
    (a, b) =>
      compare(a.budget.namespace ?? '', b.budget.namespace ?? '') ||
      compare(a.budget.name, b.budget.name),
  );
  return { regressions, diagnostics: [], evidenceCeiling: 'static_tool' as const };
}
