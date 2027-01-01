import type {
  HelmRenderCompleteness,
  projectHelmRenderInventory,
} from './helm-render-inventory.js';

type HelmRenderInventory = ReturnType<typeof projectHelmRenderInventory>;
type Resource = HelmRenderInventory['resources'][number];
type SourceRef = Resource['source'];

export type HelmServiceIpFamily = 'IPv4' | 'IPv6';
export type HelmServiceIpFamilyPolicy = 'SingleStack' | 'PreferDualStack' | 'RequireDualStack';
export type HelmServiceType = 'ClusterIP' | 'NodePort' | 'LoadBalancer' | 'ExternalName';

export interface HelmServiceAddressFamilyObservation {
  readonly apiVersion: 'v1';
  readonly kind: 'Service';
  readonly name: string;
  readonly namespace?: string;
  readonly source: SourceRef;
  readonly serviceType?: HelmServiceType;
  /** Explicitly declared spec.ipFamilies in order. Omit when absent or cluster-assigned. */
  readonly ipFamilies?: readonly string[];
  /** Explicitly declared spec.ipFamilyPolicy (informational; does not determine primary family). */
  readonly ipFamilyPolicy?: HelmServiceIpFamilyPolicy;
}

export interface HelmServiceIdentity {
  readonly apiVersion: 'v1';
  readonly kind: 'Service';
  readonly name: string;
  readonly namespace?: string;
}

export interface HelmServicePrimaryFamilyChange extends HelmServiceIdentity {
  readonly code: 'service-primary-ip-family-changed';
  readonly beforePrimaryFamily: HelmServiceIpFamily;
  readonly afterPrimaryFamily: HelmServiceIpFamily;
  readonly beforeIpFamilies: readonly HelmServiceIpFamily[];
  readonly afterIpFamilies: readonly HelmServiceIpFamily[];
  readonly beforeSource: SourceRef;
  readonly afterSource: SourceRef;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmServiceSecondaryFamilyChange extends HelmServiceIdentity {
  readonly code: 'service-secondary-ip-family-added' | 'service-secondary-ip-family-removed';
  readonly primaryFamily: HelmServiceIpFamily;
  readonly beforeIpFamilies: readonly HelmServiceIpFamily[];
  readonly afterIpFamilies: readonly HelmServiceIpFamily[];
  readonly beforeSource: SourceRef;
  readonly afterSource: SourceRef;
  readonly evidenceLevel: 'static_tool';
}

export type HelmServiceAddressFamilyUnassessedCode =
  | 'render-data-unavailable'
  | 'prior-render-data-unavailable'
  | 'unknown-ip-family'
  | 'unsupported-ip-family'
  | 'duplicate-ip-family';

export interface HelmServiceAddressFamilyUnassessed extends HelmServiceIdentity {
  readonly code: HelmServiceAddressFamilyUnassessedCode;
  readonly side: 'before' | 'after' | 'both';
  readonly beforeSource: SourceRef;
  readonly afterSource: SourceRef;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmServiceAddressFamilyDiagnostic {
  readonly code: 'render-unavailable';
  readonly beforeCompleteness: HelmRenderCompleteness;
  readonly afterCompleteness: HelmRenderCompleteness;
  readonly evidenceLevel: 'static_tool';
}

export interface HelmServiceAddressFamilyResult {
  readonly schemaVersion: 'helm-service-address-family/v1';
  readonly status: 'complete' | 'inconclusive';
  readonly primaryFamilyChanges: readonly HelmServicePrimaryFamilyChange[];
  readonly secondaryFamilyChanges: readonly HelmServiceSecondaryFamilyChange[];
  readonly unassessed: readonly HelmServiceAddressFamilyUnassessed[];
  readonly diagnostics: readonly HelmServiceAddressFamilyDiagnostic[];
  readonly evidenceCeiling: 'static_tool';
}

const LIMIT = 10_000;
const SUPPORTED_FAMILIES = new Set<string>(['IPv4', 'IPv6']);
const SUPPORTED_TYPES = new Set<string>(['ClusterIP', 'NodePort', 'LoadBalancer', 'ExternalName']);
const SUPPORTED_POLICIES = new Set<string>(['SingleStack', 'PreferDualStack', 'RequireDualStack']);
const COMPLETENESS_VALUES = new Set<string>(['complete', 'incomplete', 'failed']);

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,255}$/.test(value);
const pathValid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 512 &&
  /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9_./-]+$/.test(value);
const sourceKey = (source: SourceRef) =>
  JSON.stringify([source.templatePath, source.documentIndex]);
const identityKey = (resource: Pick<Resource, 'apiVersion' | 'kind' | 'name' | 'namespace'>) =>
  JSON.stringify([resource.apiVersion, resource.kind, resource.name, resource.namespace ?? null]);
const isServiceResource = (resource: Resource) =>
  resource.apiVersion === 'v1' && resource.kind === 'Service';
