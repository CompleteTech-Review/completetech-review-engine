/** Bounded offline comparison of scalar const constraints on decoded ModelGuard output schemas. */
export const MODEL_OUTPUT_CONSTANT_DELTA_VERSION = '1.0.0';

const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
export type ModelOutputConstantType = (typeof PRIMITIVE_TYPES)[number];

export type ModelOutputConstantDeltaDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'newly-fixed-value' | 'changed-constant' | 'relaxed-constant';
      readonly path: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputConstantDeltaResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_CONSTANT_DELTA_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputConstantDeltaDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
}

interface PrimitiveNode {
  readonly kind: 'primitive';
  readonly type: ModelOutputConstantType;
  readonly hasConst: boolean;
  readonly constant?: string | number | boolean | null;
}

type SchemaNode = ObjectNode | PrimitiveNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const OBJECT_KEYS = ['type', 'properties', 'required'] as const;
const PRIMITIVE_KEYS = ['type', 'const'] as const;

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

function isPrimitiveType(value: unknown): value is ModelOutputConstantType {
  return typeof value === 'string' && (PRIMITIVE_TYPES as readonly string[]).includes(value);
}

function scalarMatchesType(value: unknown, type: ModelOutputConstantType): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string' && value.length <= MAX_STRING_LENGTH;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isSafeInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
  }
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
  if (!isPrimitiveType(value.type) || !hasOnlyKeys(value, PRIMITIVE_KEYS)) return null;
  const hasConst = Object.hasOwn(value, 'const');
  if (hasConst && !scalarMatchesType(value.const, value.type)) return null;
  return {
    kind: 'primitive',
    type: value.type,
    hasConst,
    ...(hasConst ? { constant: value.const as string | number | boolean | null } : {}),
  };
}

function inconclusive(): ModelOutputConstantDeltaResult {
  return {
    validatorVersion: MODEL_OUTPUT_CONSTANT_DELTA_VERSION,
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

/** Compares scalar const presence and changes on retained properties in nested object schemas. */
export function compareModelOutputConstantDelta(
  before: unknown,
  after: unknown,
): ModelOutputConstantDeltaResult {
  if (!bound(before) || !bound(after)) return inconclusive();
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object') {
    return inconclusive();
  }

  const diagnostics: ModelOutputConstantDeltaDiagnostic[] = [];
  let incompatibleShape = false;
  function compare(oldObject: ObjectNode, newObject: ObjectNode, parent: readonly string[]): void {
    for (const [name, oldField] of oldObject.properties) {
      const newField = newObject.properties.get(name);
      if (!newField) continue;
      const path = [...parent, name];
      if (oldField.kind === 'object' && newField.kind === 'object') {
        compare(oldField, newField, path);
      } else if (oldField.kind === 'primitive' && newField.kind === 'primitive') {
        if (oldField.type !== newField.type) {
          incompatibleShape = true;
        } else if (!oldField.hasConst && newField.hasConst) {
          diagnostics.push({ code: 'newly-fixed-value', path, evidenceLevel: 'model_inferred' });
        } else if (oldField.hasConst && !newField.hasConst) {
          diagnostics.push({ code: 'relaxed-constant', path, evidenceLevel: 'model_inferred' });
        } else if (
          oldField.hasConst &&
          newField.hasConst &&
          !Object.is(oldField.constant, newField.constant)
        ) {
          diagnostics.push({ code: 'changed-constant', path, evidenceLevel: 'model_inferred' });
        }
      } else {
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
    validatorVersion: MODEL_OUTPUT_CONSTANT_DELTA_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
