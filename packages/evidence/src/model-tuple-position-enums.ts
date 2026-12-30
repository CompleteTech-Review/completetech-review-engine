/** Bounded offline comparison of enum restrictions at retained ModelGuard tuple positions. */
export const MODEL_TUPLE_POSITION_ENUMS_VERSION = '1.0.0';
export const MODEL_TUPLE_POSITION_ENUMS_SCHEMA_DIALECT =
  'https://json-schema.org/draft/2020-12/schema';

const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
export type ModelTuplePositionEnumPrimitiveType = (typeof PRIMITIVE_TYPES)[number];

export type ModelTuplePositionEnumPathSegment =
  | { readonly kind: 'property'; readonly name: string }
  | { readonly kind: 'tuple'; readonly index: number };

export type ModelTuplePositionEnumDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'enum-widened';
      readonly path: readonly ModelTuplePositionEnumPathSegment[];
      readonly primitiveType: ModelTuplePositionEnumPrimitiveType;
      readonly newlyAdmittedValuesCount: number | null;
      readonly removedValuesCount: number;
      readonly beforeConstraint: 'enum';
      readonly afterConstraint: 'enum' | 'absent';
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelTuplePositionEnumsResult {
  readonly validatorVersion: typeof MODEL_TUPLE_POSITION_ENUMS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelTuplePositionEnumDiagnostic[];
}

interface PrimitiveNode {
  readonly kind: 'primitive';
  readonly type: ModelTuplePositionEnumPrimitiveType;
  readonly values?: ReadonlySet<string>;
}
interface TupleNode {
  readonly kind: 'tuple';
  readonly prefixItems: readonly SchemaNode[];
  readonly allowTrailingItems: boolean;
}
interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
}
type SchemaNode = PrimitiveNode | TupleNode | ObjectNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const MAX_DIAGNOSTICS = 1_000;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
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

function isPrimitiveType(value: unknown): value is ModelTuplePositionEnumPrimitiveType {
  return typeof value === 'string' && (PRIMITIVE_TYPES as readonly string[]).includes(value);
}

function enumKey(value: unknown, type: ModelTuplePositionEnumPrimitiveType): string | null {
  if (type === 'string') return typeof value === 'string' ? `s:${value}` : null;
  if (type === 'boolean') return typeof value === 'boolean' ? `b:${value}` : null;
  if (type === 'null') return value === null ? 'n:' : null;
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (type === 'integer' && !Number.isInteger(value)) return null;
  return `d:${Object.is(value, -0) ? '0' : String(value)}`;
}

function extractNode(value: unknown, depth: number, root = false): SchemaNode | null {
  if (depth > MAX_DEPTH || !isPlainRecord(value)) return null;
  if (root && value.$schema !== MODEL_TUPLE_POSITION_ENUMS_SCHEMA_DIALECT) return null;
  if (value.type === 'array') {
    const allowed = root
      ? ['$schema', 'type', 'prefixItems', 'items']
      : ['type', 'prefixItems', 'items'];
    if (Object.keys(value).some((key) => !allowed.includes(key))) return null;
    if (
      !Array.isArray(value.prefixItems) ||
      value.prefixItems.length === 0 ||
      typeof value.items !== 'boolean'
    )
      return null;
    const prefixItems: SchemaNode[] = [];
    for (const item of value.prefixItems) {
      const node = extractNode(item, depth + 1);
      if (!node) return null;
      prefixItems.push(node);
    }
    return { kind: 'tuple', prefixItems, allowTrailingItems: value.items };
  }
  if (value.type === 'object') {
    const allowed = root
      ? ['$schema', 'type', 'properties', 'required']
      : ['type', 'properties', 'required'];
    if (
      Object.keys(value).some((key) => !allowed.includes(key)) ||
      !isPlainRecord(value.properties)
    )
      return null;
    const properties = new Map<string, SchemaNode>();
    for (const name of Object.keys(value.properties).sort(compareStrings)) {
      if (!PROPERTY_NAME_PATTERN.test(name)) return null;
      const node = extractNode(value.properties[name], depth + 1);
      if (!node) return null;
      properties.set(name, node);
    }
    if (value.required !== undefined) {
      if (!Array.isArray(value.required)) return null;
      const required = new Set<string>();
      for (const name of value.required) {
        if (typeof name !== 'string' || !properties.has(name) || required.has(name)) return null;
        required.add(name);
      }
    }
    return { kind: 'object', properties };
  }
  if (root || !isPrimitiveType(value.type)) return null;
  if (Object.keys(value).some((key) => key !== 'type' && key !== 'enum')) return null;
  if (value.enum === undefined) return { kind: 'primitive', type: value.type };
  if (!Array.isArray(value.enum) || value.enum.length === 0) return null;
  const values = new Set<string>();
  for (const item of value.enum) {
    const key = enumKey(item, value.type);
    if (key === null || values.has(key)) return null;
    values.add(key);
  }
  return { kind: 'primitive', type: value.type, values };
}

