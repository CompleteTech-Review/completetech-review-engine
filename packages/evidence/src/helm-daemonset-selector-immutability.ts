import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type Projection = ReturnType<typeof projectHelmRenderInventory>;
type Resource = Projection['resources'][number];

export interface HelmDaemonSetSelectorObservation {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly selector: {
    readonly matchLabels?: Readonly<Record<string, string>>;
    readonly matchExpressions?: readonly {
      readonly key: string;
      readonly operator: string;
      readonly values?: readonly string[];
    }[];
  };
}

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const identity = (resource: Pick<Resource, 'kind' | 'name' | 'namespace'>) =>
  JSON.stringify([resource.kind, resource.namespace ?? null, resource.name]);
const sourceKey = (path: string, index: number) => JSON.stringify([path, index]);

function canonicalSelector(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid normalized input');
  const selector = value as { matchLabels?: unknown; matchExpressions?: unknown };
  const labels: Record<string, string> = {};
  if (selector.matchLabels !== undefined) {
    if (
      !selector.matchLabels ||
      typeof selector.matchLabels !== 'object' ||
      Array.isArray(selector.matchLabels)
    )
      throw new Error('invalid normalized input');
    const entries = Object.entries(selector.matchLabels);
    if (
      entries.length > LIMIT ||
      entries.some(
        ([key, item]) => !identifier(key) || typeof item !== 'string' || item.length > 256,
      )
    )
      throw new Error('invalid normalized input');
    for (const [key, item] of entries.sort(([a], [b]) => compare(a, b))) labels[key] = item;
  }
  const expressions: { key: string; operator: string; values?: string[] }[] = [];
  if (selector.matchExpressions !== undefined) {
    if (!Array.isArray(selector.matchExpressions) || selector.matchExpressions.length > LIMIT)
      throw new Error('invalid normalized input');
    for (const expression of selector.matchExpressions) {
      if (!expression || typeof expression !== 'object' || Array.isArray(expression))
        throw new Error('invalid normalized input');
      const item = expression as { key?: unknown; operator?: unknown; values?: unknown };
      if (
        !identifier(item.key) ||
        !['In', 'NotIn', 'Exists', 'DoesNotExist'].includes(String(item.operator))
      )
        throw new Error('invalid normalized input');
      const requiresValues = item.operator === 'In' || item.operator === 'NotIn';
      if (requiresValues) {
        if (
          !Array.isArray(item.values) ||
          item.values.length === 0 ||
          item.values.length > LIMIT ||
          item.values.some((v) => typeof v !== 'string' || v.length > 256)
        )
          throw new Error('invalid normalized input');
        expressions.push({
          key: item.key,
          operator: item.operator as string,
          values: [...item.values].sort(compare),
        });
      } else {
        if (item.values !== undefined && (!Array.isArray(item.values) || item.values.length !== 0))
          throw new Error('invalid normalized input');
        expressions.push({ key: item.key, operator: item.operator as string });
      }
    }
  }
  expressions.sort(
    (a, b) =>
      compare(a.key, b.key) ||
      compare(a.operator, b.operator) ||
      compare(JSON.stringify(a.values ?? []), JSON.stringify(b.values ?? [])),
  );
  return JSON.stringify({ matchLabels: labels, matchExpressions: expressions });
}

