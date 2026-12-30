/** Bounded offline comparison of effective null membership in decoded ModelGuard output schemas. */
export const MODEL_OUTPUT_ENUM_NULL_MEMBERSHIP_VERSION = '1.0.0';

const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
type PrimitiveType = (typeof PRIMITIVE_TYPES)[number];

export type ModelOutputEnumNullMembershipDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'newly-admitted-null';
      readonly path: readonly string[];
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputEnumNullMembershipResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_ENUM_NULL_MEMBERSHIP_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputEnumNullMembershipDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
}

interface PrimitiveNode {
  readonly kind: 'primitive';
  readonly admitsNull: boolean;
}

type SchemaNode = ObjectNode | PrimitiveNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const OBJECT_KEYS = ['type', 'properties', 'required'] as const;
const PRIMITIVE_KEYS = ['type', 'enum'] as const;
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

function isPrimitiveType(value: unknown): value is PrimitiveType {
  return typeof value === 'string' && (PRIMITIVE_TYPES as readonly string[]).includes(value);
}

function isPrimitiveEnumValue(value: unknown): boolean {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function isBounded(value: unknown): boolean {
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

function readTypes(value: unknown): readonly PrimitiveType[] | null {
  if (isPrimitiveType(value)) return [value];
  if (!Array.isArray(value) || value.length === 0) return null;
  const types: PrimitiveType[] = [];
  for (const item of value) {
    if (!isPrimitiveType(item) || types.includes(item)) return null;
    types.push(item);
  }
  return types;
}

function extract(value: unknown, depth = 0): SchemaNode | null {
  if (depth > MAX_DEPTH || !isPlainRecord(value)) return null;
  if (value.type === 'object') {
    if (!hasOnlyKeys(value, OBJECT_KEYS) || !isPlainRecord(value.properties)) return null;
    const properties = new Map<string, SchemaNode>();
    for (const name of Object.keys(value.properties).sort(compareStrings)) {
      if (!PROPERTY_NAME_PATTERN.test(name)) return null;
      const child = extract(value.properties[name], depth + 1);
      if (!child) return null;
      properties.set(name, child);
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
  if (!hasOnlyKeys(value, PRIMITIVE_KEYS)) return null;
  const types = readTypes(value.type);
  if (!types) return null;
  let enumAdmitsNull = true;
  if (value.enum !== undefined) {
    if (
      !Array.isArray(value.enum) ||
      value.enum.length === 0 ||
      !value.enum.every(isPrimitiveEnumValue)
    )
      return null;
    enumAdmitsNull = value.enum.some((item) => item === null);
  }
  return { kind: 'primitive', admitsNull: types.includes('null') && enumAdmitsNull };
}

function inconclusive(): ModelOutputEnumNullMembershipResult {
  return {
    validatorVersion: MODEL_OUTPUT_ENUM_NULL_MEMBERSHIP_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    if (a[index] !== b[index]) return compareStrings(a[index]!, b[index]!);
  }
  return a.length - b.length;
}

/** Reports retained properties whose effective type-and-enum constraints newly admit null. */
export function compareModelOutputEnumNullMembership(
  before: unknown,
  after: unknown,
): ModelOutputEnumNullMembershipResult {
  if (!isBounded(before) || !isBounded(after)) return inconclusive();
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object') {
    return inconclusive();
  }

  const diagnostics: ModelOutputEnumNullMembershipDiagnostic[] = [];
  function compare(oldObject: ObjectNode, newObject: ObjectNode, parent: readonly string[]): void {
    for (const [name, oldField] of oldObject.properties) {
      const newField = newObject.properties.get(name);
      if (!newField) continue;
      const path = [...parent, name];
      if (oldField.kind === 'object' && newField.kind === 'object') {
        compare(oldField, newField, path);
      } else if (
        oldField.kind === 'primitive' &&
        newField.kind === 'primitive' &&
        !oldField.admitsNull &&
        newField.admitsNull
      ) {
        diagnostics.push({ code: 'newly-admitted-null', path, evidenceLevel: 'model_inferred' });
      }
    }
  }
  compare(oldRoot, newRoot, []);
  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    return comparePath(a.path, b.path);
  });
  return {
    validatorVersion: MODEL_OUTPUT_ENUM_NULL_MEMBERSHIP_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
