import type { projectHelmRenderInventory } from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = HelmRenderInventory['resources'][number];

export type HelmPvcAccessMode =
  'ReadWriteOnce' | 'ReadOnlyMany' | 'ReadWriteMany' | 'ReadWriteOncePod';

export interface HelmPvcObservation {
  readonly apiVersion: string;
  readonly kind: 'PersistentVolumeClaim';
  readonly name: string;
  readonly namespace?: string;
  readonly accessModes?: readonly string[];
}

export interface HelmPvcAccessModeLoss {
  readonly code: 'access-mode-lost';
  readonly apiVersion: 'v1';
  readonly kind: 'PersistentVolumeClaim';
  readonly name: string;
  readonly namespace?: string;
  readonly removedModes: readonly HelmPvcAccessMode[];
  readonly beforeModes: readonly HelmPvcAccessMode[];
  readonly afterModes: readonly HelmPvcAccessMode[];
  readonly beforeSource: Resource['source'];
  readonly source: Resource['source'];
  readonly evidenceLevel: 'static_tool';
}

export interface HelmPvcUnassessed {
  readonly code:
    | 'access-modes-unavailable'
    | 'prior-access-modes-unavailable'
    | 'unsupported-access-mode'
    | 'prior-unsupported-access-mode';
  readonly apiVersion: 'v1';
  readonly kind: 'PersistentVolumeClaim';
  readonly name: string;
  readonly namespace?: string;
  readonly source: Resource['source'];
  readonly evidenceLevel: 'static_tool';
}

const LIMIT = 10_000;
const INVALID_INPUT = 'invalid normalized input';
const SUPPORTED_ACCESS_MODES = new Set<HelmPvcAccessMode>([
  'ReadWriteOnce',
  'ReadOnlyMany',
  'ReadWriteMany',
  'ReadWriteOncePod',
]);
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const claimKey = (resource: Pick<Resource, 'namespace' | 'name'>) =>
  JSON.stringify([resource.namespace ?? null, resource.name]);
const resourceKey = (resource: Pick<Resource, 'apiVersion' | 'kind' | 'name' | 'namespace'>) =>
  JSON.stringify([resource.apiVersion, resource.kind, resource.name, resource.namespace ?? null]);
const isPvc = (resource: Pick<Resource, 'apiVersion' | 'kind'>): boolean =>
  resource.apiVersion === 'v1' && resource.kind === 'PersistentVolumeClaim';

function fail(): never {
  throw new Error(INVALID_INPUT);
}

interface Assessment {
  readonly resource: Resource;
  readonly modes: readonly HelmPvcAccessMode[];
  readonly reason?: 'access-modes-unavailable' | 'unsupported-access-mode';
}

function readModes(value: unknown): {
  modes: HelmPvcAccessMode[];
  reason?: 'access-modes-unavailable' | 'unsupported-access-mode';
  count: number;
} {
  if (value === undefined) return { modes: [], reason: 'access-modes-unavailable', count: 0 };
  if (!Array.isArray(value) || value.length > LIMIT) fail();
  if (value.length === 0) return { modes: [], reason: 'access-modes-unavailable', count: 0 };
  const modes = new Set<HelmPvcAccessMode>();
  let unsupported = false;
  for (const mode of value) {
    if (!identifier(mode)) fail();
    if (SUPPORTED_ACCESS_MODES.has(mode as HelmPvcAccessMode)) {
      modes.add(mode as HelmPvcAccessMode);
    } else {
      unsupported = true;
    }
  }
  if (unsupported) return { modes: [], reason: 'unsupported-access-mode', count: value.length };
  return { modes: [...modes].sort(compareStrings), count: value.length };
}

