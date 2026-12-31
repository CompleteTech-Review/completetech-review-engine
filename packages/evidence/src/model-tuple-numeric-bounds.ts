/** Bounded offline comparison of numeric bounds at retained JSON Schema tuple positions. */
export const MODEL_TUPLE_NUMERIC_BOUNDS_VERSION = '1.0.0';
export const MODEL_TUPLE_NUMERIC_BOUNDS_SCHEMA_DIALECT =
  'https://json-schema.org/draft/2020-12/schema';

export type ModelTupleNumericType = 'number' | 'integer';
export type ModelTupleNumericPathSegment =
  | { readonly kind: 'property'; readonly name: string }
  | { readonly kind: 'tuple'; readonly index: number };

export interface ModelTupleNumericBound {
  readonly value: number;
  readonly exclusive: boolean;
}

export type ModelTupleNumericBoundsDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code:
        | 'newly-constrained-minimum'
        | 'newly-constrained-maximum'
        | 'tightened-minimum'
        | 'tightened-maximum';
      readonly path: readonly ModelTupleNumericPathSegment[];
      readonly beforeBound?: ModelTupleNumericBound;
      readonly afterBound: ModelTupleNumericBound;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelTupleNumericBoundsResult {
  readonly validatorVersion: typeof MODEL_TUPLE_NUMERIC_BOUNDS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelTupleNumericBoundsDiagnostic[];
}

type Node =
  | { readonly kind: 'object'; readonly properties: ReadonlyMap<string, Node> }
  | { readonly kind: 'tuple'; readonly prefixItems: readonly Node[] }
  | {
      readonly kind: 'numeric';
      readonly type: ModelTupleNumericType;
      readonly minimum?: ModelTupleNumericBound;
      readonly maximum?: ModelTupleNumericBound;
    }
  | { readonly kind: 'other' };

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function withinLimits(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): boolean {
    if (++count > MAX_NODES || depth > MAX_DEPTH) return false;
    if (typeof node === 'string') return node.length <= MAX_STRING_LENGTH;
    if (node === null || typeof node === 'boolean') return true;
    if (typeof node === 'number') return Number.isFinite(node);
    if ((!isRecord(node) && !Array.isArray(node)) || active.has(node)) return false;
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
        !descriptor?.enumerable ||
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

function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function effectiveBound(
  inclusive: unknown,
  exclusive: unknown,
  minimum: boolean,
): ModelTupleNumericBound | undefined | null {
  const a = inclusive === undefined ? undefined : inclusive;
  const b = exclusive === undefined ? undefined : exclusive;
  if (
    (a !== undefined && (typeof a !== 'number' || !Number.isFinite(a))) ||
    (b !== undefined && (typeof b !== 'number' || !Number.isFinite(b)))
  )
    return null;
  if (a === undefined && b === undefined) return undefined;
  if (a === undefined) return { value: b as number, exclusive: true };
  if (b === undefined) return { value: a as number, exclusive: false };
  if ((minimum && b >= a) || (!minimum && b <= a)) return { value: b, exclusive: true };
  return { value: a, exclusive: false };
}

function extractNumeric(value: Record<string, unknown>, type: ModelTupleNumericType): Node | null {
  const keys = ['type', 'minimum', 'exclusiveMinimum', 'maximum', 'exclusiveMaximum'];
  if (!onlyKeys(value, keys)) return null;
  const minimum = effectiveBound(value.minimum, value.exclusiveMinimum, true);
  const maximum = effectiveBound(value.maximum, value.exclusiveMaximum, false);
  if (
    minimum === null ||
    maximum === null ||
    (minimum &&
      maximum &&
      (minimum.value > maximum.value ||
        (minimum.value === maximum.value && (minimum.exclusive || maximum.exclusive))))
  )
    return null;
  return {
    kind: 'numeric',
    type,
    ...(minimum ? { minimum } : {}),
    ...(maximum ? { maximum } : {}),
  };
}

function extract(value: unknown, depth: number, root: boolean): Node | null {
  if (depth > MAX_DEPTH || !isRecord(value)) return null;
  if (root && value.$schema !== MODEL_TUPLE_NUMERIC_BOUNDS_SCHEMA_DIALECT) return null;
  if (value.type === 'array') {
    if (
      !onlyKeys(
        value,
        root ? ['$schema', 'type', 'prefixItems', 'items'] : ['type', 'prefixItems', 'items'],
      ) ||
      !Array.isArray(value.prefixItems) ||
      value.prefixItems.length === 0 ||
      typeof value.items !== 'boolean'
    )
      return null;
    const prefixItems: Node[] = [];
    for (const item of value.prefixItems) {
      const node = extract(item, depth + 1, false);
      if (!node) return null;
      prefixItems.push(node);
    }
    return { kind: 'tuple', prefixItems };
  }
  if (value.type === 'object') {
    if (
      !onlyKeys(
        value,
        root ? ['$schema', 'type', 'properties', 'required'] : ['type', 'properties', 'required'],
      ) ||
      !isRecord(value.properties)
    )
      return null;
    const properties = new Map<string, Node>();
    for (const name of Object.keys(value.properties).sort(compareStrings)) {
      if (!PROPERTY_NAME_PATTERN.test(name)) return null;
      const child = extract(value.properties[name], depth + 1, false);
      if (!child) return null;
      properties.set(name, child);
    }
    if (value.required !== undefined) {
      if (
        !Array.isArray(value.required) ||
        value.required.some((name) => typeof name !== 'string' || !properties.has(name)) ||
        new Set(value.required).size !== value.required.length
      )
        return null;
    }
    return { kind: 'object', properties };
  }
  if (root) return null;
  if (value.type === 'number' || value.type === 'integer') return extractNumeric(value, value.type);
  if (onlyKeys(value, ['type']) && ['string', 'boolean', 'null'].includes(String(value.type)))
    return { kind: 'other' };
  return null;
}

function tighter(
  before: ModelTupleNumericBound | undefined,
  after: ModelTupleNumericBound | undefined,
  minimum: boolean,
): boolean {
  if (!after) return false;
  if (!before) return true;
  return minimum
    ? after.value > before.value ||
        (after.value === before.value && after.exclusive && !before.exclusive)
    : after.value < before.value ||
        (after.value === before.value && after.exclusive && !before.exclusive);
}

function pathCompare(
  a: readonly ModelTupleNumericPathSegment[],
  b: readonly ModelTupleNumericPathSegment[],
): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.kind !== y.kind) return x.kind === 'property' ? -1 : 1;
    const delta =
      x.kind === 'property' && y.kind === 'property'
        ? compareStrings(x.name, y.name)
        : x.kind === 'tuple' && y.kind === 'tuple'
          ? x.index - y.index
          : 0;
    if (delta) return delta;
  }
  return a.length - b.length;
}

