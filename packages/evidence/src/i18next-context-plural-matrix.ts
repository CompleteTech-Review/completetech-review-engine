/** Offline coverage check for explicit i18next context and CLDR category matrices. */

export const I18NEXT_CONTEXT_PLURAL_MATRIX_VERSION = '1.0.0';

export const I18NEXT_CONTEXT_PLURAL_MATRIX_LIMITS = {
  maxRequirements: 5_000,
  maxCombinations: 10_000,
  maxNamespaces: 500,
  maxKeysPerNamespace: 20_000,
  maxStringLength: 1_024,
  maxTotalCharacters: 1_000_000,
  maxDiagnostics: 20_000,
} as const;

export interface I18nextPluralCombination {
  readonly locale: string;
  readonly namespace: string;
  readonly baseKey: string;
  readonly context: string;
  /** CLDR category supplied by the caller; no locale rules are inferred. */
  readonly category: string;
  /** Exact resolved key, opaque to this checker. */
  readonly resourceKey: string;
}

export type I18nextRequiredPluralCombination = Omit<I18nextPluralCombination, 'resourceKey'>;

export interface I18nextPluralNamespaceInventory {
  readonly locale: string;
  readonly namespace: string;
  readonly complete: boolean;
  readonly keys: readonly string[];
}

export interface I18nextContextPluralMatrixInput {
  readonly file: string;
  /** Caller-resolved tuple-to-key mappings. */
  readonly combinations: readonly I18nextPluralCombination[];
  /** Independently supplied locale-specific matrix requirements. */
  readonly requiredCombinations: readonly I18nextRequiredPluralCombination[];
  readonly target: readonly I18nextPluralNamespaceInventory[];
}

export type I18nextContextPluralMatrixDiagnosticCode =
  | 'missing-plural-combination'
  | 'unknown-plural-combination'
  | 'unresolved-plural-combination'
  | 'ambiguous-key-mapping';

export interface I18nextContextPluralMatrixDiagnostic {
  readonly code: I18nextContextPluralMatrixDiagnosticCode;
  readonly locale?: string;
  readonly namespace?: string;
  readonly baseKey?: string;
  readonly context?: string;
  readonly category?: string;
  readonly resourceKey?: string;
}

export interface I18nextContextPluralMatrixResult {
  readonly file: string;
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly I18nextContextPluralMatrixDiagnostic[];
}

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

