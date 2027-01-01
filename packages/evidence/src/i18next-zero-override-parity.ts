/**
 * Offline comparison for loss of explicit i18next zero overrides in retained
 * locales and namespaces using caller-supplied plural selection and
 * configured context/plural separators. Emits deterministic static_tool
 * diagnostics with lookup identity and winning keys only (no translation text
 * or runtime calls).
 */

export const I18NEXT_ZERO_OVERRIDE_PARITY_VERSION = '1.0.0';

export const I18NEXT_ZERO_OVERRIDE_PARITY_LIMITS = {
  maxPluralSelections: 5_000,
  maxLookups: 10_000,
  maxInventories: 500,
  maxKeysPerInventory: 20_000,
  maxStringLength: 1_024,
  maxTotalCharacters: 1_000_000,
  maxDiagnostics: 20_000,
} as const;

export interface I18nextZeroOverrideSeparators {
  readonly contextSeparator: string;
  readonly pluralSeparator: string;
}

export interface I18nextPluralSelection {
  readonly locale: string;
  /** Finite numeric count evaluated by the caller's plural rules. */
  readonly count: number;
  /** Ordinary plural category selected for this locale and count. */
  readonly category: string;
}

export interface I18nextZeroOverrideLookup {
  readonly locale: string;
  readonly namespace: string;
  readonly baseKey: string;
  /** Optional context value; omit or empty string means uncontextualized lookup. */
  readonly context?: string;
  /** Optional known numeric count; only count === 0 is evaluated for zero overrides. */
  readonly count?: number;
}

export interface I18nextZeroOverrideInventory {
  readonly locale: string;
  readonly namespace: string;
  /** True only when `keys` contains every key in this locale/namespace. */
  readonly complete: boolean;
  /** Exact keys present in this locale/namespace. Opaque strings; never translation values. */
  readonly keys: readonly string[];
}

export interface I18nextZeroOverrideParityInput {
  readonly file: string;
  readonly separators: I18nextZeroOverrideSeparators;
  readonly pluralSelections: readonly I18nextPluralSelection[];
  readonly lookups: readonly I18nextZeroOverrideLookup[];
  readonly before: readonly I18nextZeroOverrideInventory[];
  readonly after: readonly I18nextZeroOverrideInventory[];
}

export type I18nextZeroOverrideDiagnosticCode =
  | 'zero-override-lost-to-plural-fallback'
  | 'zero-override-lost-unresolved'
  | 'unknown-zero-override'
  | 'missing-plural-selection';

export interface I18nextZeroOverrideDiagnostic {
  readonly code: I18nextZeroOverrideDiagnosticCode;
  readonly locale: string;
  readonly namespace: string;
  readonly baseKey: string;
  readonly context?: string;
  readonly count?: number;
  readonly ordinaryCategory?: string;
  readonly beforeWinningKey?: string;
  readonly afterWinningKey?: string;
  readonly reason?: string;
}

export interface I18nextZeroOverrideParityResult {
  readonly file: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly I18nextZeroOverrideDiagnostic[];
}

interface NormalizedCandidate {
  readonly key: string;
  readonly kind: 'zero-override' | 'ordinary-plural';
}

interface NormalizedInventory {
  readonly complete: boolean;
  readonly keys: ReadonlySet<string>;
}

type Resolution =
  | { readonly status: 'found'; readonly key: string; readonly kind: NormalizedCandidate['kind'] }
  | { readonly status: 'unresolved' }
  | { readonly status: 'unknown'; readonly reason: 'missing' | 'incomplete' };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}

function denseArray(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
  }
}

function boundedString(value: unknown, allowEmpty = false): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > I18NEXT_ZERO_OVERRIDE_PARITY_LIMITS.maxStringLength) {
    throw new Error('resource limit');
  }
  if (!allowEmpty && !value.trim()) throw new Error('invalid input');
  return value;
}

function boundedSeparator(value: unknown): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > I18NEXT_ZERO_OVERRIDE_PARITY_LIMITS.maxStringLength) {
    throw new Error('resource limit');
  }
  if (value.length === 0) throw new Error('invalid input');
  return value;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function inventoryId(locale: string, namespace: string): string {
  return JSON.stringify([locale, namespace]);
}

function selectionId(locale: string, count: number): string {
  return JSON.stringify([locale, count === 0 ? 0 : count]);
}

function lookupIdentity(lookup: I18nextZeroOverrideLookup): string {
  return JSON.stringify([
    lookup.locale,
    lookup.namespace,
    lookup.baseKey,
    lookup.context ?? '',
    lookup.count ?? null,
  ]);
}

