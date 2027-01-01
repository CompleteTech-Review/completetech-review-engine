import { isProxy } from 'node:util/types';

export const MODEL_ARRAY_CONTAINS_UNIQUE_FIT_VERSION = '1.0.0';

interface Counts {
  readonly minItems: number;
  readonly maxItems?: number;
  readonly minContains: number;
  readonly maxContains?: number;
  readonly distinctItems: number;
  readonly distinctMatches: number;
  readonly distinctNonMatches: number;
}

export type ModelArrayContainsUniqueFitDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | (Counts & {
      readonly code: 'newly-impossible-required-array';
      readonly property: string;
      readonly evidenceLevel: 'model_inferred';
    });

export interface ModelArrayContainsUniqueFitResult {
  readonly validatorVersion: typeof MODEL_ARRAY_CONTAINS_UNIQUE_FIT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelArrayContainsUniqueFitDiagnostic[];
}

interface ArrayDomain {
  readonly uniqueItems: boolean;
  readonly counts: Counts;
}

interface Schema {
  readonly dialect: string | undefined;
  readonly properties: ReadonlyMap<string, ArrayDomain>;
  readonly required: ReadonlySet<string>;
}

const DIALECTS = [
  'https://json-schema.org/draft/2019-09/schema',
  'https://json-schema.org/draft/2020-12/schema',
];
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const ARRAY_KEYS = [
  'type',
  'items',
  'contains',
  'uniqueItems',
  'minItems',
  'maxItems',
  'minContains',
  'maxContains',
];
const TYPES = ['string', 'boolean', 'integer', 'number', 'null'];
const MAX_ENUM = 64;
const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function only(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

// Check data descriptors before reading any schema fields. Count shared subtrees on every visit.
function bounded(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): boolean {
    if (++count > MAX_NODES || depth > MAX_DEPTH) return false;
    if (typeof node === 'string') return node.length <= MAX_STRING_LENGTH;
    if (node === null || typeof node === 'boolean') return true;
    if (typeof node === 'number') return Number.isFinite(node);
    if (typeof node !== 'object' || isProxy(node) || active.has(node)) return false;
    const array = Array.isArray(node);
    if (
      array
        ? Object.getPrototypeOf(node) !== Array.prototype || node.length > MAX_WIDTH
        : !record(node)
    )
      return false;
    const keys = Reflect.ownKeys(node);
    if (array ? keys.length !== node.length + 1 : keys.length > MAX_WIDTH) return false;
    active.add(node);
    for (const [index, key] of keys.entries()) {
      if (array && key === 'length') continue;
      if (
        typeof key !== 'string' ||
        key.length > MAX_STRING_LENGTH ||
        (array && key !== String(index))
      )
        return false;
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (
        !descriptor?.enumerable ||
        !('value' in descriptor) ||
        !visit(descriptor.value, depth + 1)
      )
        return false;
    }
    active.delete(node);
    return true;
  }
  return visit(value, 0);
}

type Scalar = string | number | boolean | null;

function domain(value: unknown): ReadonlySet<Scalar> | null {
  if (!record(value) || !only(value, ['type', 'enum'])) return null;
  const types = typeof value.type === 'string' ? [value.type] : value.type;
  if (
    !Array.isArray(types) ||
    !types.length ||
    types.some((type) => !TYPES.includes(type)) ||
    new Set(types).size !== types.length
  )
    return null;
  const values = value.enum;
  if (
    !Array.isArray(values) ||
    !values.length ||
    values.length > MAX_ENUM ||
    new Set(values).size !== values.length
  )
    return null;

  // Set uses typed equality, including a single numeric identity for 0 and -0.
  const compatible = new Set<Scalar>();
  for (const entry of values) {
    if (entry !== null && typeof entry === 'object') return null;
    const type = entry === null ? 'null' : typeof entry;
    if (types.includes(type) || (Number.isInteger(entry) && types.includes('integer'))) {
      compatible.add(entry);
    }
  }
  return compatible;
}

function validLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function parseArray(value: unknown): ArrayDomain | null {
  if (!record(value) || !only(value, ARRAY_KEYS) || value.type !== 'array') return null;
  const { uniqueItems = false, minItems = 0, maxItems, minContains = 1, maxContains } = value;
  if (
    typeof uniqueItems !== 'boolean' ||
    !validLimit(minItems) ||
    (maxItems !== undefined && !validLimit(maxItems)) ||
    !validLimit(minContains) ||
    (maxContains !== undefined && !validLimit(maxContains)) ||
    (maxItems !== undefined && minItems > maxItems)
  )
    return null;

  const items = domain(value.items);
  const contains = value.contains === undefined ? new Set<Scalar>() : domain(value.contains);
  if (!items || !contains) return null;
  const minimum = value.contains === undefined ? 0 : minContains;
  if (maxContains !== undefined && minimum > maxContains) return null;
  let distinctMatches = 0;
  for (const item of items) if (contains.has(item)) distinctMatches++;
  return {
    uniqueItems,
    counts: {
      minItems,
      ...(maxItems === undefined ? {} : { maxItems }),
      minContains: minimum,
      ...(maxContains === undefined ? {} : { maxContains }),
      distinctItems: items.size,
      distinctMatches,
      distinctNonMatches: items.size - distinctMatches,
    },
  };
}

function parseSchema(value: unknown): Schema | null {
  if (
    !bounded(value) ||
    !record(value) ||
    !only(value, ['$schema', 'type', 'properties', 'required']) ||
    value.type !== 'object' ||
    !record(value.properties)
  )
    return null;
  const { $schema: dialect, required = [] } = value;
  if (dialect !== undefined && (typeof dialect !== 'string' || !DIALECTS.includes(dialect)))
    return null;
  const properties = new Map<string, ArrayDomain>();
  for (const name of Object.keys(value.properties).sort()) {
    if (!NAME.test(name)) return null;
    const parsed = parseArray(value.properties[name]);
    if (!parsed) return null;
    properties.set(name, parsed);
  }
  if (
    !Array.isArray(required) ||
    required.some((name) => !properties.has(name)) ||
    new Set(required).size !== required.length
  )
    return null;
  return { dialect, properties, required: new Set(required) };
}

function fits(counts: Counts, unique: boolean): boolean {
  const { minItems, maxItems = Infinity, minContains, maxContains = Infinity } = counts;
  const capacity = (size: number) => (unique || size === 0 ? size : Infinity);
  const matches = Math.min(maxContains, capacity(counts.distinctMatches));
  const others = capacity(counts.distinctNonMatches);
  // Each attainable match count can be padded by any number of available nonmatches.
  return (
    minContains <= matches &&
    Math.max(minItems, minContains) <= Math.min(maxItems, matches + others)
  );
}

/** Compare retained required arrays for contradictions that need both uniqueness and contains. */
export function compareModelArrayContainsUniqueFit(
  before: unknown,
  after: unknown,
): ModelArrayContainsUniqueFitResult {
  const previous = parseSchema(before);
  const candidate = parseSchema(after);
  const metadata = {
    validatorVersion: MODEL_ARRAY_CONTAINS_UNIQUE_FIT_VERSION,
    evidenceLevel: 'model_inferred',
  } as const;
  if (!previous || !candidate || previous.dialect !== candidate.dialect) {
    return {
      ...metadata,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    };
  }

  const diagnostics: ModelArrayContainsUniqueFitDiagnostic[] = [];
  for (const [property, { uniqueItems, counts }] of candidate.properties) {
    const old = previous.properties.get(property);
    if (!old || !candidate.required.has(property) || !uniqueItems) continue;
    // Exclude arrays already impossible without contains, or even with repetitions.
    if (counts.minItems > counts.distinctItems || !fits(counts, false) || fits(counts, true))
      continue;
    if (previous.required.has(property) && !fits(old.counts, old.uniqueItems)) continue;
    diagnostics.push({
      code: 'newly-impossible-required-array',
      property,
      ...counts,
      evidenceLevel: 'model_inferred',
    });
  }
  return { ...metadata, status: 'complete', diagnostics };
}
