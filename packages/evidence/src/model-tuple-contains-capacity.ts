import type { ModelContainsPrimitiveType } from './model-output-contains.js';

/** Offline comparison of two normalized, bounded tuple constraints. */
export const MODEL_TUPLE_CONTAINS_CAPACITY_VERSION = '1.0.0';

export type ModelTupleContainsCapacityDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'newly-impossible-min-contains' | 'newly-impossible-max-contains';
      readonly limit: number;
      readonly minMatches: number;
      readonly maxMatches: number;
      readonly limitingPositions: readonly number[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelTupleContainsCapacityResult {
  readonly validatorVersion: typeof MODEL_TUPLE_CONTAINS_CAPACITY_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelTupleContainsCapacityDiagnostic[];
}

const provenance = {
  validatorVersion: MODEL_TUPLE_CONTAINS_CAPACITY_VERSION,
  evidenceLevel: 'model_inferred',
} as const;
const TUPLE_KEYS = [
  '$schema',
  'type',
  'prefixItems',
  'items',
  'minItems',
  'maxItems',
  'contains',
  'minContains',
  'maxContains',
  'uniqueItems',
];
const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function isPrimitiveType(value: unknown): value is ModelContainsPrimitiveType {
  return typeof value === 'string' && (PRIMITIVE_TYPES as readonly string[]).includes(value);
}

function validLimit(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();

  function visit(node: unknown, depth: number): void {
    if (++count > MAX_NODES || depth > MAX_DEPTH) throw new Error('invalid or oversized input');
    if (typeof node === 'string') {
      if (node.length > MAX_STRING_LENGTH) throw new Error('invalid or oversized input');
      return;
    }
    if (
      node === null ||
      typeof node === 'boolean' ||
      (typeof node === 'number' && Number.isFinite(node))
    )
      return;
    if ((!isPlainRecord(node) && !Array.isArray(node)) || active.has(node)) {
      throw new Error('invalid or oversized input');
    }
    active.add(node);
    const array = Array.isArray(node);
    const keys = Reflect.ownKeys(node);
    if (
      keys.length > MAX_WIDTH + (array ? 1 : 0) ||
      (array && (node.length > MAX_WIDTH || keys.length !== node.length + 1))
    )
      throw new Error('invalid or oversized input');
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || key.length > MAX_STRING_LENGTH) {
        throw new Error('invalid or oversized input');
      }
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (
        !descriptor ||
        !descriptor.enumerable ||
        !('value' in descriptor) ||
        (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= node.length))
      )
        throw new Error('invalid or oversized input');
      visit(descriptor.value, depth + 1);
    }
    active.delete(node);
  }

  visit(value, 0);
}

// Decoding may already have rounded an integer outside the safe range.
function supportedLiteral(value: unknown): boolean {
  if (typeof value === 'number') return !Number.isInteger(value) || Number.isSafeInteger(value);
  return value === null || typeof value === 'boolean' || typeof value === 'string';
}

function matchesPrimitiveType(type: ModelContainsPrimitiveType, value: unknown): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isSafeInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
  }
}

type Predicate = (entry: unknown) => boolean;

function predicate(value: unknown): Predicate | null {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, ['type', 'const'])) return null;
  const type = value.type;
  if (!isPrimitiveType(type)) return null;
  if (!Object.hasOwn(value, 'const')) return (entry) => matchesPrimitiveType(type, entry);
  const constant = value.const;
  if (!supportedLiteral(constant) || !matchesPrimitiveType(type, constant)) return null;
  return (entry) => entry === constant;
}

interface Slot {
  readonly possible: boolean;
  readonly forced: boolean;
}

