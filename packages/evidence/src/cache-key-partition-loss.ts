/** Compares caller-normalized cache key identifiers without reading cache contents. */
export const CACHE_KEY_PARTITION_LOSS_VERSION = '1.0.0';

const ENTRY_LIMIT = 10_000;
const IDENTIFIER_LIMIT = 256;
const IDENTIFIERS_PER_ENTRY_LIMIT = 512;

export interface CacheKeyDefinition {
  readonly cacheIdentity: string;
  readonly operationIdentity: string;
  readonly variantIdentity: string;
  /** Caller-declared dimensions required to distinguish entries. */
  readonly requiredDimensions: readonly string[];
  /** Ordered normalized identifiers that contribute to the key. */
  readonly keyComponents: readonly string[];
  /** Dimensions retained by the enclosing partition for this key variant. */
  readonly partitionDimensions: readonly string[];
  /** True when dynamic composition prevents a complete identifier inventory. */
  readonly unresolvedDynamicComposition?: boolean;
}

export type CacheKeyInventory =
  | { readonly status: 'complete'; readonly definitions: readonly CacheKeyDefinition[] }
  | { readonly status: 'omitted' | 'parse_failed' };

export interface CacheKeyPartitionLossInput {
  readonly before: CacheKeyInventory;
  readonly after: CacheKeyInventory;
}

export interface CacheKeyPartitionLossDiagnostic {
  readonly code: 'required-dimension-dropped';
  readonly cacheIdentity: string;
  readonly operationIdentity: string;
  readonly variantIdentity: string;
  readonly dimensionIdentifier: string;
  readonly evidenceLevel: 'model_inferred';
}

export type CacheKeyPartitionLossResult =
  | {
      readonly validatorVersion: typeof CACHE_KEY_PARTITION_LOSS_VERSION;
      readonly status: 'compared';
      readonly evidenceLevel: 'model_inferred';
      readonly diagnostics: readonly CacheKeyPartitionLossDiagnostic[];
    }
  | {
      readonly validatorVersion: typeof CACHE_KEY_PARTITION_LOSS_VERSION;
      readonly status: 'incomplete';
      readonly evidenceLevel: 'model_inferred';
      readonly unavailable: readonly ('before' | 'after')[];
      readonly diagnostics: readonly [];
    };

const invalid = (): never => {
  throw new Error('invalid normalized cache key input');
};
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function validIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= IDENTIFIER_LIMIT &&
    value.trim() === value &&
    /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(value)
  );
}

function identityKey(
  entry: Pick<CacheKeyDefinition, 'cacheIdentity' | 'operationIdentity' | 'variantIdentity'>,
): string {
  return JSON.stringify([entry.cacheIdentity, entry.operationIdentity, entry.variantIdentity]);
}

function normalizeIdentifiers(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > IDENTIFIERS_PER_ENTRY_LIMIT) return invalid();
  const seen = new Set<string>();
  for (const identifier of value) {
    if (!validIdentifier(identifier) || seen.has(identifier)) return invalid();
    seen.add(identifier);
  }
  return [...value];
}

function normalizeInventory(
  value: unknown,
):
  | { readonly status: 'complete'; readonly definitions: ReadonlyMap<string, CacheKeyDefinition> }
  | { readonly status: 'omitted' | 'parse_failed' } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const record = value as Record<string, unknown>;
  if (record.status === 'omitted' || record.status === 'parse_failed')
    return { status: record.status };
  if (
    record.status !== 'complete' ||
    !Array.isArray(record.definitions) ||
    record.definitions.length > ENTRY_LIMIT
  )
    return invalid();

  const definitions = new Map<string, CacheKeyDefinition>();
  for (const candidate of record.definitions) {
    if (
      !candidate ||
      typeof candidate !== 'object' ||
      Array.isArray(candidate) ||
      !validIdentifier(candidate.cacheIdentity) ||
      !validIdentifier(candidate.operationIdentity) ||
      !validIdentifier(candidate.variantIdentity) ||
      (candidate.unresolvedDynamicComposition !== undefined &&
        typeof candidate.unresolvedDynamicComposition !== 'boolean')
    )
      return invalid();
    const requiredDimensions = normalizeIdentifiers(candidate.requiredDimensions);
    const keyComponents = normalizeIdentifiers(candidate.keyComponents);
    const partitionDimensions = normalizeIdentifiers(candidate.partitionDimensions);
    const key = identityKey(candidate);
    if (definitions.has(key)) return invalid();
    definitions.set(key, {
      cacheIdentity: candidate.cacheIdentity,
      operationIdentity: candidate.operationIdentity,
      variantIdentity: candidate.variantIdentity,
      requiredDimensions,
      keyComponents,
      partitionDimensions,
      ...(candidate.unresolvedDynamicComposition === true
        ? { unresolvedDynamicComposition: true }
        : {}),
    });
  }
  return { status: 'complete', definitions };
}

/** Caller supplies normalized identifiers and stable cache, operation and variant identities. */
export function compareCacheKeyPartitionLoss(
  input: CacheKeyPartitionLossInput,
): CacheKeyPartitionLossResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  const unavailable: ('before' | 'after')[] = [];
  if (before.status !== 'complete') unavailable.push('before');
  if (after.status !== 'complete') unavailable.push('after');
  if (unavailable.length > 0) {
    return {
      validatorVersion: CACHE_KEY_PARTITION_LOSS_VERSION,
      status: 'incomplete',
      evidenceLevel: 'model_inferred',
      unavailable,
      diagnostics: [],
    };
  }

  if (before.status !== 'complete' || after.status !== 'complete') return invalid();
  const prior = before.definitions;
  const current = after.definitions;
  const dynamicUnavailable: ('before' | 'after')[] = [];
  if ([...prior.values()].some((entry) => entry.unresolvedDynamicComposition))
    dynamicUnavailable.push('before');
  if ([...current.values()].some((entry) => entry.unresolvedDynamicComposition))
    dynamicUnavailable.push('after');
  if (dynamicUnavailable.length > 0) {
    return {
      validatorVersion: CACHE_KEY_PARTITION_LOSS_VERSION,
      status: 'incomplete',
      evidenceLevel: 'model_inferred',
      unavailable: dynamicUnavailable,
      diagnostics: [],
    };
  }

  const diagnostics: CacheKeyPartitionLossDiagnostic[] = [];
  for (const [key, previous] of prior) {
    const next = current.get(key);
    if (!next) continue;
    const previouslyContributed = new Set([
      ...previous.keyComponents,
      ...previous.partitionDimensions,
    ]);
    const nowContributed = new Set([...next.keyComponents, ...next.partitionDimensions]);
    for (const dimensionIdentifier of previous.requiredDimensions) {
      if (
        previouslyContributed.has(dimensionIdentifier) &&
        !nowContributed.has(dimensionIdentifier)
      ) {
        diagnostics.push({
          code: 'required-dimension-dropped',
          cacheIdentity: previous.cacheIdentity,
          operationIdentity: previous.operationIdentity,
          variantIdentity: previous.variantIdentity,
          dimensionIdentifier,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  diagnostics.sort(
    (a, b) =>
      compareStrings(a.cacheIdentity, b.cacheIdentity) ||
      compareStrings(a.operationIdentity, b.operationIdentity) ||
      compareStrings(a.variantIdentity, b.variantIdentity) ||
      compareStrings(a.dimensionIdentifier, b.dimensionIdentifier),
  );
  return {
    validatorVersion: CACHE_KEY_PARTITION_LOSS_VERSION,
    status: 'compared',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
