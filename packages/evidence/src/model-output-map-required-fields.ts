/** Bounded offline comparison of required fields in ModelGuard dictionary values. */
export const MODEL_OUTPUT_MAP_REQUIRED_FIELDS_VERSION = '1.0.0';

export type ModelOutputMapRequiredFieldsDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'map-value-field-became-optional';
      readonly mapPath: readonly string[];
      readonly fieldPath: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputMapRequiredFieldsResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_MAP_REQUIRED_FIELDS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputMapRequiredFieldsDiagnostic[];
}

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
  readonly required: ReadonlySet<string>;
  readonly mapValue?: SchemaNode;
}
interface LeafNode {
  readonly kind: 'leaf';
}
type SchemaNode = ObjectNode | LeafNode;

function parseSchema(value: unknown, depth = 0): SchemaNode | null {
  if (depth > MAX_DEPTH || !isRecord(value)) return null;
  if (value.type !== 'object') {
    if (
      Object.keys(value).length !== 1 ||
      typeof value.type !== 'string' ||
      !['string', 'number', 'integer', 'boolean', 'null'].includes(value.type)
    )
      return null;
    return { kind: 'leaf' };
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
  const required = new Set<string>();
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    for (const name of value.required) {
      if (
        typeof name !== 'string' ||
        !isPropertyName(name) ||
        !properties.has(name) ||
        required.has(name)
      )
        return null;
      required.add(name);
    }
  }
  let mapValue: SchemaNode | undefined;
  if (Object.hasOwn(value, 'additionalProperties')) {
    if (value.additionalProperties !== false) {
      const parsed = parseSchema(value.additionalProperties, depth + 1);
      if (!parsed) return null;
      mapValue = parsed;
    }
  }
  return { properties, required, ...(mapValue === undefined ? {} : { mapValue }) };
}

function inconclusive(): ModelOutputMapRequiredFieldsResult {
  return {
    validatorVersion: MODEL_OUTPUT_MAP_REQUIRED_FIELDS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares required fields in object-valued additionalProperties on retained paths. */
export function compareModelOutputMapRequiredFields(
  before: unknown,
  after: unknown,
): ModelOutputMapRequiredFieldsResult {
  if (!isBounded(before) || !isBounded(after)) return inconclusive();
  const oldRoot = parseSchema(before);
  const newRoot = parseSchema(after);
  if (!oldRoot || !newRoot || !('properties' in oldRoot) || !('properties' in newRoot))
    return inconclusive();

  const diagnostics: ModelOutputMapRequiredFieldsDiagnostic[] = [];
  let incompatibleShape = false;
  function compareObjects(oldObject: ObjectNode, newObject: ObjectNode, path: readonly string[]) {
    for (const [name, oldField] of oldObject.properties) {
      const newField = newObject.properties.get(name);
      if (!newField) continue;
      if ('properties' in oldField && 'properties' in newField) {
        compareObjects(oldField, newField, [...path, name]);
      } else if ('properties' in oldField !== 'properties' in newField) {
        incompatibleShape = true;
      }
    }
    if (
      oldObject.mapValue &&
      newObject.mapValue &&
      'properties' in oldObject.mapValue &&
      'properties' in newObject.mapValue
    ) {
      compareValue(oldObject.mapValue, newObject.mapValue, path, []);
    }
  }
  function compareValue(
    oldValue: ObjectNode,
    newValue: ObjectNode,
    mapPath: readonly string[],
    fieldPath: readonly string[],
  ) {
    for (const name of oldValue.required) {
      if (newValue.properties.has(name) && !newValue.required.has(name)) {
        diagnostics.push({
          code: 'map-value-field-became-optional',
          mapPath,
          fieldPath: [...fieldPath, name],
          evidenceLevel: 'model_inferred',
        });
      }
    }
    for (const [name, oldField] of oldValue.properties) {
      const newField = newValue.properties.get(name);
      if (!newField) continue;
      if ('properties' in oldField && 'properties' in newField) {
        compareValue(oldField, newField, mapPath, [...fieldPath, name]);
      } else if ('properties' in oldField !== 'properties' in newField) {
        incompatibleShape = true;
      }
    }
    if (
      oldValue.mapValue &&
      newValue.mapValue &&
      'properties' in oldValue.mapValue &&
      'properties' in newValue.mapValue
    ) {
      compareValue(oldValue.mapValue, newValue.mapValue, [...mapPath, '*'], []);
    }
  }
  compareObjects(oldRoot, newRoot, []);
  if (incompatibleShape) return inconclusive();
  diagnostics.sort(
    (a, b) =>
      (!('mapPath' in a) ? -1 : !('mapPath' in b) ? 1 : comparePath(a.mapPath, b.mapPath)) ||
      (!('fieldPath' in a) ? -1 : !('fieldPath' in b) ? 1 : comparePath(a.fieldPath, b.fieldPath)),
  );
  return {
    validatorVersion: MODEL_OUTPUT_MAP_REQUIRED_FIELDS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
