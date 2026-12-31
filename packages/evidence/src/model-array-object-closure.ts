/** Bounded offline comparison of closed object schemas used as homogeneous array items. */
export const MODEL_ARRAY_OBJECT_CLOSURE_VERSION = '1.0.0';

export type ModelArrayObjectClosureDiagnostic =
  | {
      readonly code: 'ceased-rejecting-extra-keys' | 'newly-rejects-extra-keys';
      readonly path: readonly string[];
      readonly keys: readonly [];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'added-declared-keys' | 'removed-declared-keys';
      readonly path: readonly string[];
      readonly keys: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface ModelArrayObjectClosureResult {
  readonly validatorVersion: typeof MODEL_ARRAY_OBJECT_CLOSURE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelArrayObjectClosureDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, Node>;
  readonly rejectsExtraKeys: boolean;
}
interface ArrayNode {
  readonly kind: 'array';
  readonly items: Node;
}
interface LeafNode {
  readonly kind: 'leaf';
}
type Node = ObjectNode | ArrayNode | LeafNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const LEAF_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;

function record(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function only(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function bounded(value: unknown): boolean {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): boolean {
    if (++count > MAX_NODES || depth > MAX_DEPTH) return false;
    if (typeof node === 'string') return node.length <= MAX_STRING_LENGTH;
    if (node === null || typeof node === 'boolean') return true;
    if (typeof node === 'number') return Number.isFinite(node);
    if ((!record(node) && !Array.isArray(node)) || active.has(node)) return false;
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

function parse(value: unknown, depth = 0): Node | null {
  if (depth > MAX_DEPTH || !record(value)) return null;
  if (typeof value.type !== 'string') return null;
  if ((LEAF_TYPES as readonly string[]).includes(value.type)) {
    return only(value, ['type']) ? { kind: 'leaf' } : null;
  }
  if (value.type === 'array') {
    if (!only(value, ['type', 'items'])) return null;
    // Tuple forms are explicitly outside this evidence check.
    if (Array.isArray(value.items)) return { kind: 'leaf' };
    const items = parse(value.items, depth + 1);
    return items ? { kind: 'array', items } : null;
  }
  if (
    value.type !== 'object' ||
    !only(value, ['type', 'properties', 'required', 'additionalProperties', 'patternProperties']) ||
    Object.hasOwn(value, 'patternProperties') ||
    !record(value.properties)
  )
    return null;
  if (
    Object.hasOwn(value, 'additionalProperties') &&
    typeof value.additionalProperties !== 'boolean'
  )
    return null;
  const properties = new Map<string, Node>();
  for (const key of Object.keys(value.properties).sort()) {
    if (!NAME.test(key)) return null;
    const child = parse(value.properties[key], depth + 1);
    if (!child) return null;
    properties.set(key, child);
  }
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    const seen = new Set<string>();
    for (const key of value.required) {
      if (typeof key !== 'string' || !NAME.test(key) || !properties.has(key) || seen.has(key))
        return null;
      seen.add(key);
    }
  }
  return { kind: 'object', properties, rejectsExtraKeys: value.additionalProperties === false };
}

function inconclusive(): ModelArrayObjectClosureResult {
  return {
    validatorVersion: MODEL_ARRAY_OBJECT_CLOSURE_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++)
    if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  return a.length - b.length;
}

/** Reports closure and declared-key deltas for retained homogeneous array item objects. */
export function compareModelArrayObjectClosure(
  before: unknown,
  after: unknown,
): ModelArrayObjectClosureResult {
  if (!bounded(before) || !bounded(after)) return inconclusive();
  const oldRoot = parse(before);
  const newRoot = parse(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object')
    return inconclusive();

  const diagnostics: ModelArrayObjectClosureDiagnostic[] = [];
  function compareObjects(oldNode: ObjectNode, newNode: ObjectNode, path: readonly string[]): void {
    if (oldNode.rejectsExtraKeys !== newNode.rejectsExtraKeys) {
      diagnostics.push({
        code: newNode.rejectsExtraKeys ? 'newly-rejects-extra-keys' : 'ceased-rejecting-extra-keys',
        path,
        keys: [],
        evidenceLevel: 'model_inferred',
      });
    }
    const added = [...newNode.properties.keys()]
      .filter((key) => !oldNode.properties.has(key))
      .sort();
    const removed = [...oldNode.properties.keys()]
      .filter((key) => !newNode.properties.has(key))
      .sort();
    if (added.length)
      diagnostics.push({
        code: 'added-declared-keys',
        path,
        keys: added,
        evidenceLevel: 'model_inferred',
      });
    if (removed.length)
      diagnostics.push({
        code: 'removed-declared-keys',
        path,
        keys: removed,
        evidenceLevel: 'model_inferred',
      });
    for (const [key, oldChild] of oldNode.properties) {
      const newChild = newNode.properties.get(key);
      if (!newChild || oldChild.kind !== newChild.kind) continue;
      compareNodes(oldChild, newChild, [...path, key]);
    }
  }
  function compareNodes(oldNode: Node, newNode: Node, path: readonly string[]): void {
    if (oldNode.kind === 'array' && newNode.kind === 'array') {
      if (oldNode.items.kind === 'object' && newNode.items.kind === 'object')
        compareObjects(oldNode.items, newNode.items, path);
      else compareNodes(oldNode.items, newNode.items, path);
    } else if (oldNode.kind === 'object' && newNode.kind === 'object') {
      for (const [key, oldChild] of oldNode.properties) {
        const newChild = newNode.properties.get(key);
        if (newChild && oldChild.kind === newChild.kind)
          compareNodes(oldChild, newChild, [...path, key]);
      }
    }
  }
  for (const [key, oldChild] of oldRoot.properties) {
    const newChild = newRoot.properties.get(key);
    if (oldChild.kind === 'array' && newChild?.kind === 'array')
      compareNodes(oldChild, newChild, [key]);
  }
  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    const pathOrder = comparePath(a.path, b.path);
    if (pathOrder !== 0) return pathOrder;
    return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
  });
  return {
    validatorVersion: MODEL_ARRAY_OBJECT_CLOSURE_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
