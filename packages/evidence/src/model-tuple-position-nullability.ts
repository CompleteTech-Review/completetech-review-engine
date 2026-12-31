/** Bounded offline comparison of null acceptance at retained tuple positions in decoded output schemas. */
export const MODEL_TUPLE_POSITION_NULLABILITY_VERSION = '1.0.0';
const DIALECT = 'https://json-schema.org/draft/2020-12/schema';
const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
type PrimitiveType = (typeof PRIMITIVE_TYPES)[number];
export type ModelTuplePositionPathSegment =
  | { readonly kind: 'property'; readonly name: string }
  | { readonly kind: 'tuple'; readonly index: number };
export type ModelTuplePositionNullabilityDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'removed-null-alternative';
      readonly path: readonly ModelTuplePositionPathSegment[];
      readonly evidenceLevel: 'model_inferred';
    };
export interface ModelTuplePositionNullabilityResult {
  readonly validatorVersion: typeof MODEL_TUPLE_POSITION_NULLABILITY_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelTuplePositionNullabilityDiagnostic[];
}
interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
}
interface TupleNode {
  readonly kind: 'tuple';
  readonly positions: readonly SchemaNode[];
}
interface PrimitiveNode {
  readonly kind: 'primitive';
  readonly type: Exclude<PrimitiveType, 'null'>;
  readonly nullable: boolean;
}
type SchemaNode = ObjectNode | TupleNode | PrimitiveNode;
const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isRecord(value: unknown): value is Record<string, unknown> {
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
    if ((!isRecord(node) && !Array.isArray(node)) || active.has(node)) return false;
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
function isPrimitiveType(value: unknown): value is PrimitiveType {
  return typeof value === 'string' && (PRIMITIVE_TYPES as readonly string[]).includes(value);
}
function extractType(value: unknown): PrimitiveNode | null {
  if (isPrimitiveType(value))
    return value === 'null' ? null : { kind: 'primitive', type: value, nullable: false };
  if (
    !Array.isArray(value) ||
    (value.length !== 1 && value.length !== 2) ||
    !value.every(isPrimitiveType)
  )
    return null;
  if (value.length === 1) {
    const [only] = value;
    return only === undefined || only === 'null'
      ? null
      : { kind: 'primitive', type: only, nullable: false };
  }
  if (value[0] === value[1] || (value[0] !== 'null' && value[1] !== 'null')) return null;
  const type = (value[0] === 'null' ? value[1] : value[0]) as Exclude<PrimitiveType, 'null'>;
  return { kind: 'primitive', type, nullable: true };
}
function extract(value: unknown, depth: number, root: boolean): SchemaNode | null {
  if (depth > MAX_DEPTH || !isRecord(value)) return null;
  if (root && value.$schema !== DIALECT) return null;
  if (value.type === 'array') {
    if (
      !hasOnlyKeys(
        value,
        root ? ['$schema', 'type', 'prefixItems', 'items'] : ['type', 'prefixItems', 'items'],
      ) ||
      !Array.isArray(value.prefixItems) ||
      value.prefixItems.length === 0 ||
      typeof value.items !== 'boolean'
    )
      return null;
    const positions: SchemaNode[] = [];
    for (const item of value.prefixItems) {
      const node = extract(item, depth + 1, false);
      if (!node) return null;
      positions.push(node);
    }
    return { kind: 'tuple', positions };
  }
  if (value.type === 'object') {
    if (
      !hasOnlyKeys(
        value,
        root ? ['$schema', 'type', 'properties', 'required'] : ['type', 'properties', 'required'],
      ) ||
      !isRecord(value.properties)
    )
      return null;
    const properties = new Map<string, SchemaNode>();
    for (const name of Object.keys(value.properties).sort(compareStrings)) {
      if (!PROPERTY_NAME_PATTERN.test(name)) return null;
      const node = extract(value.properties[name], depth + 1, false);
      if (!node) return null;
      properties.set(name, node);
    }
    if (value.required !== undefined) {
      if (!Array.isArray(value.required)) return null;
      const seen = new Set<string>();
      for (const name of value.required) {
        if (
          typeof name !== 'string' ||
          !PROPERTY_NAME_PATTERN.test(name) ||
          !properties.has(name) ||
          seen.has(name)
        )
          return null;
        seen.add(name);
      }
    }
    return { kind: 'object', properties };
  }
  if (!hasOnlyKeys(value, ['type'])) return null;
  return extractType(value.type);
}
function inconclusive(): ModelTuplePositionNullabilityResult {
  return {
    validatorVersion: MODEL_TUPLE_POSITION_NULLABILITY_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}
function comparePath(
  a: readonly ModelTuplePositionPathSegment[],
  b: readonly ModelTuplePositionPathSegment[],
): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const left = a[i]!;
    const right = b[i]!;
    if (left.kind !== right.kind) return left.kind === 'property' ? -1 : 1;
    const diff =
      left.kind === 'property' && right.kind === 'property'
        ? compareStrings(left.name, right.name)
        : left.kind === 'tuple' && right.kind === 'tuple'
          ? left.index - right.index
          : 0;
    if (diff) return diff;
  }
  return a.length - b.length;
}
/** Reports removed null alternatives only where a tuple position and its primitive type are retained. */
export function compareModelTuplePositionNullability(
  before: unknown,
  after: unknown,
): ModelTuplePositionNullabilityResult {
  if (!withinLimits(before) || !withinLimits(after)) return inconclusive();
  const oldRoot = extract(before, 0, true);
  const newRoot = extract(after, 0, true);
  if (!oldRoot || !newRoot) return inconclusive();
  const diagnostics: ModelTuplePositionNullabilityDiagnostic[] = [];
  let incompatible = false;
  function compare(
    oldNode: SchemaNode,
    newNode: SchemaNode,
    path: readonly ModelTuplePositionPathSegment[],
  ): void {
    if (oldNode.kind === 'primitive' && newNode.kind === 'primitive') {
      if (
        path.at(-1)?.kind === 'tuple' &&
        oldNode.type === newNode.type &&
        oldNode.nullable &&
        !newNode.nullable
      ) {
        diagnostics.push({
          code: 'removed-null-alternative',
          path,
          evidenceLevel: 'model_inferred',
        });
      }
    } else if (oldNode.kind === 'object' && newNode.kind === 'object') {
      for (const [name, oldField] of oldNode.properties) {
        const newField = newNode.properties.get(name);
        if (newField) compare(oldField, newField, [...path, { kind: 'property', name }]);
      }
    } else if (oldNode.kind === 'tuple' && newNode.kind === 'tuple') {
      for (
        let index = 0;
        index < Math.min(oldNode.positions.length, newNode.positions.length);
        index++
      ) {
        compare(oldNode.positions[index]!, newNode.positions[index]!, [
          ...path,
          { kind: 'tuple', index },
        ]);
      }
    } else incompatible = true;
  }
  compare(oldRoot, newRoot, []);
  if (incompatible) return inconclusive();
  diagnostics.sort((a, b) =>
    !('path' in a) ? -1 : !('path' in b) ? 1 : comparePath(a.path, b.path),
  );
  return {
    validatorVersion: MODEL_TUPLE_POSITION_NULLABILITY_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
