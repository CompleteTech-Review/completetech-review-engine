/** Bounded offline detection of newly impossible required unique tuple prefixes. */
export const MODEL_OUTPUT_TUPLE_UNIQUE_CONFLICTS_VERSION = '1.0.0';

type Primitive = string | number | boolean | null;
interface Slot {
  readonly values: readonly string[];
}
interface TupleDomain {
  readonly minimum: number;
  readonly uniqueItems: boolean;
  readonly slots: readonly Slot[];
}
interface Schema {
  readonly properties: ReadonlyMap<string, TupleDomain>;
  readonly required: ReadonlySet<string>;
}

export type ModelOutputTupleUniqueConflictsDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'newly-impossible-required-tuple-prefix';
      readonly property: string;
      readonly positions: readonly number[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputTupleUniqueConflictsResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_TUPLE_UNIQUE_CONFLICTS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputTupleUniqueConflictsDiagnostic[];
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_PREFIX = 64;
const MAX_ENUM = 64;
const MAX_STRING_LENGTH = 512;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
type PrimitiveType = (typeof TYPES)[number];
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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
function bounded(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): boolean {
    if (++count > MAX_NODES || depth > MAX_DEPTH) return false;
    if (typeof node === 'string') return node.length <= MAX_STRING_LENGTH;
    if (node === null || typeof node === 'boolean') return true;
    if (typeof node === 'number') return Number.isFinite(node);
    if ((!record(node) && !Array.isArray(node)) || active.has(node)) return false;
    active.add(node);
    const array = Array.isArray(node);
    const keys = Reflect.ownKeys(node);
    if (
      keys.length > MAX_WIDTH + (array ? 1 : 0) ||
      (array && (node.length > MAX_WIDTH || keys.length !== node.length + 1))
    )
      return false;
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || key.length > MAX_STRING_LENGTH) return false;
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (
        !descriptor ||
        !descriptor.enumerable ||
        !('value' in descriptor) ||
        (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= node.length)) ||
        !visit(descriptor.value, depth + 1)
      )
        return false;
    }
    active.delete(node);
    return true;
  }
  try {
    return visit(value, 0);
  } catch {
    return false;
  }
}
function primitiveType(value: unknown): PrimitiveType | null {
  if (value === null) return 'null';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return null;
}
function key(value: Primitive): string {
  const type = value === null ? 'null' : typeof value === 'number' ? 'number' : typeof value;
  return `${type}:${JSON.stringify(value === 0 ? 0 : value)}`;
}
function parseSlot(value: unknown): Slot | null {
  if (!record(value) || !only(value, ['type', 'enum'])) return null;
  const rawTypes = typeof value.type === 'string' ? [value.type] : value.type;
  if (
    !Array.isArray(rawTypes) ||
    rawTypes.length === 0 ||
    rawTypes.some(
      (type) => typeof type !== 'string' || !(TYPES as readonly string[]).includes(type),
    )
  )
    return null;
  const types = new Set(rawTypes as PrimitiveType[]);
  if (
    types.size !== rawTypes.length ||
    !Array.isArray(value.enum) ||
    value.enum.length === 0 ||
    value.enum.length > MAX_ENUM
  )
    return null;
  const values = new Set<string>();
  const compatible = new Set<string>();
  for (const entry of value.enum) {
    const type = primitiveType(entry);
    if (!type) return null;
    const identity = key(entry as Primitive);
    if (values.has(identity)) return null;
    values.add(identity);
    if (types.has(type) || (type === 'integer' && types.has('number'))) compatible.add(identity);
  }
  return { values: [...compatible].sort(compareStrings) };
}
function parseTuple(value: unknown): TupleDomain | null {
  if (
    !record(value) ||
    !only(value, ['type', 'prefixItems', 'minItems', 'uniqueItems']) ||
    value.type !== 'array' ||
    !Array.isArray(value.prefixItems) ||
    value.prefixItems.length === 0 ||
    value.prefixItems.length > MAX_PREFIX
  )
    return null;
  const minimum = value.minItems;
  if (
    !Number.isSafeInteger(minimum) ||
    (minimum as number) < 0 ||
    (minimum as number) > value.prefixItems.length ||
    typeof value.uniqueItems !== 'boolean'
  )
    return null;
  const slots: Slot[] = [];
  for (const item of value.prefixItems) {
    const parsed = parseSlot(item);
    if (!parsed) return null;
    slots.push(parsed);
  }
  return { minimum: minimum as number, uniqueItems: value.uniqueItems, slots };
}
function extract(value: unknown): Schema | null {
  if (
    !record(value) ||
    !only(value, ['type', 'properties', 'required']) ||
    value.type !== 'object' ||
    !record(value.properties)
  )
    return null;
  const properties = new Map<string, TupleDomain>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    if (!NAME.test(name)) return null;
    const parsed = parseTuple(value.properties[name]);
    if (!parsed) return null;
    properties.set(name, parsed);
  }
  const required = new Set<string>();
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    for (const name of value.required) {
      if (
        typeof name !== 'string' ||
        !NAME.test(name) ||
        !properties.has(name) ||
        required.has(name)
      )
        return null;
      required.add(name);
    }
  }
  return { properties, required };
}