const compareIds = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function identityFields(resource: Resource): HelmServiceIdentity {
  return {
    apiVersion: 'v1',
    kind: 'Service',
    name: resource.name,
    ...(resource.namespace !== undefined ? { namespace: resource.namespace } : {}),
  };
}

function validateSource(source: unknown): source is SourceRef {
  return Boolean(
    source &&
    typeof source === 'object' &&
    pathValid((source as SourceRef).templatePath) &&
    Number.isSafeInteger((source as SourceRef).documentIndex) &&
    (source as SourceRef).documentIndex >= 0,
  );
}

function indexInventory(inventory: HelmRenderInventory): {
  readonly byIdentity: Map<string, Resource>;
  readonly bySource: Map<string, Resource>;
} {
  if (
    !inventory ||
    !inventory.chart ||
    !identifier(inventory.chart.name) ||
    !identifier(inventory.chart.version) ||
    !COMPLETENESS_VALUES.has(inventory.completeness) ||
    !Array.isArray(inventory.resources) ||
    inventory.resources.length > LIMIT
  )
    throw new Error('invalid normalized input');

  const byIdentity = new Map<string, Resource>();
  const bySource = new Map<string, Resource>();
  for (const resource of inventory.resources) {
    if (
      !resource ||
      !identifier(resource.apiVersion) ||
      !identifier(resource.kind) ||
      !identifier(resource.name) ||
      (resource.namespace !== undefined && !identifier(resource.namespace)) ||
      !validateSource(resource.source)
    )
      throw new Error('invalid normalized input');

    const idKey = identityKey(resource);
    const srcKey = sourceKey(resource.source);
    if (byIdentity.has(idKey) || bySource.has(srcKey)) throw new Error('invalid normalized input');
    byIdentity.set(idKey, resource);
    bySource.set(srcKey, resource);
  }
  return { byIdentity, bySource };
}

function indexObservations(
  indexedInventory: {
    readonly byIdentity: Map<string, Resource>;
    readonly bySource: Map<string, Resource>;
  },
  observations: readonly HelmServiceAddressFamilyObservation[],
): Map<string, HelmServiceAddressFamilyObservation> {
  if (!Array.isArray(observations) || observations.length > LIMIT)
    throw new Error('invalid normalized input');

  const indexed = new Map<string, HelmServiceAddressFamilyObservation>();
  const seenSources = new Set<string>();
  for (const observation of observations) {
    if (
      !observation ||
      observation.apiVersion !== 'v1' ||
      observation.kind !== 'Service' ||
      !identifier(observation.name) ||
      (observation.namespace !== undefined && !identifier(observation.namespace)) ||
      !validateSource(observation.source) ||
      (observation.serviceType !== undefined && !SUPPORTED_TYPES.has(observation.serviceType)) ||
      (observation.ipFamilyPolicy !== undefined &&
        !SUPPORTED_POLICIES.has(observation.ipFamilyPolicy)) ||
      (observation.ipFamilies !== undefined &&
        (!Array.isArray(observation.ipFamilies) || observation.ipFamilies.length > LIMIT))
    )
      throw new Error('invalid normalized input');

    const idKey = identityKey(observation);
    const srcKey = sourceKey(observation.source);
    const byId = indexedInventory.byIdentity.get(idKey);
    const bySrc = indexedInventory.bySource.get(srcKey);
    if (!byId || !bySrc || byId !== bySrc || !isServiceResource(byId))
      throw new Error('invalid normalized input');
    if (indexed.has(idKey) || seenSources.has(srcKey)) throw new Error('invalid normalized input');

    indexed.set(idKey, observation);
    seenSources.add(srcKey);
  }
  return indexed;
}

type FamilyClassification =
  | {
      readonly status: 'valid';
      readonly primary: HelmServiceIpFamily;
      readonly ipFamilies: readonly HelmServiceIpFamily[];
    }
  | {
      readonly status: 'unknown-ip-family' | 'unsupported-ip-family' | 'duplicate-ip-family';
    };

function classifyIpFamilies(ipFamilies: readonly string[] | undefined): FamilyClassification {
  if (ipFamilies === undefined || ipFamilies.length === 0) return { status: 'unknown-ip-family' };

  const seen = new Set<string>();
  for (const entry of ipFamilies) {
    if (typeof entry !== 'string' || !SUPPORTED_FAMILIES.has(entry))
      return { status: 'unsupported-ip-family' };
    if (seen.has(entry)) return { status: 'duplicate-ip-family' };
    seen.add(entry);
  }

  const ordered = ipFamilies.map((entry) => entry as HelmServiceIpFamily);
  return { status: 'valid', primary: ordered[0]!, ipFamilies: ordered };
}

/**
 * Compares two offline Helm render inventories to detect retained v1 Services whose
 * explicitly declared primary IP family (`ipFamilies[0]`) changed.
 *
 * Does not inspect IP addresses, infer cluster defaults, or conflate primary family
 * changes with secondary family additions/removals, policy changes, or port/selector drift.
 */