function inconclusive(): ModelTupleNumericBoundsResult {
  return {
    validatorVersion: MODEL_TUPLE_NUMERIC_BOUNDS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares bounds on the same numeric primitive at retained prefixItems positions. */
export function compareModelTupleNumericBounds(
  before: unknown,
  after: unknown,
): ModelTupleNumericBoundsResult {
  if (!withinLimits(before) || !withinLimits(after)) return inconclusive();
  const oldRoot = extract(before, 0, true);
  const newRoot = extract(after, 0, true);
  if (
    !oldRoot ||
    !newRoot ||
    (oldRoot.kind !== 'tuple' && oldRoot.kind !== 'object') ||
    (newRoot.kind !== 'tuple' && newRoot.kind !== 'object')
  )
    return inconclusive();
  const diagnostics: ModelTupleNumericBoundsDiagnostic[] = [];
  let incompatible = false;
  function compare(
    a: Node,
    b: Node,
    path: readonly ModelTupleNumericPathSegment[],
    insideTuple: boolean,
  ): void {
    if (a.kind === 'object' && b.kind === 'object') {
      for (const [name, child] of a.properties) {
        const next = b.properties.get(name);
        if (next) compare(child, next, [...path, { kind: 'property', name }], insideTuple);
      }
    } else if (a.kind === 'tuple' && b.kind === 'tuple') {
      for (let index = 0; index < Math.min(a.prefixItems.length, b.prefixItems.length); index++)
        compare(
          a.prefixItems[index]!,
          b.prefixItems[index]!,
          [...path, { kind: 'tuple', index }],
          true,
        );
    } else if (insideTuple && a.kind === 'numeric' && b.kind === 'numeric' && a.type === b.type) {
      for (const side of ['minimum', 'maximum'] as const) {
        const oldBound = a[side];
        const newBound = b[side];
        if (tighter(oldBound, newBound, side === 'minimum'))
          diagnostics.push({
            code: oldBound
              ? side === 'minimum'
                ? 'tightened-minimum'
                : 'tightened-maximum'
              : side === 'minimum'
                ? 'newly-constrained-minimum'
                : 'newly-constrained-maximum',
            path,
            ...(oldBound ? { beforeBound: oldBound } : {}),
            afterBound: newBound!,
            evidenceLevel: 'model_inferred',
          });
      }
    } else if (
      (a.kind === 'object' && b.kind !== 'object') ||
      (a.kind !== 'object' && b.kind === 'object') ||
      (a.kind === 'tuple' && b.kind !== 'tuple') ||
      (a.kind !== 'tuple' && b.kind === 'tuple')
    )
      incompatible = true;
  }
  compare(oldRoot, newRoot, [], oldRoot.kind === 'tuple' || newRoot.kind === 'tuple');
  if (incompatible) return inconclusive();
  diagnostics.sort((a, b) =>
    !('path' in a)
      ? -1
      : !('path' in b)
        ? 1
        : pathCompare(a.path, b.path) || compareStrings(a.code, b.code),
  );
  return {
    validatorVersion: MODEL_TUPLE_NUMERIC_BOUNDS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
