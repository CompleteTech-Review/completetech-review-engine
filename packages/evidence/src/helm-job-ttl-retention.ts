import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = HelmRenderInventory['resources'][number];
type SourceRef = Resource['source'];
type BatchJobKind = 'Job' | 'CronJob';

interface TtlIdentity {
  readonly apiVersion: string;
  readonly kind: BatchJobKind;
  readonly name: string;
  readonly namespace?: string;
}

interface RetentionFinding extends TtlIdentity {
  readonly code: 'ttl-retention-imposed' | 'ttl-retention-shortened';
  /** null means the normalized render explicitly had no TTL setting. */
  readonly beforeTtlSecondsAfterFinished: number | null;
  readonly afterTtlSecondsAfterFinished: number;
  readonly beforeSource: SourceRef;
  readonly afterSource: SourceRef;
  readonly evidenceLevel: 'static_tool';
}

interface UnassessedTtl extends TtlIdentity {
  readonly code: 'template-details-unavailable';
  readonly beforeSource: SourceRef;
  readonly afterSource: SourceRef;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmJobTtlObservation {
  readonly apiVersion: string;
  readonly kind: BatchJobKind;
  readonly name: string;
  readonly namespace?: string;
  /** Non-negative seconds, including explicit zero; null means known absent. */
  readonly ttlSecondsAfterFinished: number | null;
}

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const isTtlValue = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
const resourceKey = (resource: Pick<Resource, 'apiVersion' | 'kind' | 'name' | 'namespace'>) =>
  JSON.stringify([resource.apiVersion, resource.kind, resource.name, resource.namespace ?? null]);
const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const batchKinds = new Set<BatchJobKind>(['Job', 'CronJob']);

function indexInventory(inventory: HelmRenderInventory) {
  const resources = new Map<string, Resource>();
  for (const resource of inventory.resources) {
    const id = resourceKey(resource);
    if (resources.has(id)) throw new Error('invalid normalized input');
    resources.set(id, resource);
  }
  return resources;
}

function indexObservations(
  resources: Map<string, Resource>,
  observations: readonly HelmJobTtlObservation[],
) {
  if (!Array.isArray(observations) || observations.length > LIMIT)
    throw new Error('invalid normalized input');
  const indexed = new Map<string, HelmJobTtlObservation>();
  for (const observation of observations) {
    if (
      !observation ||
      !identifier(observation.apiVersion) ||
      !batchKinds.has(observation.kind) ||
      !identifier(observation.name) ||
      (observation.namespace !== undefined && !identifier(observation.namespace)) ||
      !isTtlValue(observation.ttlSecondsAfterFinished)
    )
      throw new Error('invalid normalized input');
    const id = resourceKey(observation);
    const resource = resources.get(id);
    if (!resource || !batchKinds.has(resource.kind as BatchJobKind) || indexed.has(id))
      throw new Error('invalid normalized input');
    indexed.set(id, observation);
  }
  return indexed;
}

function identityFields(resource: Resource): TtlIdentity {
  return {
    apiVersion: resource.apiVersion,
    kind: resource.kind as BatchJobKind,
    name: resource.name,
    ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
  };
}

/**
 * Detects newly imposed or shortened finished-Job TTL settings in comparable,
 * complete offline Helm renders. It does not estimate when Kubernetes deletes a Job.
 */
export function compareHelmJobTtlRetention(input: {
  readonly before: HelmRenderInventory;
  readonly after: HelmRenderInventory;
  readonly beforeObservations: readonly HelmJobTtlObservation[];
  readonly afterObservations: readonly HelmJobTtlObservation[];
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
    imposed: [] as RetentionFinding[],
    shortened: [] as RetentionFinding[],
    unassessed: [] as UnassessedTtl[],
    diagnostics: [{ code: diagnostic, evidenceLevel: 'static_tool' as const }],
    evidenceCeiling: 'static_tool' as const,
  });

  if (input.renderContext.before !== input.renderContext.after)
    return empty('incomparable-render-context');
  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete')
    return empty('render-unavailable');

  const beforeResources = indexInventory(input.before);
  const afterResources = indexInventory(input.after);
  const beforeObs = indexObservations(beforeResources, input.beforeObservations);
  const afterObs = indexObservations(afterResources, input.afterObservations);
  const retainedIds = [...afterResources.keys()]
    .filter((id) => {
      const prior = beforeResources.get(id);
      const current = afterResources.get(id);
      return (
        prior !== undefined &&
        current !== undefined &&
        batchKinds.has(prior.kind as BatchJobKind) &&
        batchKinds.has(current.kind as BatchJobKind)
      );
    })
    .sort(compareIds);

  const imposed: RetentionFinding[] = [];
  const shortened: RetentionFinding[] = [];
  const unassessed: UnassessedTtl[] = [];
  for (const id of retainedIds) {
    const priorResource = beforeResources.get(id)!;
    const currentResource = afterResources.get(id)!;
    const prior = beforeObs.get(id);
    const current = afterObs.get(id);
    const base = {
      ...identityFields(currentResource),
      beforeSource: priorResource.source,
      afterSource: currentResource.source,
      evidenceLevel: 'static_tool' as const,
    };

    if (!prior || !current) {
      unassessed.push({ code: 'template-details-unavailable', ...base });
      continue;
    }
    const beforeTtl = prior.ttlSecondsAfterFinished;
    const afterTtl = current.ttlSecondsAfterFinished;
    if (beforeTtl === null && afterTtl !== null) {
      imposed.push({
        code: 'ttl-retention-imposed',
        beforeTtlSecondsAfterFinished: beforeTtl,
        afterTtlSecondsAfterFinished: afterTtl,
        ...base,
      });
    } else if (beforeTtl !== null && afterTtl !== null && afterTtl < beforeTtl) {
      shortened.push({
        code: 'ttl-retention-shortened',
        beforeTtlSecondsAfterFinished: beforeTtl,
        afterTtlSecondsAfterFinished: afterTtl,
        ...base,
      });
    }
  }

  return {
    imposed,
    shortened,
    unassessed,
    diagnostics: [],
    evidenceCeiling: 'static_tool' as const,
  };
}
