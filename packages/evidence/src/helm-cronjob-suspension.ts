import { projectHelmRenderInventory } from './helm-render-inventory.js';

type RenderInput = Parameters<typeof projectHelmRenderInventory>[0];
type Projection = ReturnType<typeof projectHelmRenderInventory>;
type Resource = Projection['resources'][number];
type Revision = 'before' | 'after';

export interface HelmCronJobSpecObservation {
  readonly templatePath: string;
  readonly documentIndex: number;
  /** Omission is a confirmed CronJob spec with the Kubernetes default of false. */
  readonly suspend?: boolean;
}

interface Location {
  readonly templatePath: string;
  readonly documentIndex: number;
}

const LIMIT = 10000;
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const locationKey = (path: string, index: number) => JSON.stringify([path, index]);
const identityKey = (resource: Pick<Resource, 'kind' | 'name' | 'namespace'>) =>
  JSON.stringify([resource.kind, resource.namespace ?? null, resource.name]);
const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const compareLocations = (a: Location, b: Location) =>
  compareStrings(a.templatePath, b.templatePath) || a.documentIndex - b.documentIndex;

/** Compares normalized complete Helm renders for newly suspended CronJobs. */
export function compareHelmCronJobSuspension(input: {
  readonly before: RenderInput;
  readonly after: RenderInput;
  readonly beforeSpecs: readonly HelmCronJobSpecObservation[];
  readonly afterSpecs: readonly HelmCronJobSpecObservation[];
}) {
  if (
    !input ||
    !input.before ||
    !input.after ||
    input.before.chart?.name !== input.after.chart?.name
  )
    throw new Error('invalid normalized input');
  const before = projectHelmRenderInventory(input.before);
  const after = projectHelmRenderInventory(input.after);
  const beforeSpecs = normalizeSpecs(before, input.beforeSpecs);
  const afterSpecs = normalizeSpecs(after, input.afterSpecs);

  const unavailable = (revision: Revision, projection: Projection) => ({
    code: 'render-unavailable' as const,
    revision,
    completeness: projection.completeness,
    evidenceLevel: 'static_tool' as const,
  });
  if (before.completeness !== 'complete' || after.completeness !== 'complete') {
    return {
      status: 'inconclusive' as const,
      changes: [],
      duplicates: [],
      unassessed: [],
      diagnostics: [
        ...(before.completeness === 'complete' ? [] : [unavailable('before', before)]),
        ...(after.completeness === 'complete' ? [] : [unavailable('after', after)]),
      ],
      evidenceCeiling: 'static_tool' as const,
    };
  }

  const beforeGroups = groupCronJobs(before.resources);
  const afterGroups = groupCronJobs(after.resources);
  const duplicates = [
    ...duplicateRows('before', beforeGroups),
    ...duplicateRows('after', afterGroups),
  ];
  const changes = [];
  const unassessed = [];
  for (const [id, current] of afterGroups) {
    if (current.length !== 1) continue;
    const prior = beforeGroups.get(id);
    if (!prior || prior.length !== 1) continue;
    const previousResource = prior[0]!;
    const currentResource = current[0]!;
    const previousSuspend = beforeSpecs.get(resourceLocationKey(previousResource));
    const currentSuspend = afterSpecs.get(resourceLocationKey(currentResource));
    if (previousSuspend === undefined || currentSuspend === undefined) {
      unassessed.push({
        ...identityFields(currentResource),
        reason:
          previousSuspend === undefined && currentSuspend === undefined
            ? ('both-specs-unavailable' as const)
            : previousSuspend === undefined
              ? ('before-spec-unavailable' as const)
              : ('after-spec-unavailable' as const),
        before: resourceLocation(previousResource),
        after: resourceLocation(currentResource),
        evidenceLevel: 'static_tool' as const,
      });
      continue;
    }
    if (previousSuspend !== false || currentSuspend !== true) continue;
    changes.push({
      code: 'cronjob-newly-suspended' as const,
      ...identityFields(currentResource),
      beforeSuspend: previousSuspend,
      afterSuspend: currentSuspend,
      before: resourceLocation(previousResource),
      after: resourceLocation(currentResource),
      evidenceLevel: 'static_tool' as const,
    });
  }
  changes.sort((a, b) => compareStrings(identityKey(a), identityKey(b)));
  unassessed.sort((a, b) => compareStrings(identityKey(a), identityKey(b)));
  return {
    status: 'complete' as const,
    changes,
    duplicates,
    unassessed,
    diagnostics: [],
    validationDiagnostics: { before: before.diagnostics, after: after.diagnostics },
    evidenceCeiling: 'static_tool' as const,
  };
}

function normalizeSpecs(projection: Projection, specs: readonly HelmCronJobSpecObservation[]) {
  if (!Array.isArray(specs) || specs.length > LIMIT) throw new Error('invalid normalized input');
  const resources = new Map<string, Resource>();
  for (const resource of projection.resources) {
    if (resource.apiVersion === 'batch/v1' && resource.kind === 'CronJob')
      resources.set(
        locationKey(resource.source.templatePath, resource.source.documentIndex),
        resource,
      );
  }
  const normalized = new Map<string, boolean>();
  for (const spec of specs) {
    if (
      !spec ||
      !pathValid(spec.templatePath) ||
      !Number.isSafeInteger(spec.documentIndex) ||
      spec.documentIndex < 0 ||
      (spec.suspend !== undefined && typeof spec.suspend !== 'boolean')
    )
      throw new Error('invalid normalized input');
    const key = locationKey(spec.templatePath, spec.documentIndex);
    if (!resources.has(key) || normalized.has(key)) throw new Error('invalid normalized input');
    normalized.set(key, spec.suspend ?? false);
  }
  return normalized;
}

function groupCronJobs(resources: readonly Resource[]) {
  const groups = new Map<string, Resource[]>();
  for (const resource of resources) {
    if (resource.apiVersion !== 'batch/v1' || resource.kind !== 'CronJob') continue;
    const id = identityKey(resource);
    const group = groups.get(id) ?? [];
    group.push(resource);
    groups.set(id, group);
  }
  return groups;
}

function duplicateRows(revision: Revision, groups: Map<string, Resource[]>) {
  return [...groups]
    .filter(([, resources]) => resources.length > 1)
    .map(([, resources]) => ({
      revision,
      ...identityFields(resources[0]!),
      locations: resources.map(resourceLocation).sort(compareLocations),
      evidenceLevel: 'static_tool' as const,
    }))
    .sort((a, b) => compareStrings(identityKey(a), identityKey(b)));
}

function resourceLocation(resource: Resource): Location {
  return {
    templatePath: resource.source.templatePath,
    documentIndex: resource.source.documentIndex,
  };
}

function resourceLocationKey(resource: Resource) {
  return locationKey(resource.source.templatePath, resource.source.documentIndex);
}

function identityFields(resource: Pick<Resource, 'apiVersion' | 'kind' | 'name' | 'namespace'>) {
  return {
    apiVersion: resource.apiVersion,
    kind: resource.kind,
    name: resource.name,
    ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
  };
}
