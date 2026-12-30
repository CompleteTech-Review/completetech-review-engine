/** Bounded offline comparison of ModelGuard arrays with inline object items. */
import { compareModelNestedOutputSchemas } from './model-nested-output-schema.js';

export const MODEL_ARRAY_OBJECT_FIELDS_VERSION = '1.0.0';

export type ModelArrayObjectFieldsDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'removed-required-property' | 'required-became-optional';
      readonly path: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'changed-primitive-type';
      readonly path: readonly string[];
      readonly beforeType: 'string' | 'number' | 'integer' | 'boolean' | 'null';
      readonly afterType: 'string' | 'number' | 'integer' | 'boolean' | 'null';
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelArrayObjectFieldsResult {
  readonly validatorVersion: typeof MODEL_ARRAY_OBJECT_FIELDS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelArrayObjectFieldsDiagnostic[];
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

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

function withinAggregateBounds(values: readonly unknown[]): boolean {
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
    return values.every((value) => visit(value, 0));
  } catch {
    return false;
  }
}

function extractObjectArrays(value: unknown): ReadonlyMap<string, Record<string, unknown>> | null {
  if (
    !isPlainRecord(value) ||
    !hasOnlyKeys(value, ['type', 'properties', 'required']) ||
    value.type !== 'object' ||
    !isPlainRecord(value.properties)
  )
    return null;

  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    const required = new Set<string>();
    for (const name of value.required) {
      if (
        typeof name !== 'string' ||
        !PROPERTY_NAME_PATTERN.test(name) ||
        required.has(name) ||
        !Object.hasOwn(value.properties, name)
      )
        return null;
      required.add(name);
    }
  }

  const arrays = new Map<string, Record<string, unknown>>();
  for (const name of Object.keys(value.properties).sort()) {
    if (!PROPERTY_NAME_PATTERN.test(name)) return null;
    const property = value.properties[name];
    if (
      !isPlainRecord(property) ||
      !hasOnlyKeys(property, ['type', 'items']) ||
      property.type !== 'array' ||
      !isPlainRecord(property.items) ||
      property.items.type !== 'object'
    )
      return null;
    arrays.set(name, property.items);
  }
  return arrays;
}

function inconclusive(): ModelArrayObjectFieldsResult {
  return {
    validatorVersion: MODEL_ARRAY_OBJECT_FIELDS_VERSION,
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

/** Compares matching top-level arrays whose items are inline object schemas. */
export function compareModelArrayObjectFields(
  before: unknown,
  after: unknown,
): ModelArrayObjectFieldsResult {
  if (!withinAggregateBounds([before, after])) return inconclusive();
  const oldArrays = extractObjectArrays(before);
  const newArrays = extractObjectArrays(after);
  if (!oldArrays || !newArrays) return inconclusive();

  const diagnostics: ModelArrayObjectFieldsDiagnostic[] = [];
  for (const [property, oldItem] of oldArrays) {
    const newItem = newArrays.get(property);
    if (!newItem) continue;
    const nested = compareModelNestedOutputSchemas(oldItem, newItem);
    if (nested.status === 'inconclusive') return inconclusive();
    for (const diagnostic of nested.diagnostics) {
      if (!('path' in diagnostic)) return inconclusive();
      diagnostics.push({
        ...diagnostic,
        path: [property, 'items', ...diagnostic.path],
      });
    }
  }
  diagnostics.sort((a, b) => ('path' in a && 'path' in b ? comparePath(a.path, b.path) : 0));
  return {
    validatorVersion: MODEL_ARRAY_OBJECT_FIELDS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
