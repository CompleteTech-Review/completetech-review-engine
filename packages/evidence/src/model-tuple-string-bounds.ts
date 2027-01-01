import {
  MODEL_OUTPUT_TUPLE_SCHEMA_DIALECT,
  type ModelOutputTuplePathSegment,
} from './model-output-tuple-shape.js';

/** Bounded offline comparison of string lengths at retained tuple output positions. */
export const MODEL_TUPLE_STRING_BOUNDS_VERSION = '1.0.0';

type DiagnosticCode = 'decreased-min-length' | 'increased-max-length' | 'removed-max-length';
export type ModelTupleStringBoundsDiagnostic =
  | {
      readonly code: DiagnosticCode;
      readonly path: readonly ModelOutputTuplePathSegment[];
      readonly beforeLimit: number;
      readonly afterLimit?: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface ModelTupleStringBoundsResult {
  readonly validatorVersion: typeof MODEL_TUPLE_STRING_BOUNDS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelTupleStringBoundsDiagnostic[];
}

interface TupleNode {
  readonly kind: 'tuple';
  readonly prefixItems: readonly SchemaNode[];
  readonly maxItems: number | null;
}
interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
}
interface StringNode {
  readonly kind: 'string';
  readonly minLength: number;
  readonly maxLength: number | null;
}
interface OtherNode {
  readonly kind: 'other';
}
interface HomogeneousArrayNode {
  readonly kind: 'homogeneous-array';
}
type SchemaNode = TupleNode | ObjectNode | StringNode | OtherNode | HomogeneousArrayNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const PRIMITIVE_TYPES = ['number', 'integer', 'boolean', 'null'] as const;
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
function validLimit(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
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

function extractNode(value: unknown, depth: number, isRoot: boolean): SchemaNode | null {
  if (depth > MAX_DEPTH || !isPlainRecord(value)) return null;
  if (isRoot && value.$schema !== MODEL_OUTPUT_TUPLE_SCHEMA_DIALECT) return null;
  const rootExtra = isRoot ? ['$schema'] : [];
  if (value.type === 'array') {
    if (value.prefixItems === undefined) {
      if (!hasOnlyKeys(value, [...rootExtra, 'type', 'items'])) return null;
      return value.items === undefined ||
        typeof value.items === 'boolean' ||
        isPlainRecord(value.items)
        ? { kind: 'homogeneous-array' }
        : null;
    }
    if (
      !hasOnlyKeys(value, [...rootExtra, 'type', 'prefixItems', 'items', 'maxItems']) ||
      !Array.isArray(value.prefixItems) ||
      value.prefixItems.length === 0 ||
      typeof value.items !== 'boolean' ||
      (value.maxItems !== undefined && !validLimit(value.maxItems))
    )
      return null;
    const prefixItems: SchemaNode[] = [];
    for (const item of value.prefixItems) {
      const parsed = extractNode(item, depth + 1, false);
      if (!parsed) return null;
      prefixItems.push(parsed);
    }
    return { kind: 'tuple', prefixItems, maxItems: (value.maxItems as number | undefined) ?? null };
  }
  if (value.type === 'object') {
    if (
      !hasOnlyKeys(value, [...rootExtra, 'type', 'properties', 'required']) ||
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
          !Object.hasOwn(value.properties, name) ||
          required.has(name)
        )
          return null;
        required.add(name);
      }
    }
    const properties = new Map<string, SchemaNode>();
    for (const name of Object.keys(value.properties).sort(compareStrings)) {
      if (!PROPERTY_NAME_PATTERN.test(name)) return null;
      const parsed = extractNode(value.properties[name], depth + 1, false);
      if (!parsed) return null;
      properties.set(name, parsed);
    }
    return { kind: 'object', properties };
  }
  if (value.type === 'string') {
    if (
      !hasOnlyKeys(value, [...rootExtra, 'type', 'minLength', 'maxLength']) ||
      (isRoot && (value.minLength !== undefined || value.maxLength !== undefined)) ||
      (value.minLength !== undefined && !validLimit(value.minLength)) ||
      (value.maxLength !== undefined && !validLimit(value.maxLength))
    )
      return null;
    const minLength = (value.minLength as number | undefined) ?? 0;
    const maxLength = (value.maxLength as number | undefined) ?? null;
    if (maxLength !== null && minLength > maxLength) return null;
    return { kind: 'string', minLength, maxLength };
  }
  if (
    isRoot ||
    !hasOnlyKeys(value, ['type']) ||
    !(PRIMITIVE_TYPES as readonly unknown[]).includes(value.type)
  )
    return null;
  return { kind: 'other' };
}