function classify(value: unknown, matches: Predicate): Slot | null {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, ['type', 'enum', 'const'])) return null;
  const types: unknown[] =
    value.type === undefined ? [] : Array.isArray(value.type) ? value.type : [value.type];
  if (value.type !== undefined && types.length === 0) return null;
  if (!types.every(isPrimitiveType) || new Set(types).size !== types.length) return null;

  let domain: unknown[];
  if (Object.hasOwn(value, 'const')) {
    if (value.enum !== undefined) return null;
    domain = [value.const];
  } else if (Array.isArray(value.enum)) {
    domain = value.enum;
  } else if (
    types.length > 0 &&
    value.enum === undefined &&
    types.every((type) => type === 'boolean' || type === 'null')
  ) {
    domain = [false, true, null];
  } else return null;

  if (new Set(domain).size !== domain.length) return null;
  let possible = false;
  let canMiss = false;
  for (const entry of domain) {
    if (!supportedLiteral(entry)) return null;
    if (types.length > 0 && !types.some((type) => matchesPrimitiveType(type, entry))) continue;
    if (matches(entry)) possible = true;
    else canMiss = true;
  }
  if (!possible && !canMiss) return null;
  return { possible, forced: !canMiss };
}

interface Capacity {
  readonly minContains: number;
  readonly maxContains: number;
  readonly forced: number[];
  readonly excluded: number[];
  readonly maxMatches: number;
}

function capacity(value: unknown): Capacity | null {
  if (
    !isPlainRecord(value) ||
    !hasOnlyKeys(value, TUPLE_KEYS) ||
    value.type !== 'array' ||
    (value.$schema !== undefined &&
      value.$schema !== 'https://json-schema.org/draft/2020-12/schema') ||
    (value.uniqueItems !== undefined && value.uniqueItems !== false) ||
    !Array.isArray(value.prefixItems)
  )
    return null;
  const matches = predicate(value.contains);
  if (!matches) return null;
  const { prefixItems, items, minItems = 0, maxItems, minContains = 1, maxContains } = value;
  if (
    !validLimit(minItems) ||
    !validLimit(minContains) ||
    (maxItems !== undefined && !validLimit(maxItems)) ||
    (maxContains !== undefined && (!validLimit(maxContains) || maxContains < minContains))
  )
    return null;
  const longest =
    items === false ? Math.min(prefixItems.length, maxItems ?? prefixItems.length) : maxItems;
  if (longest === undefined || longest > MAX_WIDTH || longest < minItems) return null;

  const tail =
    items === undefined || typeof items === 'boolean' ? undefined : classify(items, matches);
  if (tail === null) return null;

  // Every length adds one independent slot. The shortest prefix minimizes forced
  // matches and the longest maximizes possible ones, with no gaps in between.
  const forced: number[] = [];
  const excluded: number[] = [];
  for (let index = 0; index < Math.max(prefixItems.length, longest); index++) {
    const slot = index < prefixItems.length ? classify(prefixItems[index], matches) : tail;
    if (!slot) return null;
    if (index >= longest) continue;
    if (index < minItems && slot.forced) forced.push(index);
    if (!slot.possible) excluded.push(index);
  }
  return {
    minContains,
    maxContains: maxContains ?? Infinity,
    forced,
    excluded,
    maxMatches: longest - excluded.length,
  };
}

function conflict(range: Capacity): ModelTupleContainsCapacityDiagnostic | null {
  const minMatches = range.forced.length;
  const { maxMatches, minContains, maxContains } = range;
  if (maxMatches < minContains) {
    return {
      code: 'newly-impossible-min-contains',
      limit: minContains,
      minMatches,
      maxMatches,
      limitingPositions: range.excluded,
      evidenceLevel: 'model_inferred',
    };
  }
  if (minMatches > maxContains) {
    return {
      code: 'newly-impossible-max-contains',
      limit: maxContains,
      minMatches,
      maxMatches,
      limitingPositions: range.forced,
      evidenceLevel: 'model_inferred',
    };
  }
  return null;
}

export function compareModelTupleContainsCapacity(
  before: unknown,
  after: unknown,
): ModelTupleContainsCapacityResult {
  bound(before);
  bound(after);
  const previous = capacity(before);
  const next = capacity(after);
  if (!previous || !next) {
    return {
      ...provenance,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    };
  }
  const finding = conflict(previous) ? null : conflict(next);
  return { ...provenance, status: 'complete', diagnostics: finding ? [finding] : [] };
}
