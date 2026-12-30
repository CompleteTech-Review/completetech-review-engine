/** Bounded offline comparison of decoded nested ModelGuard object output schemas. */
export const MODEL_NESTED_OUTPUT_SCHEMA_VERSION = '1.0.0';

const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
export type ModelNestedOutputPrimitiveType = (typeof PRIMITIVE_TYPES)[number];

export type ModelNestedOutputSchemaDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'removed-required-property' | 'required-became-optional';
      readonly path: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'changed-primitive-type';
      readonly path: readonly string[];
      readonly beforeType: ModelNestedOutputPrimitiveType;
      readonly afterType: ModelNestedOutputPrimitiveType;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelNestedOutputSchemaResult {
  readonly validatorVersion: typeof MODEL_NESTED_OUTPUT_SCHEMA_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelNestedOutputSchemaDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
  readonly required: ReadonlySet<string>;
}
interface PrimitiveNode {
  readonly kind: 'primitive';
  readonly type: ModelNestedOutputPrimitiveType;
}
type SchemaNode = ObjectNode | PrimitiveNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const OBJECT_KEYS = ['type', 'properties', 'required'] as const;
const PRIMITIVE_KEYS = ['type'] as const;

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

function isPrimitiveType(value: unknown): value is ModelNestedOutputPrimitiveType {
  return typeof value === 'string' && (PRIMITIVE_TYPES as readonly string[]).includes(value);
}

function extract(value: unknown, depth = 0): SchemaNode | null {
  if (depth > MAX_DEPTH || !isPlainRecord(value)) return null;
  if (value.type === 'object') {
    if (!hasOnlyKeys(value, OBJECT_KEYS) || !isPlainRecord(value.properties)) return null;
    const names = Object.keys(value.properties).sort();
    const properties = new Map<string, SchemaNode>();
    for (const name of names) {
      if (!PROPERTY_NAME_PATTERN.test(name)) return null;
      const field = extract(value.properties[name], depth + 1);
      if (!field) return null;
      properties.set(name, field);
    }
    const required = new Set<string>();
    if (value.required !== undefined) {
      if (!Array.isArray(value.required)) return null;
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
    return { kind: 'object', properties, required };
  }
  if (!hasOnlyKeys(value, PRIMITIVE_KEYS) || !isPrimitiveType(value.type)) return null;
  return { kind: 'primitive', type: value.type };
}

function inconclusive(): ModelNestedOutputSchemaResult {
  return {
    validatorVersion: MODEL_NESTED_OUTPUT_SCHEMA_VERSION,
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

/** Compares requiredness and primitive leaves in the bounded nested object subset. */
export function compareModelNestedOutputSchemas(
  before: unknown,
  after: unknown,
): ModelNestedOutputSchemaResult {
  if (!bound(before) || !bound(after)) return inconclusive();
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object') {
    return inconclusive();
  }

  const diagnostics: ModelNestedOutputSchemaDiagnostic[] = [];
  let incompatibleShape = false;
  function compare(oldObject: ObjectNode, newObject: ObjectNode, parent: readonly string[]) {
    for (const [name, oldField] of oldObject.properties) {
      const path = [...parent, name];
      const newField = newObject.properties.get(name);
      if (!newField) {
        if (oldObject.required.has(name)) {
          diagnostics.push({
            code: 'removed-required-property',
            path,
            evidenceLevel: 'model_inferred',
          });
        }
        continue;
      }
      if (oldObject.required.has(name) && !newObject.required.has(name)) {
        diagnostics.push({
          code: 'required-became-optional',
          path,
          evidenceLevel: 'model_inferred',
        });
      }
      if (oldField.kind === 'primitive' && newField.kind === 'primitive') {
        if (oldField.type !== newField.type) {
          diagnostics.push({
            code: 'changed-primitive-type',
            path,
            beforeType: oldField.type,
            afterType: newField.type,
            evidenceLevel: 'model_inferred',
          });
        }
      } else if (oldField.kind === 'object' && newField.kind === 'object') {
        compare(oldField, newField, path);
      } else incompatibleShape = true;
    }
  }
  compare(oldRoot, newRoot, []);
  if (incompatibleShape) return inconclusive();
  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    return comparePath(a.path, b.path);
  });
  return {
    validatorVersion: MODEL_NESTED_OUTPUT_SCHEMA_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
