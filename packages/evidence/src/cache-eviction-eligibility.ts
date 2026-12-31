export const CACHE_EVICTION_ELIGIBILITY_VERSION = '1.0.0';

type EvictionMode = 'expiry-only' | 'capacity-based' | 'no-eviction' | 'unknown';
type Capacity = 'bounded' | 'unlimited' | 'unknown';
type Expiry = 'expiring' | 'non-expiring' | 'unknown';

interface Source {
  readonly file: string;
  readonly line?: number;
}

interface CapacityEntry {
  readonly environment: string;
  readonly resource: string;
  readonly capacity: Capacity;
  readonly source: Source;
}

interface PolicyEntry {
  readonly environment: string;
  readonly resource: string;
  readonly currentMode: EvictionMode;
  readonly proposedMode: EvictionMode;
  readonly source: Source;
}

interface FamilyEntry {
  readonly name: string;
  readonly expiry: Expiry;
  readonly source: Source;
}

interface InventoryEntry {
  readonly environment: string;
  readonly resource: string;
  readonly complete: boolean;
  readonly source: Source;
  readonly families: readonly FamilyEntry[];
}

export interface CacheEvictionEligibilitySource extends Source {
  readonly role: 'capacity' | 'policy' | 'inventory' | 'family';
}

export interface CacheEvictionEligibilityObservation {
  readonly code:
    | 'eligible'
    | 'no-eligible-entries'
    | 'unlimited'
    | 'explicit-no-eviction'
    | 'expiry-only-without-expiring-families'
    | 'evidence-incomplete';
  readonly environment: string;
  readonly resource: string;
  readonly currentMode: EvictionMode;
  readonly proposedMode: EvictionMode;
  readonly policyChanged: boolean;
  readonly familyCount?: number;
  readonly expiringFamilyCount?: number;
  readonly evidenceGaps: readonly string[];
  readonly sources: readonly CacheEvictionEligibilitySource[];
  readonly evidenceLevel: 'model_inferred';
}

export interface CacheEvictionEligibilityResult {
  readonly version: typeof CACHE_EVICTION_ELIGIBILITY_VERSION;
  readonly observations: readonly CacheEvictionEligibilityObservation[];
}

const MAX_ENTRIES = 1000;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
const MODES = new Set<EvictionMode>(['expiry-only', 'capacity-based', 'no-eviction', 'unknown']);
const CAPACITIES = new Set<Capacity>(['bounded', 'unlimited', 'unknown']);
const EXPIRIES = new Set<Expiry>(['expiring', 'non-expiring', 'unknown']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(): never {
  throw new Error('invalid normalized cache eviction eligibility input');
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function identity(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128 && IDENTIFIER.test(value);
}

function source(value: unknown): Source {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'file' && key !== 'line'))
    fail();
  if (typeof value.file !== 'string' || !value.file.trim() || value.file.length > 1024) fail();
  if (value.line !== undefined && (!Number.isSafeInteger(value.line) || (value.line as number) < 1))
    fail();
  return { file: value.file, ...(value.line === undefined ? {} : { line: value.line as number }) };
}

function scoped(value: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (!isRecord(value) || Object.keys(value).some((key) => !allowed.includes(key))) fail();
  if (!identity(value.environment) || !identity(value.resource)) fail();
  return value;
}

function entries<T>(value: unknown, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > MAX_ENTRIES) fail();
  return value.map(parse);
}

function parseCapacities(value: unknown): CapacityEntry[] {
  return entries(value, (item) => {
    const row = scoped(item, ['environment', 'resource', 'capacity', 'source']);
    if (!CAPACITIES.has(row.capacity as Capacity)) fail();
    return {
      environment: row.environment as string,
      resource: row.resource as string,
      capacity: row.capacity as Capacity,
      source: source(row.source),
    };
  });
}

function parsePolicies(value: unknown): PolicyEntry[] {
  return entries(value, (item) => {
    const row = scoped(item, ['environment', 'resource', 'currentMode', 'proposedMode', 'source']);
    if (!MODES.has(row.currentMode as EvictionMode) || !MODES.has(row.proposedMode as EvictionMode))
      fail();
    return {
      environment: row.environment as string,
      resource: row.resource as string,
      currentMode: row.currentMode as EvictionMode,
      proposedMode: row.proposedMode as EvictionMode,
      source: source(row.source),
    };
  });
}