function assess(
  inventory: HelmRenderInventory,
  observations: readonly HelmPvcObservation[],
): Map<string, Assessment> {
  if (!Array.isArray(observations) || observations.length > LIMIT) fail();
  const seenResources = new Set<string>();
  const claims = new Map<string, Resource>();
  for (const resource of inventory.resources) {
    if (
      !resource ||
      !identifier(resource.apiVersion) ||
      !identifier(resource.kind) ||
      !identifier(resource.name) ||
      (resource.namespace !== undefined && !identifier(resource.namespace)) ||
      !resource.source ||
      !pathValid(resource.source.templatePath) ||
      !Number.isSafeInteger(resource.source.documentIndex) ||
      resource.source.documentIndex < 0
    ) {
      fail();
    }
    const id = resourceKey(resource);
    if (seenResources.has(id)) fail();
    seenResources.add(id);
    if (isPvc(resource)) claims.set(claimKey(resource), resource);
  }

  let totalModes = 0;
  const seenClaims = new Set<string>();
  const assessments = new Map<string, Assessment>();
  for (const observation of observations) {
    if (
      !observation ||
      observation.apiVersion !== 'v1' ||
      observation.kind !== 'PersistentVolumeClaim' ||
      !identifier(observation.name) ||
      (observation.namespace !== undefined && !identifier(observation.namespace))
    ) {
      fail();
    }
    const id = claimKey(observation);
    const resource = claims.get(id);
    if (!resource || seenClaims.has(id)) fail();
    seenClaims.add(id);
    const parsed = readModes(observation.accessModes);
    totalModes += parsed.count;
    if (totalModes > LIMIT) fail();
    assessments.set(id, {
      resource,
      modes: parsed.modes,
      ...(parsed.reason === undefined ? {} : { reason: parsed.reason }),
    });
  }

  for (const [id, resource] of claims) {
    if (!seenClaims.has(id)) {
      assessments.set(id, { resource, modes: [], reason: 'access-modes-unavailable' });
    }
  }
  return assessments;
}

function identityFields(resource: Resource) {
  return {
    apiVersion: 'v1' as const,
    kind: 'PersistentVolumeClaim' as const,
    name: resource.name,
    ...(resource.namespace === undefined ? {} : { namespace: resource.namespace }),
  };
}

function sortByIdentity<
  T extends { readonly namespace?: string; readonly name: string; readonly code: string },
>(items: T[]): T[] {
  return items.sort(
    (a, b) =>
      compareStrings(a.namespace ?? '', b.namespace ?? '') ||
      compareStrings(a.name, b.name) ||
      compareStrings(a.code, b.code),
  );
}

/** Reports lost explicit access modes on matched rendered PersistentVolumeClaims offline. */
export function compareHelmPvcAccessModes(input: {
  readonly before: HelmRenderInventory;
  readonly after: HelmRenderInventory;
  readonly beforeObservations: readonly HelmPvcObservation[];
  readonly afterObservations: readonly HelmPvcObservation[];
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
  ) {
    fail();
  }

  const empty = (diagnostic: 'incomparable-render-context' | 'render-unavailable') => ({
    losses: [] as HelmPvcAccessModeLoss[],
    unassessed: [] as HelmPvcUnassessed[],
    diagnostics: [{ code: diagnostic, evidenceLevel: 'static_tool' as const }],
    evidenceCeiling: 'static_tool' as const,
  });
  if (input.renderContext.before !== input.renderContext.after) {
    return empty('incomparable-render-context');
  }
  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    return empty('render-unavailable');
  }

  const before = assess(input.before, input.beforeObservations);
  const after = assess(input.after, input.afterObservations);
  const losses: HelmPvcAccessModeLoss[] = [];
  const unassessed: HelmPvcUnassessed[] = [];

  for (const [id, current] of after) {
    if (current.reason !== undefined) {
      unassessed.push({
        code: current.reason,
        ...identityFields(current.resource),
        source: current.resource.source,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    const prior = before.get(id);
    if (!prior) continue;
    if (prior.reason !== undefined) {
      unassessed.push({
        code:
          prior.reason === 'unsupported-access-mode'
            ? 'prior-unsupported-access-mode'
            : 'prior-access-modes-unavailable',
        ...identityFields(current.resource),
        source: current.resource.source,
        evidenceLevel: 'static_tool',
      });
      continue;
    }
    const afterSet = new Set(current.modes);
    const removedModes = prior.modes.filter((mode) => !afterSet.has(mode));
    if (removedModes.length > 0) {
      losses.push({
        code: 'access-mode-lost',
        ...identityFields(current.resource),
        removedModes,
        beforeModes: prior.modes,
        afterModes: current.modes,
        beforeSource: prior.resource.source,
        source: current.resource.source,
        evidenceLevel: 'static_tool',
      });
    }
  }

  return {
    losses: sortByIdentity(losses),
    unassessed: sortByIdentity(unassessed),
    diagnostics: [],
    evidenceCeiling: 'static_tool' as const,
  };
}