function buildCandidates(
  lookup: I18nextZeroOverrideLookup,
  separators: I18nextZeroOverrideSeparators,
  ordinaryCategory: string,
): readonly NormalizedCandidate[] {
  const candidates: NormalizedCandidate[] = [];
  const hasContext = lookup.context !== undefined && lookup.context.length > 0;
  const zeroSuffix = `${separators.pluralSeparator}zero`;
  const ordinarySuffix = `${separators.pluralSeparator}${ordinaryCategory}`;

  if (hasContext) {
    const contextBase = `${lookup.baseKey}${separators.contextSeparator}${lookup.context}`;
    candidates.push({ key: `${contextBase}${zeroSuffix}`, kind: 'zero-override' });
    candidates.push({ key: `${contextBase}${ordinarySuffix}`, kind: 'ordinary-plural' });
  }

  candidates.push({ key: `${lookup.baseKey}${zeroSuffix}`, kind: 'zero-override' });
  candidates.push({ key: `${lookup.baseKey}${ordinarySuffix}`, kind: 'ordinary-plural' });

  return candidates;
}

function resolveLookup(
  inventory: NormalizedInventory | undefined,
  candidates: readonly NormalizedCandidate[],
): Resolution {
  if (!inventory) {
    return { status: 'unknown', reason: 'missing' };
  }
  for (const candidate of candidates) {
    if (inventory.keys.has(candidate.key)) {
      return { status: 'found', key: candidate.key, kind: candidate.kind };
    }
    if (!inventory.complete) {
      return { status: 'unknown', reason: 'incomplete' };
    }
  }
  return { status: 'unresolved' };
}

function normalizeInventories(
  raw: unknown,
  addCharacters: (count: number) => void,
): Map<string, NormalizedInventory> {
  denseArray(raw);
  if (raw.length > I18NEXT_ZERO_OVERRIDE_PARITY_LIMITS.maxInventories) {
    throw new Error('resource limit');
  }
  const map = new Map<string, NormalizedInventory>();
  for (const item of raw) {
    if (!isPlainObject(item)) throw new Error('invalid input');
    const locale = boundedString(item.locale);
    const namespace = boundedString(item.namespace);
    addCharacters(locale.length + namespace.length);
    if (typeof item.complete !== 'boolean') throw new Error('invalid input');
    denseArray(item.keys);
    if (item.keys.length > I18NEXT_ZERO_OVERRIDE_PARITY_LIMITS.maxKeysPerInventory) {
      throw new Error('resource limit');
    }
    const id = inventoryId(locale, namespace);
    if (map.has(id)) throw new Error('duplicate inventory');
    const keys = new Set<string>();
    for (const rawKey of item.keys) {
      const key = boundedString(rawKey, true);
      addCharacters(key.length);
      keys.add(key);
    }
    map.set(id, { complete: item.complete, keys });
  }
  return map;
}

