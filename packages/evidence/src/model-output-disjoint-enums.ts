/** Bounded offline comparison of disjoint finite domains on required ModelGuard output fields. */
export const MODEL_OUTPUT_DISJOINT_ENUMS_VERSION = '1.0.0';

const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
type PrimitiveType = (typeof PRIMITIVE_TYPES)[number];
type Primitive = string | number | boolean | null;

export type ModelOutputDisjointEnumsDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'disjoint-required-domain';
      readonly path: readonly string[];
      readonly beforeCount: number;
      readonly afterCount: number;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputDisjointEnumsResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_DISJOINT_ENUMS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputDisjointEnumsDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
  readonly required: ReadonlySet<string>;
}

interface LeafNode {
  readonly kind: 'leaf';
  readonly domain: ReadonlyMap<string, Primitive> | null;
}

type SchemaNode = ObjectNode | LeafNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const OBJECT_KEYS = ['type', 'properties', 'required'] as const;
const LEAF_KEYS = ['type', 'const', 'enum'] as const;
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

function primitive(value: unknown): value is Primitive {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function key(value: Primitive): string {
  if (value === null) return 'null:';
  if (typeof value === 'number') return `number:${Object.is(value, -0) ? '0' : String(value)}`;
  return `${typeof value}:${String(value)}`;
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
    for (const property of keys) {
      if (array && property === 'length') continue;
      if (typeof property !== 'string' || property.length > MAX_STRING_LENGTH) return false;
      const descriptor = Object.getOwnPropertyDescriptor(node, property);
      if (
        !descriptor ||
        !descriptor.enumerable ||
        !('value' in descriptor) ||
        (array && (!/^(0|[1-9]\d*)$/.test(property) || Number(property) >= node.length)) ||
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

function typeAllows(type: PrimitiveType | undefined, value: Primitive): boolean {
  if (type === undefined) return true;
  if (type === 'null') return value === null;
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (type === 'number') return typeof value === 'number';
  return typeof value === type;
}

function extractLeaf(value: Record<string, unknown>): LeafNode | null {
  if (!hasOnlyKeys(value, LEAF_KEYS)) return null;
  let type: PrimitiveType | undefined;
  if (value.type !== undefined) {
    if (
      typeof value.type !== 'string' ||
      !(PRIMITIVE_TYPES as readonly string[]).includes(value.type)
    )
      return null;
    type = value.type as PrimitiveType;
  }

  const hasConst = Object.hasOwn(value, 'const');
  const hasEnum = Object.hasOwn(value, 'enum');
  if (!hasConst && !hasEnum) return { kind: 'leaf', domain: null };

  let values: Map<string, Primitive> | null = null;
  if (hasEnum) {
    if (!Array.isArray(value.enum) || value.enum.length === 0) return null;
    values = new Map();
    for (const item of value.enum) {
      if (!primitive(item) || values.has(key(item))) return null;
      values.set(key(item), item);
    }
  }
  if (hasConst) {
    if (!primitive(value.const)) return null;
    const constKey = key(value.const);
    if (values && !values.has(constKey)) return null;
    values = new Map([[constKey, value.const]]);
  }

  const effective = new Map([...values!].filter(([, item]) => typeAllows(type, item)));
  if (effective.size === 0) return null;
  return { kind: 'leaf', domain: effective };
}

function extract(value: unknown, depth = 0): SchemaNode | null {
  if (depth > MAX_DEPTH || !isPlainRecord(value)) return null;
  if (value.type === 'object') {
    if (!hasOnlyKeys(value, OBJECT_KEYS) || !isPlainRecord(value.properties)) return null;
    const properties = new Map<string, SchemaNode>();
    for (const name of Object.keys(value.properties).sort(compareStrings)) {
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
  return extractLeaf(value);
}

function inconclusive(): ModelOutputDisjointEnumsResult {
  return {
    validatorVersion: MODEL_OUTPUT_DISJOINT_ENUMS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    const delta = compareStrings(a[index]!, b[index]!);
    if (delta !== 0) return delta;
  }
  return a.length - b.length;
}

/** Reports fully disjoint finite domains on retained required paths in decoded object schemas. */
export function compareModelOutputDisjointEnums(
  before: unknown,
  after: unknown,
): ModelOutputDisjointEnumsResult {
  if (!bound(before) || !bound(after)) return inconclusive();
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object')
    return inconclusive();

  const diagnostics: ModelOutputDisjointEnumsDiagnostic[] = [];
  let incompatibleShape = false;
  function compareObjects(oldObject: ObjectNode, newObject: ObjectNode, parent: readonly string[]) {
    for (const [name, oldField] of oldObject.properties) {
      if (!oldObject.required.has(name) || !newObject.required.has(name)) continue;
      const newField = newObject.properties.get(name);
      if (!newField) continue;
      const path = [...parent, name];
      if (oldField.kind === 'object' && newField.kind === 'object') {
        compareObjects(oldField, newField, path);
      } else if (oldField.kind === 'leaf' && newField.kind === 'leaf') {
        if (!oldField.domain || !newField.domain) continue;
        const overlaps = [...oldField.domain.keys()].some((literal) =>
          newField.domain!.has(literal),
        );
        if (!overlaps) {
          diagnostics.push({
            code: 'disjoint-required-domain',
            path,
            beforeCount: oldField.domain.size,
            afterCount: newField.domain.size,
            evidenceLevel: 'model_inferred',
          });
        }
      } else {
        incompatibleShape = true;
      }
    }
  }
  compareObjects(oldRoot, newRoot, []);
  if (incompatibleShape) return inconclusive();
  diagnostics.sort((a, b) => {
    if (a.code === 'inconclusive') return -1;
    if (b.code === 'inconclusive') return 1;
    return comparePath(a.path, b.path);
  });
  return {
    validatorVersion: MODEL_OUTPUT_DISJOINT_ENUMS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
