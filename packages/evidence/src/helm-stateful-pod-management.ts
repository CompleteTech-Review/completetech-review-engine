import { projectHelmRenderInventory } from './helm-render-inventory.js';

type RenderInput = Parameters<typeof projectHelmRenderInventory>[0];
type Projection = ReturnType<typeof projectHelmRenderInventory>;
type Resource = Projection['resources'][number];
type Revision = 'before' | 'after';

export interface HelmStatefulPodManagementObservation {
  readonly templatePath: string;
  readonly documentIndex: number;
  readonly podManagementPolicy?: string;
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

/** Compares normalized complete Helm renders for immutable StatefulSet pod management policy changes. */
export function compareHelmStatefulPodManagement(input: {
  readonly before: {
    readonly inventory: RenderInput;
    readonly policies: readonly HelmStatefulPodManagementObservation[];
  };
  readonly after: {
    readonly inventory: RenderInput;
    readonly policies: readonly HelmStatefulPodManagementObservation[];
  };
}) {
  if (!input?.before?.inventory || !input.after?.inventory)
    throw new Error('invalid normalized input');
  const before = projectHelmRenderInventory(input.before.inventory);
  const after = projectHelmRenderInventory(input.after.inventory);
  if (before.chart.name !== after.chart.name) throw new Error('invalid normalized input');
  const beforePolicies = normalizePolicies(before, input.before.policies);
  const afterPolicies = normalizePolicies(after, input.after.policies);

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
      validationDiagnostics: { before: before.diagnostics, after: after.diagnostics },
      evidenceCeiling: 'static_tool' as const,
    };
  }

  const beforeGroups = groupStatefulSets(before.resources);
  const afterGroups = groupStatefulSets(after.resources);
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
    const previousPolicy = beforePolicies.get(resourceLocationKey(previousResource));
    const currentPolicy = afterPolicies.get(resourceLocationKey(currentResource));
    if (previousPolicy === undefined || currentPolicy === undefined) {
      unassessed.push({
        ...identityFields(currentResource),
        reason: 'policy-details-unavailable' as const,
        ...(previousPolicy === undefined ? { side: 'before' as const } : {}),
        ...(currentPolicy === undefined ? { side: 'after' as const } : {}),
        before: resourceLocation(previousResource),
        after: resourceLocation(currentResource),
        evidenceLevel: 'static_tool' as const,
      });
      continue;
    }
    if (!previousPolicy.ok || !currentPolicy.ok) {
      if (!previousPolicy.ok)
        unassessed.push({
          ...identityFields(currentResource),
          reason: 'unknown-policy' as const,
          side: 'before' as const,
          value: previousPolicy.value,
          source: resourceLocation(previousResource),
          evidenceLevel: 'static_tool' as const,
        });
      if (!currentPolicy.ok)
        unassessed.push({
          ...identityFields(currentResource),
          reason: 'unknown-policy' as const,
          side: 'after' as const,
          value: currentPolicy.value,
          source: resourceLocation(currentResource),
          evidenceLevel: 'static_tool' as const,
        });
      continue;
    }
    if (previousPolicy.value === currentPolicy.value) continue;
    changes.push({
      code: 'statefulset-pod-management-policy-changed' as const,
      ...identityFields(currentResource),
      beforePolicy: previousPolicy.value,
      afterPolicy: currentPolicy.value,
      before: resourceLocation(previousResource),
      after: resourceLocation(currentResource),
      evidenceLevel: 'static_tool' as const,
    });
  }
  changes.sort((a, b) => compareStrings(identityKey(a), identityKey(b)));
  unassessed.sort(
    (a, b) => compareStrings(identityKey(a), identityKey(b)) || compareStrings(a.reason, b.reason),
  );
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

function normalizePolicies(
  projection: Projection,
  policies: readonly HelmStatefulPodManagementObservation[],
) {
  if (!Array.isArray(policies) || policies.length > LIMIT)
    throw new Error('invalid normalized input');
  const resources = new Map<string, Resource>();
  for (const resource of projection.resources) {
    if (resource.apiVersion === 'apps/v1' && resource.kind === 'StatefulSet')
      resources.set(
        locationKey(resource.source.templatePath, resource.source.documentIndex),
        resource,
      );
  }
  const normalized = new Map<
    string,
    | { readonly ok: true; readonly value: 'OrderedReady' | 'Parallel' }
    | { readonly ok: false; readonly value: string }
  >();
  for (const entry of policies) {
    if (
      !entry ||
      !pathValid(entry.templatePath) ||
      !Number.isSafeInteger(entry.documentIndex) ||
      entry.documentIndex < 0 ||
      (entry.podManagementPolicy !== undefined && typeof entry.podManagementPolicy !== 'string')
    )
      throw new Error('invalid normalized input');
    const key = locationKey(entry.templatePath, entry.documentIndex);
    if (!resources.has(key) || normalized.has(key)) throw new Error('invalid normalized input');
    const value = entry.podManagementPolicy ?? 'OrderedReady';
    normalized.set(
      key,
      value === 'OrderedReady' || value === 'Parallel' ? { ok: true, value } : { ok: false, value },
    );
  }
  return normalized;
}

function groupStatefulSets(resources: readonly Resource[]) {
  const groups = new Map<string, Resource[]>();
  for (const resource of resources) {
    if (resource.apiVersion !== 'apps/v1' || resource.kind !== 'StatefulSet') continue;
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