/** Returns a Hall-deficient left-side witness, or null when all mandatory slots can be assigned. */
function deficientPositions(domain: TupleDomain): number[] | null {
  const slots = domain.slots.slice(0, domain.minimum);
  const matchedValue = new Map<string, number>();
  const matchedSlot = new Map<number, string>();
  function augment(position: number, seen: Set<string>): boolean {
    for (const value of slots[position]!.values) {
      if (seen.has(value)) continue;
      seen.add(value);
      const previous = matchedValue.get(value);
      if (previous === undefined || augment(previous, seen)) {
        matchedValue.set(value, position);
        matchedSlot.set(position, value);
        return true;
      }
    }
    return false;
  }
  for (let position = 0; position < slots.length; position++) augment(position, new Set());
  const unmatched = slots.flatMap((_, index) => (matchedSlot.has(index) ? [] : [index]));
  if (unmatched.length === 0) return null;
  const left = new Set(unmatched);
  const right = new Set<string>();
  const queue = [...unmatched];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const position = queue[cursor]!;
    for (const value of slots[position]!.values) {
      if (matchedSlot.get(position) === value || right.has(value)) continue;
      right.add(value);
      const paired = matchedValue.get(value);
      if (paired !== undefined && !left.has(paired)) {
        left.add(paired);
        queue.push(paired);
      }
    }
  }
  return [...left].sort((a, b) => a - b);
}

function inconclusive(): ModelOutputTupleUniqueConflictsResult {
  return {
    validatorVersion: MODEL_OUTPUT_TUPLE_UNIQUE_CONFLICTS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares required tuple prefixes without evaluating full schema satisfiability or model output. */
export function compareModelOutputTupleUniqueConflicts(
  before: unknown,
  after: unknown,
): ModelOutputTupleUniqueConflictsResult {
  if (!bounded(before) || !bounded(after)) return inconclusive();
  const oldSchema = extract(before);
  const newSchema = extract(after);
  if (!oldSchema || !newSchema) return inconclusive();
  const diagnostics: ModelOutputTupleUniqueConflictsDiagnostic[] = [];
  for (const [property, next] of newSchema.properties) {
    if (!newSchema.required.has(property) || !next.uniqueItems || next.minimum === 0) continue;
    const positions = deficientPositions(next);
    if (!positions) continue;
    const previous = oldSchema.properties.get(property);
    if (
      !previous ||
      (oldSchema.required.has(property) && previous.uniqueItems && deficientPositions(previous))
    )
      continue;
    diagnostics.push({
      code: 'newly-impossible-required-tuple-prefix',
      property,
      positions,
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    validatorVersion: MODEL_OUTPUT_TUPLE_UNIQUE_CONFLICTS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
