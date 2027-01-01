/** Offline comparison of caller-normalized Velero restore resource filters. */
export const VELERO_RESTORE_RESOURCE_FILTERS_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const REF_LIMIT = 10000;

export interface VeleroResourceIdentity {
  readonly group: string;
  readonly resource: string;
}

export interface VeleroRestoreCoordinate {
  readonly clusterId: string;
  readonly revision: string;
  readonly namespace: string;
  readonly name: string;
}

export interface VeleroRestoreDefinition extends VeleroRestoreCoordinate {
  readonly backupId: string;
  /** `*` or qualified `group/resource` entries are supported. */
  readonly includedResources: readonly string[];
  readonly excludedResources: readonly string[];
}

export interface VeleroRestoreResourceFiltersInput {
  readonly backupId: string;
  readonly backupResources: readonly VeleroResourceIdentity[];
  readonly previousRestore: VeleroRestoreDefinition;
  readonly currentRestore: VeleroRestoreDefinition;
}

export interface VeleroNewlyExcludedResourceKind extends VeleroResourceIdentity {
  readonly previousRestore: VeleroRestoreCoordinate;
  readonly currentRestore: VeleroRestoreCoordinate;
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroInconclusiveResourceKind extends VeleroResourceIdentity {
  readonly reason: 'unknown-selector' | 'conflicting-filters';
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroRestoreResourceFiltersReport {
  readonly checkerVersion: typeof VELERO_RESTORE_RESOURCE_FILTERS_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly newlyExcluded: readonly VeleroNewlyExcludedResourceKind[];
  readonly inconclusive: readonly VeleroInconclusiveResourceKind[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Inputs are caller-normalized declarations; this helper does not parse manifests or authenticate backup or restore provenance.',
  'Only `*` and fully qualified group/resource selectors are interpreted; aliases and other selector forms remain inconclusive.',
  'Resource selection is evaluated against the supplied backup inventory only and ignores namespace mapping and resource instances.',
  'Results are model_inferred configuration observations; they do not establish that a restore ran, succeeded, or recovered data.',
]);

const fail = (): never => {
  throw new Error('invalid normalized input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isDenseArray = (value: unknown): value is readonly unknown[] => {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
};
const isIdentifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
const identityKey = (value: VeleroResourceIdentity): string => `${value.group}/${value.resource}`;
const compareIdentity = (a: VeleroResourceIdentity, b: VeleroResourceIdentity): number =>
  compareText(identityKey(a), identityKey(b));
interface NormalizedSelectors {
  readonly qualified: ReadonlySet<string>;
  readonly wildcard: boolean;
  readonly hasUnknown: boolean;
}

function normalizeSelectors(value: unknown): NormalizedSelectors {
  if (!isDenseArray(value) || value.length > ITEM_LIMIT) return fail();
  const qualified = new Set<string>();
  let wildcard = false;
  let hasUnknown = false;
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0 || item.length > 257) return fail();
    if (item === '*') {
      wildcard = true;
      continue;
    }
    const parts = item.split('/');
    if (parts.length !== 2 || !isIdentifier(parts[0]) || !isIdentifier(parts[1])) {
      // Bare resource names are aliases; unknown syntaxes are not guessed.
      hasUnknown = true;
      continue;
    }
    qualified.add(`${parts[0]}/${parts[1]}`);
  }
  return { qualified, wildcard, hasUnknown };
}

function validateCoordinate(value: unknown): value is VeleroRestoreDefinition {
  return (
    isRecord(value) &&
    isIdentifier(value.clusterId) &&
    isIdentifier(value.revision) &&
    isIdentifier(value.namespace) &&
    isIdentifier(value.name) &&
    isIdentifier(value.backupId)
  );
}

/** Reports backed-up kinds selected by the previous restore and newly excluded by the current one. */
export function reviewVeleroRestoreResourceFilters(
  input: VeleroRestoreResourceFiltersInput,
): VeleroRestoreResourceFiltersReport {
  if (
    !isRecord(input) ||
    !isIdentifier(input.backupId) ||
    !isDenseArray(input.backupResources) ||
    input.backupResources.length > ITEM_LIMIT ||
    !validateCoordinate(input.previousRestore) ||
    !validateCoordinate(input.currentRestore) ||
    input.previousRestore.backupId !== input.backupId ||
    input.currentRestore.backupId !== input.backupId
  )
    return fail();

  const inventory: VeleroResourceIdentity[] = [];
  const inventoryKeys = new Set<string>();
  for (const resource of input.backupResources) {
    if (!isRecord(resource) || !isIdentifier(resource.group) || !isIdentifier(resource.resource))
      return fail();
    const identity = { group: resource.group, resource: resource.resource };
    const key = identityKey(identity);
    if (inventoryKeys.has(key)) return fail();
    inventoryKeys.add(key);
    inventory.push(identity);
  }
  const previousIncluded = normalizeSelectors(input.previousRestore.includedResources);
  const previousExcluded = normalizeSelectors(input.previousRestore.excludedResources);
  const currentIncluded = normalizeSelectors(input.currentRestore.includedResources);
  const currentExcluded = normalizeSelectors(input.currentRestore.excludedResources);
  const refs =
    input.previousRestore.includedResources.length +
    input.previousRestore.excludedResources.length +
    input.currentRestore.includedResources.length +
    input.currentRestore.excludedResources.length;
  if (refs > REF_LIMIT) return fail();

  const reportFor = (
    identity: VeleroResourceIdentity,
    included: NormalizedSelectors,
    excluded: NormalizedSelectors,
  ) => {
    const key = identityKey(identity);
    const isIncluded = included.wildcard || included.qualified.has(key);
    const isExcluded = excluded.wildcard || excluded.qualified.has(key);
    const aliasCouldMatch = included.hasUnknown || excluded.hasUnknown;
    const conflicting =
      (included.qualified.has(key) && excluded.qualified.has(key)) ||
      (included.wildcard && excluded.wildcard);
    return {
      selected: isIncluded && !isExcluded,
      excluded: isExcluded,
      unknown: aliasCouldMatch || conflicting,
      reason: aliasCouldMatch ? ('unknown-selector' as const) : ('conflicting-filters' as const),
    };
  };

  inventory.sort(compareIdentity);
  const newlyExcluded: VeleroNewlyExcludedResourceKind[] = [];
  const inconclusive: VeleroInconclusiveResourceKind[] = [];
  for (const identity of inventory) {
    const before = reportFor(identity, previousIncluded, previousExcluded);
    const after = reportFor(identity, currentIncluded, currentExcluded);
    if (before.unknown || after.unknown) {
      if (before.selected || after.selected || after.excluded || before.unknown || after.unknown)
        inconclusive.push({
          ...identity,
          reason: after.unknown ? after.reason : before.reason,
          evidenceLevel: 'model_inferred',
        });
    } else if (before.selected && !after.selected) {
      newlyExcluded.push({
        ...identity,
        previousRestore: {
          clusterId: input.previousRestore.clusterId,
          revision: input.previousRestore.revision,
          namespace: input.previousRestore.namespace,
          name: input.previousRestore.name,
        },
        currentRestore: {
          clusterId: input.currentRestore.clusterId,
          revision: input.currentRestore.revision,
          namespace: input.currentRestore.namespace,
          name: input.currentRestore.name,
        },
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return {
    checkerVersion: VELERO_RESTORE_RESOURCE_FILTERS_VERSION,
    evidenceLevel: 'model_inferred',
    newlyExcluded,
    inconclusive,
    limitations: [...LIMITATIONS],
  };
}