export function compareHelmServiceAddressFamily(input: {
  readonly before: HelmRenderInventory;
  readonly after: HelmRenderInventory;
  readonly beforeObservations: readonly HelmServiceAddressFamilyObservation[];
  readonly afterObservations: readonly HelmServiceAddressFamilyObservation[];
}): HelmServiceAddressFamilyResult {
  if (!input || !input.before || !input.after) throw new Error('invalid normalized input');

  const beforeInv = indexInventory(input.before);
  const afterInv = indexInventory(input.after);
  if (input.before.chart.name !== input.after.chart.name)
    throw new Error('invalid normalized input');

  if (input.before.completeness !== 'complete' || input.after.completeness !== 'complete') {
    return {
      schemaVersion: 'helm-service-address-family/v1',
      status: 'inconclusive',
      primaryFamilyChanges: [],
      secondaryFamilyChanges: [],
      unassessed: [],
      diagnostics: [
        {
          code: 'render-unavailable',
          beforeCompleteness: input.before.completeness,
          afterCompleteness: input.after.completeness,
          evidenceLevel: 'static_tool',
        },
      ],
      evidenceCeiling: 'static_tool',
    };
  }

  const beforeObs = indexObservations(beforeInv, input.beforeObservations);
  const afterObs = indexObservations(afterInv, input.afterObservations);

  const retainedIds = [...afterInv.byIdentity.keys()]
    .filter((id) => {
      const prior = beforeInv.byIdentity.get(id);
      const current = afterInv.byIdentity.get(id);
      return (
        prior !== undefined &&
        current !== undefined &&
        isServiceResource(prior) &&
        isServiceResource(current)
      );
    })
    .sort(compareIds);

  const primaryFamilyChanges: HelmServicePrimaryFamilyChange[] = [];
  const secondaryFamilyChanges: HelmServiceSecondaryFamilyChange[] = [];
  const unassessed: HelmServiceAddressFamilyUnassessed[] = [];

  for (const id of retainedIds) {
    const priorResource = beforeInv.byIdentity.get(id)!;
    const currentResource = afterInv.byIdentity.get(id)!;
    const prior = beforeObs.get(id);
    const current = afterObs.get(id);
    const base = {
      ...identityFields(currentResource),
      beforeSource: { ...priorResource.source },
      afterSource: { ...currentResource.source },
      evidenceLevel: 'static_tool' as const,
    };

    if (!prior && !current) {
      unassessed.push({ code: 'render-data-unavailable', side: 'both', ...base });
      continue;
    }
    if (!current) {
      unassessed.push({ code: 'render-data-unavailable', side: 'after', ...base });
      continue;
    }
    if (!prior) {
      unassessed.push({ code: 'prior-render-data-unavailable', side: 'before', ...base });
      continue;
    }

    if (prior.serviceType === 'ExternalName' || current.serviceType === 'ExternalName') continue;

    const beforeClassified = classifyIpFamilies(prior.ipFamilies);
    const afterClassified = classifyIpFamilies(current.ipFamilies);

    if (beforeClassified.status !== 'valid' || afterClassified.status !== 'valid') {
      const beforeInvalid = beforeClassified.status !== 'valid';
      const afterInvalid = afterClassified.status !== 'valid';
      const code =
        afterClassified.status !== 'valid'
          ? afterClassified.status
          : beforeClassified.status !== 'valid'
            ? beforeClassified.status
            : 'unknown-ip-family';
      unassessed.push({
        code,
        side: beforeInvalid && afterInvalid ? 'both' : beforeInvalid ? 'before' : 'after',
        ...base,
      });
      continue;
    }

    if (beforeClassified.primary !== afterClassified.primary) {
      primaryFamilyChanges.push({
        code: 'service-primary-ip-family-changed',
        beforePrimaryFamily: beforeClassified.primary,
        afterPrimaryFamily: afterClassified.primary,
        beforeIpFamilies: [...beforeClassified.ipFamilies],
        afterIpFamilies: [...afterClassified.ipFamilies],
        ...base,
      });
      continue;
    }

    if (afterClassified.ipFamilies.length > beforeClassified.ipFamilies.length) {
      secondaryFamilyChanges.push({
        code: 'service-secondary-ip-family-added',
        primaryFamily: afterClassified.primary,
        beforeIpFamilies: [...beforeClassified.ipFamilies],
        afterIpFamilies: [...afterClassified.ipFamilies],
        ...base,
      });
    } else if (afterClassified.ipFamilies.length < beforeClassified.ipFamilies.length) {
      secondaryFamilyChanges.push({
        code: 'service-secondary-ip-family-removed',
        primaryFamily: afterClassified.primary,
        beforeIpFamilies: [...beforeClassified.ipFamilies],
        afterIpFamilies: [...afterClassified.ipFamilies],
        ...base,
      });
    }
  }

  return {
    schemaVersion: 'helm-service-address-family/v1',
    status: 'complete',
    primaryFamilyChanges,
    secondaryFamilyChanges,
    unassessed,
    diagnostics: [],
    evidenceCeiling: 'static_tool',
  };
}
