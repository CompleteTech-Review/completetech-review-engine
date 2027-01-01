/** Bounded offline comparison of retained ModelGuard tuple tail capacities. */
export const MODEL_OUTPUT_TUPLE_TAIL_VERSION = '1.0.0';

export type ModelOutputTupleTailDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'shortened-tuple-tail';
      readonly path: readonly string[];
      /** `null` means the tuple tail is unbounded. */
      readonly beforeCapacity: number | null;
      /** `null` means the tuple tail is unbounded. */
      readonly afterCapacity: number | null;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputTupleTailResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_TUPLE_TAIL_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputTupleTailDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
}
interface LeafNode {
  readonly kind: 'leaf';
}
interface TupleNode {
  readonly kind: 'tuple';
  readonly prefixLength: number;
  /** `null` means unbounded. */
  readonly tailCapacity: number | null;
}
type SchemaNode = ObjectNode | TupleNode | LeafNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const OBJECT_KEYS = ['type', 'properties', 'required'] as const;
const TUPLE_KEYS = ['type', 'prefixItems', 'items', 'maxItems'] as const;
const LEAF_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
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
  if (typeof value.type === 'string' && (LEAF_TYPES as readonly string[]).includes(value.type)) {
    return hasOnlyKeys(value, ['type']) ? { kind: 'leaf' } : null;
  }
  if (value.type === 'object') {
    if (!hasOnlyKeys(value, OBJECT_KEYS) || !isPlainRecord(value.properties)) return null;
    const properties = new Map<string, SchemaNode>();
    for (const name of Object.keys(value.properties).sort(compareStrings)) {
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
          required.has(name) ||
          !properties.has(name)
        )
          return null;
        required.add(name);
      }
    }
    return { kind: 'object', properties };
  }

  if (
    value.type !== 'array' ||
    !hasOnlyKeys(value, TUPLE_KEYS) ||
    !Array.isArray(value.prefixItems) ||
    (value.items !== undefined && typeof value.items !== 'boolean')
  )
    return null;
  const maximum = value.maxItems;
  if (maximum !== undefined && (!Number.isSafeInteger(maximum) || (maximum as number) < 0))
    return null;
  // Only the tail constraints are compared. Prefix schema values are bounded above but ignored.
  const prefixLength = value.prefixItems.length;
  const declaredTail = value.items === false ? 0 : null;
  const limitedTail =
    maximum === undefined ? null : Math.max(0, (maximum as number) - prefixLength);
  const tailCapacity = declaredTail === 0 ? 0 : limitedTail === null ? null : limitedTail;
  return { kind: 'tuple', prefixLength, tailCapacity };
}

function inconclusive(): ModelOutputTupleTailResult {
  return {
    validatorVersion: MODEL_OUTPUT_TUPLE_TAIL_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const comparison = compareStrings(a[index]!, b[index]!);
    if (comparison !== 0) return comparison;
  }
  return a.length - b.length;
}

/** Compares tail capacity on retained inline tuple paths in decoded object schemas. */
export function compareModelOutputTupleTails(
  before: unknown,
  after: unknown,
): ModelOutputTupleTailResult {
  if (!withinLimits(before) || !withinLimits(after)) return inconclusive();
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object')
    return inconclusive();

  const diagnostics: ModelOutputTupleTailDiagnostic[] = [];
  let incompatibleShape = false;
  function compare(oldObject: ObjectNode, newObject: ObjectNode, parent: readonly string[]) {
    for (const [name, oldField] of oldObject.properties) {
      const newField = newObject.properties.get(name);
      if (!newField) continue;
      const path = [...parent, name];
      if (oldField.kind === 'object' && newField.kind === 'object') {
        compare(oldField, newField, path);
      } else if (oldField.kind === 'tuple' && newField.kind === 'tuple') {
        if (
          oldField.tailCapacity === null
            ? newField.tailCapacity !== null
            : newField.tailCapacity !== null && newField.tailCapacity < oldField.tailCapacity
        ) {
          diagnostics.push({
            code: 'shortened-tuple-tail',
            path,
            beforeCapacity: oldField.tailCapacity,
            afterCapacity: newField.tailCapacity,
            evidenceLevel: 'model_inferred',
          });
        }
      } else if (oldField.kind !== 'leaf' || newField.kind !== 'leaf') {
        incompatibleShape = true;
      }
    }
  }
  compare(oldRoot, newRoot, []);
  if (incompatibleShape) return inconclusive();
  diagnostics.sort((a, b) =>
    a.code === 'inconclusive' ? -1 : b.code === 'inconclusive' ? 1 : comparePath(a.path, b.path),
  );
  return {
    validatorVersion: MODEL_OUTPUT_TUPLE_TAIL_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
