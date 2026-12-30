/** Bounded offline comparison of decoded ModelGuard dictionary value schemas. */
export const MODEL_OUTPUT_MAP_VALUES_VERSION = '1.0.0';

export type ModelOutputMapValuePrimitiveType = 'string' | 'number' | 'integer' | 'boolean' | 'null';
export type ModelOutputMapValuesDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'changed-map-value-type';
      readonly path: readonly string[];
      readonly beforeType: ModelOutputMapValuePrimitiveType;
      readonly afterType: ModelOutputMapValuePrimitiveType;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'map-became-unconstrained';
      readonly path: readonly string[];
      readonly beforeType: ModelOutputMapValuePrimitiveType;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputMapValuesResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_MAP_VALUES_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputMapValuesDiagnostic[];
}

const PRIMITIVE_TYPES: readonly string[] = ['string', 'number', 'integer', 'boolean', 'null'];
const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const isPropertyName = (name: string): boolean => name.length > 0 && name.length <= 128;
const comparePath = (a: readonly string[], b: readonly string[]): number => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  }
  return a.length - b.length;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function isBounded(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): boolean {
    if (++count > MAX_NODES || depth > MAX_DEPTH) return false;
    if (typeof node === 'string') return node.length <= MAX_STRING_LENGTH;
    if (node === null || typeof node === 'boolean') return true;
    if (typeof node === 'number') return Number.isFinite(node);
    if ((!isRecord(node) && !Array.isArray(node)) || active.has(node)) return false;
    active.add(node);
    const keys = Reflect.ownKeys(node);
    const array = Array.isArray(node);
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

interface ObjectNode {
  readonly properties: ReadonlyMap<string, SchemaNode>;
  readonly mapValue?: ModelOutputMapValuePrimitiveType;
  readonly mapClosed: boolean;
}
interface PrimitiveNode {
  readonly type: ModelOutputMapValuePrimitiveType;
}
type SchemaNode = ObjectNode | PrimitiveNode;

function parseSchema(value: unknown, depth = 0): SchemaNode | null {
  if (depth > MAX_DEPTH || !isRecord(value)) return null;
  if (value.type !== 'object') {
    if (
      Object.keys(value).length !== 1 ||
      typeof value.type !== 'string' ||
      !PRIMITIVE_TYPES.includes(value.type)
    )
      return null;
    return { type: value.type as ModelOutputMapValuePrimitiveType };
  }
  if (
    Object.keys(value).some(
      (key) => !['type', 'properties', 'required', 'additionalProperties'].includes(key),
    ) ||
    (value.properties !== undefined && !isRecord(value.properties))
  )
    return null;
  const properties = new Map<string, SchemaNode>();
  const rawProperties = value.properties ?? {};
  for (const name of Object.keys(rawProperties).sort()) {
    if (!isPropertyName(name)) return null;
    const parsed = parseSchema(rawProperties[name], depth + 1);
    if (!parsed) return null;
    properties.set(name, parsed);
  }
  const required = value.required;
  if (required !== undefined) {
    if (!Array.isArray(required)) return null;
    const seen = new Set<string>();
    for (const name of required) {
      if (
        typeof name !== 'string' ||
        !isPropertyName(name) ||
        !properties.has(name) ||
        seen.has(name)
      )
        return null;
      seen.add(name);
    }
  }
  let mapValue: ModelOutputMapValuePrimitiveType | undefined;
  let mapClosed = false;
  if (Object.hasOwn(value, 'additionalProperties')) {
    if (value.additionalProperties === false) mapClosed = true;
    else {
      const mapSchema = value.additionalProperties;
      if (
        !isRecord(mapSchema) ||
        Object.keys(mapSchema).length !== 1 ||
        typeof mapSchema.type !== 'string' ||
        !PRIMITIVE_TYPES.includes(mapSchema.type)
      )
        return null;
      mapValue = mapSchema.type as ModelOutputMapValuePrimitiveType;
    }
  }
  return mapValue === undefined ? { properties, mapClosed } : { properties, mapValue, mapClosed };
}

function inconclusive(): ModelOutputMapValuesResult {
  return {
    validatorVersion: MODEL_OUTPUT_MAP_VALUES_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares inline primitive dictionary value contracts in a bounded object subset. */
export function compareModelOutputMapValues(
  before: unknown,
  after: unknown,
): ModelOutputMapValuesResult {
  if (!isBounded(before) || !isBounded(after)) return inconclusive();
  const oldRoot = parseSchema(before);
  const newRoot = parseSchema(after);
  if (!oldRoot || !newRoot || !('properties' in oldRoot) || !('properties' in newRoot))
    return inconclusive();
  const diagnostics: ModelOutputMapValuesDiagnostic[] = [];
  function compare(oldObject: ObjectNode, newObject: ObjectNode, parent: readonly string[]): void {
    if (oldObject.mapValue !== undefined) {
      if (newObject.mapValue !== undefined && oldObject.mapValue !== newObject.mapValue) {
        diagnostics.push({
          code: 'changed-map-value-type',
          path: parent,
          beforeType: oldObject.mapValue,
          afterType: newObject.mapValue,
          evidenceLevel: 'model_inferred',
        });
      } else if (newObject.mapValue === undefined && !newObject.mapClosed) {
        diagnostics.push({
          code: 'map-became-unconstrained',
          path: parent,
          beforeType: oldObject.mapValue,
          evidenceLevel: 'model_inferred',
        });
      }
    }
    for (const [name, oldField] of oldObject.properties) {
      const newField = newObject.properties.get(name);
      if (newField && 'properties' in oldField && 'properties' in newField)
        compare(oldField, newField, [...parent, name]);
      else if (newField && 'properties' in oldField !== 'properties' in newField)
        throw new Error('unsupported schema shape');
    }
  }
  try {
    compare(oldRoot, newRoot, []);
  } catch {
    return inconclusive();
  }
  diagnostics.sort((a, b) =>
    !('path' in a) ? -1 : !('path' in b) ? 1 : comparePath(a.path, b.path),
  );
  return {
    validatorVersion: MODEL_OUTPUT_MAP_VALUES_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
