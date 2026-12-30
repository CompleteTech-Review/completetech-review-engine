/** Bounded offline comparison of additionalProperties on decoded ModelGuard schemas. */
export const MODEL_CLOSED_OBJECT_DELTA_VERSION = '1.0.0';

export type ModelClosedObjectDeltaDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'newly-rejects-extra-keys' | 'ceased-rejecting-extra-keys';
      readonly path: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelClosedObjectDeltaResult {
  readonly validatorVersion: typeof MODEL_CLOSED_OBJECT_DELTA_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelClosedObjectDeltaDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
  readonly rejectsExtraKeys: boolean;
}
interface LeafNode {
  readonly kind: 'leaf';
}
type SchemaNode = ObjectNode | LeafNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const OBJECT_KEYS = ['type', 'properties', 'required', 'additionalProperties'] as const;
const LEAF_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;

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

function extract(value: unknown, depth = 0): SchemaNode | null {
  if (depth > MAX_DEPTH || !isPlainRecord(value)) return null;
  if (value.type !== 'object') {
    if (
      typeof value.type === 'string' &&
      (LEAF_TYPES as readonly string[]).includes(value.type) &&
      hasOnlyKeys(value, ['type'])
    )
      return { kind: 'leaf' };
    return null;
  }
  if (!hasOnlyKeys(value, OBJECT_KEYS) || !isPlainRecord(value.properties)) return null;
  if (
    Object.hasOwn(value, 'additionalProperties') &&
    typeof value.additionalProperties !== 'boolean'
  ) {
    return null;
  }
  const properties = new Map<string, SchemaNode>();
  for (const name of Object.keys(value.properties).sort()) {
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
  return {
    kind: 'object',
    properties,
    // JSON Schema permits additional properties when the keyword is omitted.
    rejectsExtraKeys: value.additionalProperties === false,
  };
}

function inconclusive(): ModelClosedObjectDeltaResult {
  return {
    validatorVersion: MODEL_CLOSED_OBJECT_DELTA_VERSION,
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

/** Compares additionalProperties transitions on retained inline object paths only. */
export function compareModelClosedObjectSchemas(
  before: unknown,
  after: unknown,
): ModelClosedObjectDeltaResult {
  if (!withinLimits(before) || !withinLimits(after)) return inconclusive();
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object') {
    return inconclusive();
  }

  const diagnostics: ModelClosedObjectDeltaDiagnostic[] = [];
  let incompatibleShape = false;
  function compare(oldObject: ObjectNode, newObject: ObjectNode, parent: readonly string[]) {
    if (oldObject.rejectsExtraKeys !== newObject.rejectsExtraKeys) {
      diagnostics.push({
        code: newObject.rejectsExtraKeys
          ? 'newly-rejects-extra-keys'
          : 'ceased-rejecting-extra-keys',
        path: parent,
        evidenceLevel: 'model_inferred',
      });
    }
    for (const [name, oldField] of oldObject.properties) {
      const newField = newObject.properties.get(name);
      if (!newField) continue;
      if (oldField.kind === 'object' && newField.kind === 'object') {
        compare(oldField, newField, [...parent, name]);
      } else if (oldField.kind !== newField.kind) incompatibleShape = true;
    }
  }
  compare(oldRoot, newRoot, []);
  if (incompatibleShape) return inconclusive();
  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    return comparePath(a.path, b.path) || a.code.localeCompare(b.code);
  });
  return {
    validatorVersion: MODEL_CLOSED_OBJECT_DELTA_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