/** Compares immutable selectors of retained apps/v1 DaemonSets in complete Helm renders. */
export function compareHelmDaemonSetSelectorImmutability(input: {
  readonly before: Projection;
  readonly after: Projection;
  readonly beforeObservations: readonly HelmDaemonSetSelectorObservation[];
  readonly afterObservations: readonly HelmDaemonSetSelectorObservation[];
}) {
  if (
    !input?.before ||
    !input.after ||
    input.before.chart?.name !== input.after.chart?.name ||
    !Array.isArray(input.before.resources) ||
    !Array.isArray(input.after.resources) ||
    input.before.resources.length > LIMIT ||
    input.after.resources.length > LIMIT
  )
    throw new Error('invalid normalized input');
  const before = input.before;
  const after = input.after;
  const changes: Record<string, unknown>[] = [];
  const duplicates: Record<string, unknown>[] = [];
  const unassessed: Record<string, unknown>[] = [];
  const diagnostics: Record<string, unknown>[] = [];
  if (before.completeness !== 'complete' || after.completeness !== 'complete') {
    for (const [revision, projection] of [
      ['before', before],
      ['after', after],
    ] as const)
      if (projection.completeness !== 'complete')
        diagnostics.push({
          code: 'render-unavailable',
          revision,
          completeness: projection.completeness,
          evidenceLevel: 'static_tool',
        });
    return {
      changes,
      duplicates,
      unassessed,
      diagnostics,
      evidenceCeiling: 'static_tool' as const,
    };
  }
  const collect = (
    projection: Projection,
    observations: readonly HelmDaemonSetSelectorObservation[],
    revision: 'before' | 'after',
  ) => {
    if (!Array.isArray(observations) || observations.length > LIMIT)
      throw new Error('invalid normalized input');
    const resources = projection.resources.filter(
      (r) => r.apiVersion === 'apps/v1' && r.kind === 'DaemonSet',
    );
    const groups = new Map<string, Resource[]>();
    for (const resource of resources)
      groups.set(identity(resource), [...(groups.get(identity(resource)) ?? []), resource]);
    const dupes = [...groups].filter(([, group]) => group.length > 1);
    for (const [, group] of dupes)
      duplicates.push({
        revision,
        ...identityFields(group[0]!),
        locations: group
          .map((r) => r.source)
          .sort(
            (a, b) => compare(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex,
          ),
        evidenceLevel: 'static_tool',
      });
    const unique = new Map(
      [...groups].filter(([, group]) => group.length === 1).map(([key, group]) => [key, group[0]!]),
    );
    const selectors = new Map<string, { resource: Resource; canonical: string }>();
    const seen = new Set<string>();
    for (const observation of observations) {
      if (
        !observation ||
        !pathValid(observation.templatePath) ||
        !Number.isSafeInteger(observation.documentIndex) ||
        observation.documentIndex < 0
      )
        throw new Error('invalid normalized input');
      const resource = resources.find(
        (r) =>
          r.source.templatePath === observation.templatePath &&
          r.source.documentIndex === observation.documentIndex,
      );
      if (!resource) throw new Error('invalid normalized input');
      const key = identity(resource);
      const location = sourceKey(observation.templatePath, observation.documentIndex);
      if (seen.has(location)) throw new Error('invalid normalized input');
      seen.add(location);
      if (unique.has(key))
        selectors.set(key, { resource, canonical: canonicalSelector(observation.selector) });
    }
    for (const [key, resource] of unique)
      if (!selectors.has(key))
        unassessed.push({
          code: 'selector-observation-unavailable',
          revision,
          ...identityFields(resource),
          source: resource.source,
          evidenceLevel: 'static_tool',
        });
    return { unique, selectors };
  };
  const b = collect(before, input.beforeObservations, 'before');
  const a = collect(after, input.afterObservations, 'after');
  for (const [key, current] of a.selectors) {
    const prior = b.selectors.get(key);
    if (!prior || prior.canonical === current.canonical) continue;
    changes.push({
      code: 'daemonset-selector-changed',
      ...identityFields(current.resource),
      before: { ...prior.resource.source },
      after: { ...current.resource.source },
      evidenceLevel: 'static_tool',
    });
  }
  const order = (x: Record<string, unknown>, y: Record<string, unknown>) =>
    compare(
      JSON.stringify([x.kind, x.namespace ?? null, x.name, x.revision ?? '']),
      JSON.stringify([y.kind, y.namespace ?? null, y.name, y.revision ?? '']),
    );
  changes.sort(order);
  duplicates.sort(order);
  unassessed.sort(order);
  return { changes, duplicates, unassessed, diagnostics, evidenceCeiling: 'static_tool' as const };
}

function identityFields(resource: Resource) {
  return {
    apiVersion: resource.apiVersion,
    kind: resource.kind,
    name: resource.name,
    ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
  };
}
