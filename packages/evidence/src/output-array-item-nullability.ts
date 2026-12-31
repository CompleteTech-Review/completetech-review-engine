/** Bounded offline comparison of ModelGuard homogeneous array item nullability. */
export const OUTPUT_ARRAY_ITEM_NULLABILITY_VERSION = '1.0.0';
export const OUTPUT_ARRAY_ITEM_NULLABILITY_DIALECT = 'https://json-schema.org/draft/2020-12/schema';

const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean'] as const;
export type OutputArrayItemPrimitiveType = (typeof PRIMITIVE_TYPES)[number];

export type OutputArrayItemPathSegment = { readonly kind: 'property'; readonly name: string };

export type OutputArrayItemNullabilityDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'array-items-became-nullable' | 'array-items-became-non-nullable';
      readonly path: readonly OutputArrayItemPathSegment[];
      readonly itemType: OutputArrayItemPrimitiveType;
      readonly evidenceLevel: 'model_inferred';
    };

export interface OutputArrayItemNullabilityResult {
  readonly validatorVersion: typeof OUTPUT_ARRAY_ITEM_NULLABILITY_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly OutputArrayItemNullabilityDiagnostic[];
}

interface ArrayNode {
  readonly kind: 'array';
  readonly itemType: OutputArrayItemPrimitiveType;
  readonly nullableItems: boolean;
}
interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
}
type SchemaNode = ObjectNode | ArrayNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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

function withinLimits(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): boolean {
    if (++count > MAX_NODES || depth > MAX_DEPTH) return false;
    if (typeof node === 'string') return node.length <= MAX_STRING_LENGTH;
    if (node === null || typeof node === 'boolean') return true;
    if (typeof node === 'number') return Number.isFinite(node);
    if ((!isPlainRecord(node) && !Array.isArray(node)) || active.has(node)) return false;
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

function parseArrayType(value: unknown): boolean | null {
  if (value === 'array') return false;
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [a, b] = value;
  if ((a === 'array' && b === 'null') || (b === 'array' && a === 'null')) return true;
  return null;
}

function parseItem(
  value: unknown,
): { itemType: OutputArrayItemPrimitiveType; nullableItems: boolean } | null {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, ['type'])) return null;
  const type = value.type;
  if (typeof type === 'string' && (PRIMITIVE_TYPES as readonly string[]).includes(type)) {
    return { itemType: type as OutputArrayItemPrimitiveType, nullableItems: false };
  }
  if (!Array.isArray(type) || type.length !== 2) return null;
  const [a, b] = type;
  if (a === 'null' && typeof b === 'string' && (PRIMITIVE_TYPES as readonly string[]).includes(b)) {
    return { itemType: b as OutputArrayItemPrimitiveType, nullableItems: true };
  }
  if (b === 'null' && typeof a === 'string' && (PRIMITIVE_TYPES as readonly string[]).includes(a)) {
    return { itemType: a as OutputArrayItemPrimitiveType, nullableItems: true };
  }
  return null;
}

function extractNode(value: unknown, depth: number, root: boolean): SchemaNode | null {
  if (depth > MAX_DEPTH || !isPlainRecord(value)) return null;
  if (root && value.$schema !== OUTPUT_ARRAY_ITEM_NULLABILITY_DIALECT) return null;
  if (value.type === 'object') {
    if (
      !hasOnlyKeys(
        value,
        root ? ['$schema', 'type', 'properties', 'required'] : ['type', 'properties', 'required'],
      ) ||
      !isPlainRecord(value.properties)
    )
      return null;
    const properties = new Map<string, SchemaNode>();
    for (const name of Object.keys(value.properties).sort(compareStrings)) {
      if (!PROPERTY_NAME_PATTERN.test(name)) return null;
      const child = extractNode(value.properties[name], depth + 1, false);
      if (!child) return null;
      properties.set(name, child);
    }
    if (value.required !== undefined) {
      if (!Array.isArray(value.required)) return null;
      const seen = new Set<string>();
      for (const name of value.required) {
        if (typeof name !== 'string' || !properties.has(name) || seen.has(name)) return null;
        seen.add(name);
      }
    }
    return { kind: 'object', properties };
  }
  const containerNullable = parseArrayType(value.type);
  if (
    containerNullable === null ||
    !hasOnlyKeys(value, root ? ['$schema', 'type', 'items'] : ['type', 'items'])
  )
    return null;
  const item = parseItem(value.items);
  return item ? { kind: 'array', ...item } : null;
}

function inconclusive(): OutputArrayItemNullabilityResult {
  return {
    validatorVersion: OUTPUT_ARRAY_ITEM_NULLABILITY_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares retained homogeneous array item types under one declared Draft 2020-12 dialect. */
export function compareOutputArrayItemNullability(
  before: unknown,
  after: unknown,
): OutputArrayItemNullabilityResult {
  if (!withinLimits(before) || !withinLimits(after)) return inconclusive();
  const oldRoot = extractNode(before, 0, true);
  const newRoot = extractNode(after, 0, true);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object')
    return inconclusive();
  const diagnostics: OutputArrayItemNullabilityDiagnostic[] = [];
  function compare(
    oldNode: SchemaNode,
    newNode: SchemaNode,
    path: readonly OutputArrayItemPathSegment[],
  ): boolean {
    if (oldNode.kind !== newNode.kind) return false;
    if (oldNode.kind === 'array' && newNode.kind === 'array') {
      if (oldNode.itemType !== newNode.itemType) return false;
      if (oldNode.nullableItems !== newNode.nullableItems)
        diagnostics.push({
          code: newNode.nullableItems
            ? 'array-items-became-nullable'
            : 'array-items-became-non-nullable',
          path,
          itemType: oldNode.itemType,
          evidenceLevel: 'model_inferred',
        });
      return true;
    }
    if (oldNode.kind === 'object' && newNode.kind === 'object') {
      for (const [name, oldChild] of oldNode.properties) {
        const newChild = newNode.properties.get(name);
        if (newChild && !compare(oldChild, newChild, [...path, { kind: 'property', name }]))
          return false;
      }
      return true;
    }
    return false;
  }
  if (!compare(oldRoot, newRoot, [])) return inconclusive();
  return {
    validatorVersion: OUTPUT_ARRAY_ITEM_NULLABILITY_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