function parseInventories(value: unknown): InventoryEntry[] {
  let familyTotal = 0;
  return entries(value, (item) => {
    const row = scoped(item, ['environment', 'resource', 'complete', 'source', 'families']);
    if (typeof row.complete !== 'boolean') fail();
    const families = entries(row.families, (family) => {
      if (
        !isRecord(family) ||
        Object.keys(family).some((key) => !['name', 'expiry', 'source'].includes(key))
      )
        fail();
      if (!identity(family.name) || !EXPIRIES.has(family.expiry as Expiry)) fail();
      return { name: family.name, expiry: family.expiry as Expiry, source: source(family.source) };
    });
    if (new Set(families.map(({ name }) => name)).size !== families.length) fail();
    familyTotal += families.length;
    if (familyTotal > MAX_ENTRIES) fail();
    return {
      environment: row.environment as string,
      resource: row.resource as string,
      complete: row.complete,
      source: source(row.source),
      families,
    };
  });
}

function key(environment: string, resource: string): string {
  return JSON.stringify([environment, resource]);
}

function uniqueByScope<T extends { environment: string; resource: string }>(
  values: T[],
): Map<string, T> {
  const result = new Map<string, T>();
  for (const value of values) {
    const id = key(value.environment, value.resource);
    if (result.has(id)) fail();
    result.set(id, value);
  }
  return result;
}

/** Joins bounded normalized observations without inspecting cache keys or predicting runtime pressure. */
export function reviewCacheEvictionEligibility(input: unknown): CacheEvictionEligibilityResult {
  if (
    !isRecord(input) ||
    Object.keys(input).some((key) => !['capacities', 'policies', 'inventories'].includes(key))
  )
    fail();
  const capacities = uniqueByScope(parseCapacities(input.capacities));
  const policies = uniqueByScope(parsePolicies(input.policies));
  const inventories = uniqueByScope(parseInventories(input.inventories));
  const scopes = [
    ...new Set([...capacities.keys(), ...policies.keys(), ...inventories.keys()]),
  ].sort(compare);
  const observations: CacheEvictionEligibilityObservation[] = scopes.map((id) => {
    const capacity = capacities.get(id);
    const policy = policies.get(id);
    const inventory = inventories.get(id);
    const scope = capacity ?? policy ?? inventory!;
    const { environment, resource } = scope;
    const currentMode = policy?.currentMode ?? 'unknown';
    const proposedMode = policy?.proposedMode ?? 'unknown';
    const policyChanged = !!policy && currentMode !== proposedMode;
    const sources: CacheEvictionEligibilitySource[] = [
      ...(capacity ? [{ role: 'capacity' as const, ...capacity.source }] : []),
      ...(policy ? [{ role: 'policy' as const, ...policy.source }] : []),
      ...(inventory ? [{ role: 'inventory' as const, ...inventory.source }] : []),
      ...(inventory?.families.map((family) => ({ role: 'family' as const, ...family.source })) ??
        []),
    ].sort(
      (a, b) => compare(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || compare(a.role, b.role),
    );
    const evidenceGaps: string[] = [];
    if (!capacity) evidenceGaps.push('capacity-observation-missing');
    if (!policy) evidenceGaps.push('eviction-policy-missing');
    if (!inventory) evidenceGaps.push('family-inventory-missing');
    else if (!inventory.complete) evidenceGaps.push('family-inventory-incomplete');
    if (capacity?.capacity === 'unknown') evidenceGaps.push('capacity-unknown');
    if (policy?.currentMode === 'unknown' || policy?.proposedMode === 'unknown')
      evidenceGaps.push('eviction-mode-unknown');
    const familyCount = inventory?.families.length;
    const expiringFamilyCount = inventory?.families.filter(
      (family) => family.expiry === 'expiring',
    ).length;
    if (inventory?.families.some((family) => family.expiry === 'unknown'))
      evidenceGaps.push('family-expiry-unknown');

    let code: CacheEvictionEligibilityObservation['code'];
    if (evidenceGaps.length > 0) code = 'evidence-incomplete';
    else if (capacity!.capacity === 'unlimited') code = 'unlimited';
    else if (proposedMode === 'no-eviction') code = 'explicit-no-eviction';
    else if (proposedMode === 'expiry-only' && policyChanged && expiringFamilyCount === 0)
      code = 'expiry-only-without-expiring-families';
    else if (proposedMode === 'expiry-only')
      code = expiringFamilyCount! > 0 ? 'eligible' : 'no-eligible-entries';
    else if (proposedMode === 'capacity-based') code = 'eligible';
    else code = 'evidence-incomplete';

    return {
      code,
      environment,
      resource,
      currentMode,
      proposedMode,
      policyChanged,
      ...(familyCount === undefined ? {} : { familyCount }),
      ...(expiringFamilyCount === undefined ? {} : { expiringFamilyCount }),
      evidenceGaps,
      sources,
      evidenceLevel: 'model_inferred',
    };
  });
  return { version: CACHE_EVICTION_ELIGIBILITY_VERSION, observations };
}
