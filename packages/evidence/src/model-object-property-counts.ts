/** Bounded offline comparison of object property-count constraints in ModelGuard output schemas. */
export const MODEL_OBJECT_PROPERTY_COUNTS_VERSION = '1.0.0';

export type ModelObjectPropertyCountsDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'tightened-minimum' | 'tightened-maximum';
      readonly path: readonly string[];
      readonly beforeValue?: number;
      readonly afterValue: number;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelObjectPropertyCountsResult {
  readonly validatorVersion: typeof MODEL_OBJECT_PROPERTY_COUNTS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelObjectPropertyCountsDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
  readonly minimum: number;
  readonly maximum?: number;
}
interface PrimitiveNode {
  readonly kind: 'primitive';
}
type SchemaNode = ObjectNode | PrimitiveNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const OBJECT_KEYS = [
  'type',
  'properties',
  'required',
  'minProperties',
  'maxProperties',
  'additionalProperties',
] as const;
const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;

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

function bound(value: unknown): boolean {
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

function readCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function extract(value: unknown, depth = 0): SchemaNode | null {
  if (depth > MAX_DEPTH || !isPlainRecord(value)) return null;
  if (value.type === 'object') {
    if (!hasOnlyKeys(value, OBJECT_KEYS) || !isPlainRecord(value.properties)) return null;
    const minimum = value.minProperties === undefined ? 0 : readCount(value.minProperties);
    const maximum = value.maxProperties === undefined ? undefined : readCount(value.maxProperties);
    if (minimum === null || maximum === null || (maximum !== undefined && minimum > maximum))
      return null;

    const names = Object.keys(value.properties).sort();
    const properties = new Map<string, SchemaNode>();
    for (const name of names) {
      if (!PROPERTY_NAME_PATTERN.test(name)) return null;
      const field = extract(value.properties[name], depth + 1);
      if (!field) return null;
      properties.set(name, field);
    }
    if (value.required !== undefined) {
      if (!Array.isArray(value.required)) return null;
      const required = new Set<string>();
      for (const name of value.required) {
        if (
          typeof name !== 'string' ||
          !PROPERTY_NAME_PATTERN.test(name) ||
          !properties.has(name) ||
          required.has(name)
        )
          return null;
        required.add(name);
      }
    }
    return { kind: 'object', properties, minimum, ...(maximum === undefined ? {} : { maximum }) };
  }
  if (
    hasOnlyKeys(value, ['type']) &&
    typeof value.type === 'string' &&
    (PRIMITIVE_TYPES as readonly string[]).includes(value.type)
  )
    return { kind: 'primitive' };
  return null;
}

function inconclusive(): ModelObjectPropertyCountsResult {
  return {
    validatorVersion: MODEL_OBJECT_PROPERTY_COUNTS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    if (a[index] !== b[index]) return a[index]! < b[index]! ? -1 : 1;
  }
  return a.length - b.length;
}

/** Compares effective property-count bounds at the root and retained named object properties. */
export function compareModelObjectPropertyCounts(
  before: unknown,
  after: unknown,
): ModelObjectPropertyCountsResult {
  if (!bound(before) || !bound(after)) return inconclusive();
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object') {
    return inconclusive();
  }

  const diagnostics: ModelObjectPropertyCountsDiagnostic[] = [];
  let incompatibleShape = false;
  function compare(oldObject: ObjectNode, newObject: ObjectNode, path: readonly string[]): void {
    if (newObject.minimum > oldObject.minimum) {
      diagnostics.push({
        code: 'tightened-minimum',
        path,
        beforeValue: oldObject.minimum,
        afterValue: newObject.minimum,
        evidenceLevel: 'model_inferred',
      });
    }
    if (
      newObject.maximum !== undefined &&
      (oldObject.maximum === undefined || newObject.maximum < oldObject.maximum)
    ) {
      diagnostics.push({
        code: 'tightened-maximum',
        path,
        ...(oldObject.maximum === undefined ? {} : { beforeValue: oldObject.maximum }),
        afterValue: newObject.maximum,
        evidenceLevel: 'model_inferred',
      });
    }
    for (const [name, oldField] of oldObject.properties) {
      const newField = newObject.properties.get(name);
      if (!newField) continue;
      if (oldField.kind === 'object' && newField.kind === 'object') {
        compare(oldField, newField, [...path, name]);
      } else if (oldField.kind !== newField.kind) {
        incompatibleShape = true;
      }
    }
  }
  compare(oldRoot, newRoot, []);
  if (incompatibleShape) return inconclusive();

  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    const pathDelta = comparePath(a.path, b.path);
    if (pathDelta !== 0) return pathDelta;
    return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
  });
  return {
    validatorVersion: MODEL_OBJECT_PROPERTY_COUNTS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
