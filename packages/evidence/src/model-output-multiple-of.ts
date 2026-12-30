/** Bounded offline comparison of explicit multipleOf constraints on decoded ModelGuard integer output schemas. */
export const MODEL_OUTPUT_MULTIPLE_OF_VERSION = '1.0.0';

const OTHER_PRIMITIVE_TYPES = ['number', 'string', 'boolean', 'null'] as const;

export type ModelOutputMultipleOfDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'tightened-multiple-of';
      readonly path: readonly string[];
      readonly beforeMultipleOf?: number;
      readonly afterMultipleOf: number;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputMultipleOfResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_MULTIPLE_OF_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputMultipleOfDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
}

interface IntegerNode {
  readonly kind: 'integer';
  readonly multipleOf?: number;
}

interface OtherPrimitiveNode {
  readonly kind: 'other-primitive';
}

type SchemaNode = ObjectNode | IntegerNode | OtherPrimitiveNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const OBJECT_KEYS = ['type', 'properties', 'required'] as const;
const INTEGER_KEYS = ['type', 'multipleOf'] as const;
const OTHER_PRIMITIVE_KEYS = ['type'] as const;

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

function readPositiveSafeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : null;
}

function isOtherPrimitiveType(value: unknown): boolean {
  return typeof value === 'string' && (OTHER_PRIMITIVE_TYPES as readonly string[]).includes(value);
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

function extractInteger(value: Record<string, unknown>): IntegerNode | null {
  if (!hasOnlyKeys(value, INTEGER_KEYS)) return null;
  if (value.multipleOf === undefined) return { kind: 'integer' };
  const multipleOf = readPositiveSafeInteger(value.multipleOf);
  if (multipleOf === null) return null;
  return { kind: 'integer', multipleOf };
}

function extract(value: unknown, depth = 0): SchemaNode | null {
  if (depth > MAX_DEPTH || !isPlainRecord(value)) return null;
  if (value.type === 'object') {
    if (!hasOnlyKeys(value, OBJECT_KEYS) || !isPlainRecord(value.properties)) return null;
    const names = Object.keys(value.properties).sort(compareStrings);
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
    return { kind: 'object', properties };
  }
  if (value.type === 'integer') {
    return extractInteger(value);
  }
  if (hasOnlyKeys(value, OTHER_PRIMITIVE_KEYS) && isOtherPrimitiveType(value.type)) {
    return { kind: 'other-primitive' };
  }
  return null;
}

function excludesFormerMultiples(
  before: number | undefined,
  after: number | undefined,
): after is number {
  const afterDivisor = after ?? 1;
  if (afterDivisor === 1) return false;
  const beforeDivisor = before ?? 1;
  return beforeDivisor % afterDivisor !== 0;
}

function inconclusive(): ModelOutputMultipleOfResult {
  return {
    validatorVersion: MODEL_OUTPUT_MULTIPLE_OF_VERSION,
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

/** Compares explicit multipleOf constraints on retained unconstrained integer output properties. */
export function compareModelOutputMultipleOf(
  before: unknown,
  after: unknown,
): ModelOutputMultipleOfResult {
  if (!bound(before) || !bound(after)) return inconclusive();
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object') {
    return inconclusive();
  }

  const diagnostics: ModelOutputMultipleOfDiagnostic[] = [];
  let incompatibleShape = false;

  function compare(oldObject: ObjectNode, newObject: ObjectNode, parent: readonly string[]): void {
    for (const [name, oldField] of oldObject.properties) {
      const newField = newObject.properties.get(name);
      if (!newField) continue;
      const path = [...parent, name];
      if (oldField.kind === 'object' && newField.kind === 'object') {
        compare(oldField, newField, path);
      } else if (oldField.kind === 'integer' && newField.kind === 'integer') {
        if (excludesFormerMultiples(oldField.multipleOf, newField.multipleOf)) {
          diagnostics.push({
            code: 'tightened-multiple-of',
            path,
            ...(oldField.multipleOf === undefined ? {} : { beforeMultipleOf: oldField.multipleOf }),
            afterMultipleOf: newField.multipleOf,
            evidenceLevel: 'model_inferred',
          });
        }
      } else if (oldField.kind === 'object' || newField.kind === 'object') {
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
    return compareStrings(a.code, b.code);
  });

  return {
    validatorVersion: MODEL_OUTPUT_MULTIPLE_OF_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