function boundedString(value: unknown, allowEmpty = false): string {
  if (typeof value !== 'string') throw new Error('invalid input');
  if (value.length > I18NEXT_CONTEXT_PLURAL_MATRIX_LIMITS.maxStringLength)
    throw new Error('resource limit');
  if (!allowEmpty && !value.trim()) throw new Error('invalid input');
  return value;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function tuple(
  value: Pick<
    I18nextPluralCombination,
    'locale' | 'namespace' | 'baseKey' | 'context' | 'category'
  >,
): string {
  return JSON.stringify([
    value.locale,
    value.namespace,
    value.baseKey,
    value.context,
    value.category,
  ]);
}

function normalizeCombination(
  item: unknown,
  hasResourceKey: boolean,
): I18nextPluralCombination | I18nextRequiredPluralCombination {
  if (!isPlainObject(item)) throw new Error('invalid input');
  const normalized = {
    locale: boundedString(item.locale),
    namespace: boundedString(item.namespace),
    baseKey: boundedString(item.baseKey, true),
    context: boundedString(item.context, true),
    category: boundedString(item.category),
  };
  return hasResourceKey
    ? { ...normalized, resourceKey: boundedString(item.resourceKey, true) }
    : normalized;
}

export function checkI18nextContextPluralMatrix(
  input: I18nextContextPluralMatrixInput,
): I18nextContextPluralMatrixResult {
  if (!isPlainObject(input)) throw new Error('invalid input');
  const file = boundedString(input.file);
  denseArray(input.combinations);
  denseArray(input.requiredCombinations);
  denseArray(input.target);
  if (
    input.requiredCombinations.length > I18NEXT_CONTEXT_PLURAL_MATRIX_LIMITS.maxRequirements ||
    input.combinations.length > I18NEXT_CONTEXT_PLURAL_MATRIX_LIMITS.maxCombinations
  )
    throw new Error('resource limit');
  if (input.target.length > I18NEXT_CONTEXT_PLURAL_MATRIX_LIMITS.maxNamespaces)
    throw new Error('resource limit');
  let characters = file.length;
  const addCharacters = (count: number): void => {
    characters += count;
    if (characters > I18NEXT_CONTEXT_PLURAL_MATRIX_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
  };

  const mappings = new Map<string, Set<string>>();
  const resourceTuples = new Map<string, Set<string>>();
  for (const raw of input.combinations) {
    const item = normalizeCombination(raw, true) as I18nextPluralCombination;
    addCharacters(
      item.locale.length +
        item.namespace.length +
        item.baseKey.length +
        item.context.length +
        item.category.length +
        item.resourceKey.length,
    );
    const id = tuple(item);
    const keys = mappings.get(id) ?? new Set<string>();
    keys.add(item.resourceKey);
    mappings.set(id, keys);
    const keyId = JSON.stringify([item.locale, item.namespace, item.resourceKey]);
    const tuples = resourceTuples.get(keyId) ?? new Set<string>();
    tuples.add(id);
    resourceTuples.set(keyId, tuples);
  }
  const required = new Map<string, I18nextRequiredPluralCombination>();
  for (const raw of input.requiredCombinations) {
    const item = normalizeCombination(raw, false) as I18nextRequiredPluralCombination;
    addCharacters(
      item.locale.length +
        item.namespace.length +
        item.baseKey.length +
        item.context.length +
        item.category.length,
    );
    required.set(tuple(item), item);
  }

  const target = new Map<string, { complete: boolean; keys: Set<string> }>();
  for (const raw of input.target) {
    if (!isPlainObject(raw)) throw new Error('invalid input');
    const locale = boundedString(raw.locale);
    const namespace = boundedString(raw.namespace);
    addCharacters(locale.length + namespace.length);
    if (typeof raw.complete !== 'boolean') throw new Error('invalid input');
    denseArray(raw.keys);
    if (raw.keys.length > I18NEXT_CONTEXT_PLURAL_MATRIX_LIMITS.maxKeysPerNamespace)
      throw new Error('resource limit');
    const id = JSON.stringify([locale, namespace]);
    if (target.has(id)) throw new Error('duplicate namespace');
    const keys = new Set<string>();
    for (const rawKey of raw.keys) {
      const key = boundedString(rawKey, true);
      addCharacters(key.length);
      keys.add(key);
    }
    target.set(id, { complete: raw.complete, keys });
  }

  const diagnostics: I18nextContextPluralMatrixDiagnostic[] = [];
  let inconclusive = false;
  const append = (diagnostic: I18nextContextPluralMatrixDiagnostic): void => {
    if (diagnostics.length >= I18NEXT_CONTEXT_PLURAL_MATRIX_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  const ambiguous = new Set<string>();
  for (const [keyId, tuples] of resourceTuples) if (tuples.size > 1) ambiguous.add(keyId);
  const reportedAmbiguous = new Set<string>();
  for (const item of [...required.values()].sort((a, b) => compare(tuple(a), tuple(b)))) {
    const id = tuple(item);
    const keys = mappings.get(id);
    if (!keys || keys.size === 0) {
      inconclusive = true;
      append({ code: 'unresolved-plural-combination', ...item });
      continue;
    }
    if (keys.size > 1) {
      inconclusive = true;
      append({ code: 'ambiguous-key-mapping', ...item });
      continue;
    }
    const resourceKey = [...keys][0]!;
    const keyId = JSON.stringify([item.locale, item.namespace, resourceKey]);
    if (ambiguous.has(keyId)) {
      if (reportedAmbiguous.has(keyId)) continue;
      reportedAmbiguous.add(keyId);
      inconclusive = true;
      append({ code: 'ambiguous-key-mapping', ...item, resourceKey });
      continue;
    }
    const inventory = target.get(JSON.stringify([item.locale, item.namespace]));
    if (inventory?.keys.has(resourceKey)) continue;
    if (inventory?.complete) append({ code: 'missing-plural-combination', ...item, resourceKey });
    else {
      inconclusive = true;
      append({ code: 'unknown-plural-combination', ...item, resourceKey });
    }
  }
  diagnostics.sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b)));
  return {
    file,
    validatorVersion: I18NEXT_CONTEXT_PLURAL_MATRIX_VERSION,
    evidenceLevel: 'static_tool',
    status: inconclusive ? 'inconclusive' : 'checked',
    diagnostics,
  };
}
