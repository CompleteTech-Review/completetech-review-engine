/** Offline precedence check for caller-declared ordered i18next fallback key arrays. */

export const I18NEXT_ARRAY_FALLBACK_PRECEDENCE_VERSION = '1.0.0';

export const I18NEXT_ARRAY_FALLBACK_PRECEDENCE_LIMITS = {
  maxCallSites: 5_000,
  maxKeysPerCallSite: 64,
  maxCatalogs: 500,
  maxEntriesPerCatalog: 20_000,
  maxStringLength: 1_024,
  maxTotalCharacters: 1_000_000,
  maxDiagnostics: 20_000,
} as const;

export type I18nextFallbackEmptyValuePolicy = 'skip-empty' | 'accept-empty';

export type I18nextFallbackEntryOutcome = 'present' | 'empty' | 'missing' | 'unknown';

export interface I18nextFallbackCallSite {
  readonly id: string;
  readonly file?: string;
  readonly line?: number;
  readonly locale: string;
  readonly namespace: string;
  /** Caller-declared ordered fallback keys. Keys are opaque strings; periods are literal. */
  readonly keys: readonly string[];
  readonly emptyValuePolicy: I18nextFallbackEmptyValuePolicy;
}

export interface I18nextFallbackCatalogEntry {
  readonly key: string;
  readonly outcome: I18nextFallbackEntryOutcome;
}

export interface I18nextFallbackCatalog {
  readonly locale: string;
  readonly namespace: string;
  readonly complete: boolean;
  readonly entries: readonly I18nextFallbackCatalogEntry[];
}

export interface I18nextFallbackRevision {
  readonly callSites: readonly I18nextFallbackCallSite[];
  readonly catalogs: readonly I18nextFallbackCatalog[];
}

export interface I18nextArrayFallbackPrecedenceInput {
  readonly base: I18nextFallbackRevision;
  readonly head: I18nextFallbackRevision;
}

export type I18nextFallbackSelectionStatus = 'selected' | 'exhausted' | 'inconclusive';

export interface I18nextFallbackSide {
  readonly locale: string;
  readonly namespace: string;
  readonly emptyValuePolicy: I18nextFallbackEmptyValuePolicy;
  readonly status: I18nextFallbackSelectionStatus;
  readonly key?: string;
  readonly position?: number;
  readonly unknownCandidateKey?: string;
  readonly unknownCandidatePosition?: number;
}

export type I18nextArrayFallbackDiagnosticCode =
  | 'earlier-key-masked-selection'
  | 'later-fallback-forced'
  | 'selected-key-changed'
  | 'fallback-exhausted'
  | 'fallback-recovered'
  | 'inconclusive-fallback';

export interface I18nextArrayFallbackDiagnostic {
  readonly code: I18nextArrayFallbackDiagnosticCode;
  readonly callSiteId: string;
  readonly file?: string;
  readonly line?: number;
  readonly previous: I18nextFallbackSide;
  readonly current: I18nextFallbackSide;
}

export interface I18nextArrayFallbackPrecedenceResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly I18nextArrayFallbackDiagnostic[];
}

const VALID_EMPTY_VALUE_POLICIES = new Set<string>(['skip-empty', 'accept-empty']);
const VALID_ENTRY_OUTCOMES = new Set<string>(['present', 'empty', 'missing', 'unknown']);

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
  for (let i = 0; i < value.length; i++)
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
}

function boundedString(value: unknown, budget: { characters: number }, allowEmpty = false): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > I18NEXT_ARRAY_FALLBACK_PRECEDENCE_LIMITS.maxStringLength)
    throw new Error('resource limit');
  if (!allowEmpty && !value.trim()) throw new Error('invalid input');
  budget.characters += value.length;
  if (budget.characters > I18NEXT_ARRAY_FALLBACK_PRECEDENCE_LIMITS.maxTotalCharacters)
    throw new Error('resource limit');
  return value;
}

function positiveInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1)
    throw new Error('invalid input');
  return value;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function catalogIdentity(locale: string, namespace: string): string {
  return JSON.stringify([locale, namespace]);
}

interface NormalizedCatalog {
  readonly complete: boolean;
  readonly entries: ReadonlyMap<string, I18nextFallbackEntryOutcome>;
}

interface NormalizedRevision {
  readonly callSites: ReadonlyMap<string, I18nextFallbackCallSite>;
  readonly catalogs: ReadonlyMap<string, NormalizedCatalog>;
}

