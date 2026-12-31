import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = HelmRenderInventory['resources'][number];
type SourceRef = Resource['source'];
type BatchJobKind = 'Job' | 'CronJob';

interface DeadlineIdentity {
  readonly apiVersion: string;
  readonly kind: BatchJobKind;
  readonly name: string;
  readonly namespace?: string;
}

interface ShortenedDeadline extends DeadlineIdentity {
  readonly code: 'active-deadline-shortened';
  readonly beforeDeadlineSeconds: number;
  readonly afterDeadlineSeconds: number;
  readonly beforeSource: SourceRef;
  readonly afterSource: SourceRef;
  readonly evidenceLevel: 'static_tool';
}

interface GainedDeadlineLimit extends DeadlineIdentity {
  readonly code: 'deadline-limit-added';
  readonly afterDeadlineSeconds: number;
  readonly beforeSource: SourceRef;
  readonly afterSource: SourceRef;
  readonly evidenceLevel: 'static_tool';
}

interface RemovedDeadlineLimit extends DeadlineIdentity {
  readonly code: 'deadline-limit-removed';
  readonly beforeDeadlineSeconds: number;
  readonly beforeSource: SourceRef;
  readonly afterSource: SourceRef;
  readonly evidenceLevel: 'static_tool';
}

interface UnassessedDeadline extends DeadlineIdentity {
  readonly code: 'render-data-unavailable' | 'prior-render-data-unavailable';
  readonly beforeSource: SourceRef;
  readonly afterSource: SourceRef;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmJobDeadlineObservation {
  readonly apiVersion: string;
  readonly kind: BatchJobKind;
  readonly name: string;
  readonly namespace?: string;
  /** Job-level activeDeadlineSeconds (or CronJob spec.jobTemplate.spec.activeDeadlineSeconds). Use null for explicitly unbounded. */
  readonly activeDeadlineSeconds: number | null;
  /** Pod-template-level activeDeadlineSeconds, validated and kept distinct from the Job-level deadline. */
  readonly podActiveDeadlineSeconds?: number | null;
}

const LIMIT = 10000;
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const isDeadlineValue = (value: unknown): value is number | null =>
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
  observations: readonly HelmJobDeadlineObservation[],
) {
  if (!Array.isArray(observations) || observations.length > LIMIT)
    throw new Error('invalid normalized input');
  const indexed = new Map<string, HelmJobDeadlineObservation>();
  for (const observation of observations) {
    if (
      !observation ||
      !identifier(observation.apiVersion) ||
      !batchKinds.has(observation.kind) ||
      !identifier(observation.name) ||
      (observation.namespace !== undefined && !identifier(observation.namespace)) ||
      !isDeadlineValue(observation.activeDeadlineSeconds) ||
      (observation.podActiveDeadlineSeconds !== undefined &&
        !isDeadlineValue(observation.podActiveDeadlineSeconds))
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

function identityFields(resource: Resource): DeadlineIdentity {
  return {
    apiVersion: resource.apiVersion,
    kind: resource.kind as BatchJobKind,
    name: resource.name,
    ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
  };
}

/**
 * Flags newly shortened effective activeDeadlineSeconds on retained batch Jobs
 * and CronJob job templates across complete, comparable offline Helm renders.
 * Does not assert runtime success or failure of actual jobs.
 */
export function compareHelmJobDeadlineDrift(input: {
  readonly before: HelmRenderInventory;
  readonly after: HelmRenderInventory;
  readonly beforeObservations: readonly HelmJobDeadlineObservation[];
  readonly afterObservations: readonly HelmJobDeadlineObservation[];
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
    shortened: [] as ShortenedDeadline[],
    gainedLimits: [] as GainedDeadlineLimit[],
    removedLimits: [] as RemovedDeadlineLimit[],
    unassessed: [] as UnassessedDeadline[],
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

  const shortened: ShortenedDeadline[] = [];
  const gainedLimits: GainedDeadlineLimit[] = [];
  const removedLimits: RemovedDeadlineLimit[] = [];
  const unassessed: UnassessedDeadline[] = [];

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

    if (!current) {
      unassessed.push({ code: 'render-data-unavailable', ...base });
      continue;
    }
    if (!prior) {
      unassessed.push({ code: 'prior-render-data-unavailable', ...base });
      continue;
    }

    const prevDeadline = prior.activeDeadlineSeconds;
    const nextDeadline = current.activeDeadlineSeconds;

    if (prevDeadline === null && nextDeadline !== null) {
      gainedLimits.push({
        code: 'deadline-limit-added',
        afterDeadlineSeconds: nextDeadline,
        ...base,
      });
    } else if (prevDeadline !== null && nextDeadline === null) {
      removedLimits.push({
        code: 'deadline-limit-removed',
        beforeDeadlineSeconds: prevDeadline,
        ...base,
      });
    } else if (prevDeadline !== null && nextDeadline !== null && nextDeadline < prevDeadline) {
      shortened.push({
        code: 'active-deadline-shortened',
        beforeDeadlineSeconds: prevDeadline,
        afterDeadlineSeconds: nextDeadline,
        ...base,
      });
    }
  }

  return {
    shortened,
    gainedLimits,
    removedLimits,
    unassessed,
    diagnostics: [],
    evidenceCeiling: 'static_tool' as const,
  };
}