function inconclusive(): ModelTuplePositionEnumsResult {
  return {
    validatorVersion: MODEL_TUPLE_POSITION_ENUMS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

function compareSegment(
  a: ModelTuplePositionEnumPathSegment,
  b: ModelTuplePositionEnumPathSegment,
): number {
  if (a.kind !== b.kind) return a.kind === 'property' ? -1 : 1;
  if (a.kind === 'property' && b.kind === 'property') return compareStrings(a.name, b.name);
  if (a.kind === 'tuple' && b.kind === 'tuple') return a.index - b.index;
  return 0;
}

function comparePath(
  a: readonly ModelTuplePositionEnumPathSegment[],
  b: readonly ModelTuplePositionEnumPathSegment[],
): number {
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const difference = compareSegment(a[index]!, b[index]!);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

/** Reports newly admitted enum values at common primitive nodes, without returning enum members. */
export function compareModelTuplePositionEnums(
  before: unknown,
  after: unknown,
): ModelTuplePositionEnumsResult {
  if (!withinLimits(before) || !withinLimits(after)) return inconclusive();
  const oldRoot = extractNode(before, 0, true);
  const newRoot = extractNode(after, 0, true);
  if (!oldRoot || !newRoot) return inconclusive();

  const diagnostics: ModelTuplePositionEnumDiagnostic[] = [];
  let incompatibleShape = false;
  function compare(
    oldNode: SchemaNode,
    newNode: SchemaNode,
    path: readonly ModelTuplePositionEnumPathSegment[],
  ): void {
    if (oldNode.kind === 'primitive' && newNode.kind === 'primitive') {
      if (oldNode.type !== newNode.type || !oldNode.values) return;
      let removedValuesCount = 0;
      let newlyAdmittedValuesCount: number | null = 0;
      if (newNode.values) {
        for (const value of oldNode.values) if (!newNode.values.has(value)) removedValuesCount++;
        for (const value of newNode.values)
          if (!oldNode.values.has(value)) newlyAdmittedValuesCount++;
      } else {
        newlyAdmittedValuesCount = null;
      }
      if (newlyAdmittedValuesCount === 0) return;
      diagnostics.push({
        code: 'enum-widened',
        path,
        primitiveType: oldNode.type,
        newlyAdmittedValuesCount,
        removedValuesCount,
        beforeConstraint: 'enum',
        afterConstraint: newNode.values ? 'enum' : 'absent',
        evidenceLevel: 'model_inferred',
      });
      return;
    }
    if (oldNode.kind === 'tuple' && newNode.kind === 'tuple') {
      const commonLength = Math.min(oldNode.prefixItems.length, newNode.prefixItems.length);
      for (let index = 0; index < commonLength; index++)
        compare(oldNode.prefixItems[index]!, newNode.prefixItems[index]!, [
          ...path,
          { kind: 'tuple', index },
        ]);
      return;
    }
    if (oldNode.kind === 'object' && newNode.kind === 'object') {
      for (const [name, oldField] of oldNode.properties) {
        const next = newNode.properties.get(name);
        if (next) compare(oldField, next, [...path, { kind: 'property', name }]);
      }
      return;
    }
    incompatibleShape = true;
  }
  compare(oldRoot, newRoot, []);
  if (incompatibleShape || diagnostics.length > MAX_DIAGNOSTICS) return inconclusive();
  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    return comparePath(a.path, b.path) || compareStrings(a.code, b.code);
  });
  return {
    validatorVersion: MODEL_TUPLE_POSITION_ENUMS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