export function checkI18nextZeroOverrideParity(
  input: I18nextZeroOverrideParityInput,
): I18nextZeroOverrideParityResult {
  if (!isPlainObject(input)) throw new Error('invalid input');
  const file = boundedString(input.file);
  if (!isPlainObject(input.separators)) throw new Error('invalid input');
  const separators: I18nextZeroOverrideSeparators = {
    contextSeparator: boundedSeparator(input.separators.contextSeparator),
    pluralSeparator: boundedSeparator(input.separators.pluralSeparator),
  };

  let characters =
    file.length + separators.contextSeparator.length + separators.pluralSeparator.length;
  const addCharacters = (count: number): void => {
    characters += count;
    if (characters > I18NEXT_ZERO_OVERRIDE_PARITY_LIMITS.maxTotalCharacters) {
      throw new Error('resource limit');
    }
  };
  if (characters > I18NEXT_ZERO_OVERRIDE_PARITY_LIMITS.maxTotalCharacters) {
    throw new Error('resource limit');
  }

  denseArray(input.pluralSelections);
  denseArray(input.lookups);
  if (
    input.pluralSelections.length > I18NEXT_ZERO_OVERRIDE_PARITY_LIMITS.maxPluralSelections ||
    input.lookups.length > I18NEXT_ZERO_OVERRIDE_PARITY_LIMITS.maxLookups
  ) {
    throw new Error('resource limit');
  }

  const selections = new Map<string, string>();
  for (const raw of input.pluralSelections) {
    if (!isPlainObject(raw)) throw new Error('invalid input');
    const locale = boundedString(raw.locale);
    if (typeof raw.count !== 'number' || !Number.isFinite(raw.count)) {
      throw new Error('invalid input');
    }
    const category = boundedString(raw.category);
    addCharacters(locale.length + category.length);
    const id = selectionId(locale, raw.count);
    const existing = selections.get(id);
    if (existing !== undefined && existing !== category) {
      throw new Error('conflicting plural selection');
    }
    selections.set(id, category);
  }

  const lookups = new Map<string, I18nextZeroOverrideLookup>();
  for (const raw of input.lookups) {
    if (!isPlainObject(raw)) throw new Error('invalid input');
    const locale = boundedString(raw.locale);
    const namespace = boundedString(raw.namespace);
    const baseKey = boundedString(raw.baseKey, true);
    const context = raw.context === undefined ? undefined : boundedString(raw.context, true);
    let count: number | undefined;
    if (raw.count !== undefined) {
      if (typeof raw.count !== 'number' || !Number.isFinite(raw.count)) {
        throw new Error('invalid input');
      }
      count = raw.count === 0 ? 0 : raw.count;
    }
    addCharacters(locale.length + namespace.length + baseKey.length + (context?.length ?? 0));
    const normalized: I18nextZeroOverrideLookup = {
      locale,
      namespace,
      baseKey,
      ...(context !== undefined ? { context } : {}),
      ...(count !== undefined ? { count } : {}),
    };
    lookups.set(lookupIdentity(normalized), normalized);
  }

  const before = normalizeInventories(input.before, addCharacters);
  const after = normalizeInventories(input.after, addCharacters);

  const diagnostics: I18nextZeroOverrideDiagnostic[] = [];
  let inconclusive = false;
  const append = (diagnostic: I18nextZeroOverrideDiagnostic): void => {
    if (diagnostics.length >= I18NEXT_ZERO_OVERRIDE_PARITY_LIMITS.maxDiagnostics) {
      throw new Error('resource limit');
    }
    diagnostics.push(diagnostic);
  };

  const sortedLookups = [...lookups.values()].sort((a, b) =>
    compare(lookupIdentity(a), lookupIdentity(b)),
  );

  for (const lookup of sortedLookups) {
    if (lookup.count !== 0) {
      continue;
    }

    const identity = {
      locale: lookup.locale,
      namespace: lookup.namespace,
      baseKey: lookup.baseKey,
      ...(lookup.context !== undefined ? { context: lookup.context } : {}),
      count: 0,
    };

    const ordinaryCategory = selections.get(selectionId(lookup.locale, 0));
    if (ordinaryCategory === undefined) {
      inconclusive = true;
      append({
        code: 'missing-plural-selection',
        ...identity,
        reason: 'plural-selection-missing-for-zero',
      });
      continue;
    }

    if (ordinaryCategory === 'zero') {
      continue;
    }

    const candidates = buildCandidates(lookup, separators, ordinaryCategory);
    const id = inventoryId(lookup.locale, lookup.namespace);
    const beforeResolution = resolveLookup(before.get(id), candidates);

    if (beforeResolution.status === 'unknown') {
      inconclusive = true;
      append({
        code: 'unknown-zero-override',
        ...identity,
        ordinaryCategory,
        reason:
          beforeResolution.reason === 'missing'
            ? 'missing-before-inventory'
            : 'incomplete-before-inventory',
      });
      continue;
    }

    if (beforeResolution.status !== 'found' || beforeResolution.kind !== 'zero-override') {
      continue;
    }

    const afterResolution = resolveLookup(after.get(id), candidates);
    if (afterResolution.status === 'unknown') {
      inconclusive = true;
      append({
        code: 'unknown-zero-override',
        ...identity,
        ordinaryCategory,
        beforeWinningKey: beforeResolution.key,
        reason:
          afterResolution.reason === 'missing'
            ? 'missing-after-inventory'
            : 'incomplete-after-inventory',
      });
      continue;
    }

    if (afterResolution.status === 'unresolved') {
      append({
        code: 'zero-override-lost-unresolved',
        ...identity,
        ordinaryCategory,
        beforeWinningKey: beforeResolution.key,
      });
      continue;
    }

    if (afterResolution.kind === 'ordinary-plural') {
      append({
        code: 'zero-override-lost-to-plural-fallback',
        ...identity,
        ordinaryCategory,
        beforeWinningKey: beforeResolution.key,
        afterWinningKey: afterResolution.key,
      });
    }
  }

  diagnostics.sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b)));

  return {
    file,
    validatorVersion: I18NEXT_ZERO_OVERRIDE_PARITY_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