function inconclusive(): ModelTupleStringBoundsResult {
  return {
    validatorVersion: MODEL_TUPLE_STRING_BOUNDS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}
function compareSegment(a: ModelOutputTuplePathSegment, b: ModelOutputTuplePathSegment): number {
  if (a.kind !== b.kind) return a.kind === 'property' ? -1 : 1;
  if (a.kind === 'property' && b.kind === 'property') return compareStrings(a.name, b.name);
  if (a.kind === 'tuple' && b.kind === 'tuple') return a.index - b.index;
  return 0;
}
function comparePath(
  a: readonly ModelOutputTuplePathSegment[],
  b: readonly ModelOutputTuplePathSegment[],
): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const diff = compareSegment(a[i]!, b[i]!);
    if (diff) return diff;
  }
  return a.length - b.length;
}

/** Compares explicit string bounds at common retained positions of Draft 2020-12 tuples. */
export function compareModelTupleStringBounds(
  before: unknown,
  after: unknown,
): ModelTupleStringBoundsResult {
  if (!withinLimits(before) || !withinLimits(after)) return inconclusive();
  const oldRoot = extractNode(before, 0, true);
  const newRoot = extractNode(after, 0, true);
  if (!oldRoot || !newRoot) return inconclusive();
  if (oldRoot.kind === 'homogeneous-array' && newRoot.kind === 'homogeneous-array') {
    return {
      validatorVersion: MODEL_TUPLE_STRING_BOUNDS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    };
  }
  const diagnostics: ModelTupleStringBoundsDiagnostic[] = [];
  let incompatible = false;
  function compare(
    oldNode: SchemaNode,
    newNode: SchemaNode,
    path: readonly ModelOutputTuplePathSegment[],
  ): void {
    if (oldNode.kind === 'string' && newNode.kind === 'string') {
      if (newNode.minLength < oldNode.minLength)
        diagnostics.push({
          code: 'decreased-min-length',
          path,
          beforeLimit: oldNode.minLength,
          afterLimit: newNode.minLength,
          evidenceLevel: 'model_inferred',
        });
      if (oldNode.maxLength !== null && newNode.maxLength === null)
        diagnostics.push({
          code: 'removed-max-length',
          path,
          beforeLimit: oldNode.maxLength,
          evidenceLevel: 'model_inferred',
        });
      else if (
        oldNode.maxLength !== null &&
        newNode.maxLength !== null &&
        newNode.maxLength > oldNode.maxLength
      )
        diagnostics.push({
          code: 'increased-max-length',
          path,
          beforeLimit: oldNode.maxLength,
          afterLimit: newNode.maxLength,
          evidenceLevel: 'model_inferred',
        });
      return;
    }
    if (oldNode.kind === 'tuple' && newNode.kind === 'tuple') {
      const commonLength = Math.min(oldNode.prefixItems.length, newNode.prefixItems.length);
      for (let index = 0; index < commonLength; index++) {
        if (newNode.maxItems !== null && index >= newNode.maxItems) continue;
        compare(oldNode.prefixItems[index]!, newNode.prefixItems[index]!, [
          ...path,
          { kind: 'tuple', index },
        ]);
      }
      return;
    }
    if (oldNode.kind === 'object' && newNode.kind === 'object') {
      for (const [name, oldField] of oldNode.properties) {
        const newField = newNode.properties.get(name);
        if (newField) compare(oldField, newField, [...path, { kind: 'property', name }]);
      }
      return;
    }
    if (
      (oldNode.kind === 'other' && newNode.kind === 'other') ||
      (oldNode.kind === 'homogeneous-array' && newNode.kind === 'homogeneous-array')
    )
      return;
    incompatible = true;
  }
  compare(oldRoot, newRoot, []);
  if (incompatible) return inconclusive();
  diagnostics.sort((a, b) =>
    !('path' in a)
      ? -1
      : !('path' in b)
        ? 1
        : comparePath(a.path, b.path) || compareStrings(a.code, b.code),
  );
  return {
    validatorVersion: MODEL_TUPLE_STRING_BOUNDS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