function normalizeRevision(raw: unknown, budget: { characters: number }): NormalizedRevision {
  if (!isPlainObject(raw)) throw new Error('invalid input');
  denseArray(raw.callSites);
  if (raw.callSites.length > I18NEXT_ARRAY_FALLBACK_PRECEDENCE_LIMITS.maxCallSites)
    throw new Error('resource limit');

  const callSites = new Map<string, I18nextFallbackCallSite>();
  for (const item of raw.callSites) {
    if (!isPlainObject(item)) throw new Error('invalid input');
    const id = boundedString(item.id, budget);
    if (callSites.has(id)) throw new Error('duplicate call site');
    const file = item.file === undefined ? undefined : boundedString(item.file, budget);
    const line = item.line === undefined ? undefined : positiveInteger(item.line);
    const locale = boundedString(item.locale, budget);
    const namespace = boundedString(item.namespace, budget);
    if (
      typeof item.emptyValuePolicy !== 'string' ||
      !VALID_EMPTY_VALUE_POLICIES.has(item.emptyValuePolicy)
    )
      throw new Error('invalid input');
    denseArray(item.keys);
    if (item.keys.length === 0) throw new Error('invalid input');
    if (item.keys.length > I18NEXT_ARRAY_FALLBACK_PRECEDENCE_LIMITS.maxKeysPerCallSite)
      throw new Error('resource limit');
    const keys: string[] = [];
    for (const rawKey of item.keys) {
      keys.push(boundedString(rawKey, budget, true));
    }
    callSites.set(id, {
      id,
      ...(file !== undefined ? { file } : {}),
      ...(line !== undefined ? { line } : {}),
      locale,
      namespace,
      keys,
      emptyValuePolicy: item.emptyValuePolicy as I18nextFallbackEmptyValuePolicy,
    });
  }

  denseArray(raw.catalogs);
  if (raw.catalogs.length > I18NEXT_ARRAY_FALLBACK_PRECEDENCE_LIMITS.maxCatalogs)
    throw new Error('resource limit');

  const catalogs = new Map<string, NormalizedCatalog>();
  for (const item of raw.catalogs) {
    if (!isPlainObject(item)) throw new Error('invalid input');
    const locale = boundedString(item.locale, budget);
    const namespace = boundedString(item.namespace, budget);
    const identity = catalogIdentity(locale, namespace);
    if (catalogs.has(identity)) throw new Error('duplicate catalog');
    if (typeof item.complete !== 'boolean') throw new Error('invalid input');
    denseArray(item.entries);
    if (item.entries.length > I18NEXT_ARRAY_FALLBACK_PRECEDENCE_LIMITS.maxEntriesPerCatalog)
      throw new Error('resource limit');
    const entries = new Map<string, I18nextFallbackEntryOutcome>();
    for (const rawEntry of item.entries) {
      if (!isPlainObject(rawEntry)) throw new Error('invalid input');
      const key = boundedString(rawEntry.key, budget, true);
      if (entries.has(key)) throw new Error('duplicate catalog key');
      if (typeof rawEntry.outcome !== 'string' || !VALID_ENTRY_OUTCOMES.has(rawEntry.outcome))
        throw new Error('invalid input');
      entries.set(key, rawEntry.outcome as I18nextFallbackEntryOutcome);
    }
    catalogs.set(identity, { complete: item.complete, entries });
  }

  return { callSites, catalogs };
}

function resolveCallSite(
  callSite: I18nextFallbackCallSite,
  catalogs: ReadonlyMap<string, NormalizedCatalog>,
): I18nextFallbackSide {
  const catalog = catalogs.get(catalogIdentity(callSite.locale, callSite.namespace));
  const baseSide = {
    locale: callSite.locale,
    namespace: callSite.namespace,
    emptyValuePolicy: callSite.emptyValuePolicy,
  };

  for (let position = 0; position < callSite.keys.length; position++) {
    const key = callSite.keys[position]!;
    const outcome = catalog?.entries.get(key);
    if (outcome === 'present') {
      return { ...baseSide, status: 'selected', key, position };
    }
    if (outcome === 'empty') {
      if (callSite.emptyValuePolicy === 'accept-empty') {
        return { ...baseSide, status: 'selected', key, position };
      }
      continue;
    }
    if (outcome === 'missing') {
      continue;
    }
    if (outcome === 'unknown' || !catalog?.complete) {
      return {
        ...baseSide,
        status: 'inconclusive',
        unknownCandidateKey: key,
        unknownCandidatePosition: position,
      };
    }
  }

  return { ...baseSide, status: 'exhausted' };
}

function classify(
  previous: I18nextFallbackSide,
  current: I18nextFallbackSide,
): I18nextArrayFallbackDiagnosticCode | undefined {
  if (previous.status === 'inconclusive' || current.status === 'inconclusive') {
    return 'inconclusive-fallback';
  }
  if (previous.status === 'selected' && current.status === 'selected') {
    if (previous.key === current.key && previous.position === current.position) return undefined;
    if (current.position! < previous.position!) return 'earlier-key-masked-selection';
    if (current.position! > previous.position!) return 'later-fallback-forced';
    return 'selected-key-changed';
  }
  if (previous.status === 'selected' && current.status === 'exhausted') {
    return 'fallback-exhausted';
  }
  if (previous.status === 'exhausted' && current.status === 'selected') {
    return 'fallback-recovered';
  }
  return undefined;
}

export function checkI18nextArrayFallbackPrecedence(
  input: I18nextArrayFallbackPrecedenceInput,
): I18nextArrayFallbackPrecedenceResult {
  if (!isPlainObject(input)) throw new Error('invalid input');
  const budget = { characters: 0 };
  const base = normalizeRevision(input.base, budget);
  const head = normalizeRevision(input.head, budget);

  const sharedIds = [...base.callSites.keys()].filter((id) => head.callSites.has(id)).sort(compare);
  const diagnostics: I18nextArrayFallbackDiagnostic[] = [];
  let inconclusive = false;

  for (const callSiteId of sharedIds) {
    const baseSite = base.callSites.get(callSiteId)!;
    const headSite = head.callSites.get(callSiteId)!;
    const previous = resolveCallSite(baseSite, base.catalogs);
    const current = resolveCallSite(headSite, head.catalogs);
    const code = classify(previous, current);
    if (!code) continue;
    if (code === 'inconclusive-fallback') inconclusive = true;
    if (diagnostics.length >= I18NEXT_ARRAY_FALLBACK_PRECEDENCE_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    const file = headSite.file ?? baseSite.file;
    const line = headSite.line ?? baseSite.line;
    diagnostics.push({
      code,
      callSiteId,
      ...(file !== undefined ? { file } : {}),
      ...(line !== undefined ? { line } : {}),
      previous,
      current,
    });
  }

  return {
    validatorVersion: I18NEXT_ARRAY_FALLBACK_PRECEDENCE_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
