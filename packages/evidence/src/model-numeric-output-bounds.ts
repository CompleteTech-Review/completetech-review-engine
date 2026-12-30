/** Bounded offline comparison of explicit numeric constraints on decoded ModelGuard output schemas. */
export const MODEL_NUMERIC_OUTPUT_BOUNDS_VERSION = '1.0.0';

const NON_NUMERIC_PRIMITIVE_TYPES = ['string', 'boolean', 'null'] as const;
const NUMERIC_TYPES = ['number', 'integer'] as const;
export type ModelNumericOutputType = (typeof NUMERIC_TYPES)[number];

export interface ModelNumericBound {
  readonly value: number;
  readonly exclusive: boolean;
}

export type ModelNumericOutputBoundsDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'tightened-minimum' | 'tightened-maximum';
      readonly path: readonly string[];
      readonly beforeBound?: ModelNumericBound;
      readonly afterBound: ModelNumericBound;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelNumericOutputBoundsResult {
  readonly validatorVersion: typeof MODEL_NUMERIC_OUTPUT_BOUNDS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelNumericOutputBoundsDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
}

interface NumericNode {
  readonly kind: 'numeric';
  readonly type: ModelNumericOutputType;
  readonly minimum?: ModelNumericBound;
  readonly maximum?: ModelNumericBound;
}

interface OtherPrimitiveNode {
  readonly kind: 'other-primitive';
}

type SchemaNode = ObjectNode | NumericNode | OtherPrimitiveNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const OBJECT_KEYS = ['type', 'properties', 'required'] as const;
const NUMERIC_KEYS = [
  'type',
  'minimum',
  'exclusiveMinimum',
  'maximum',
  'exclusiveMaximum',
] as const;
const NON_NUMERIC_PRIMITIVE_KEYS = ['type'] as const;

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

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function readFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? normalizeZero(value) : null;
}

function isNumericType(value: unknown): value is ModelNumericOutputType {
  return typeof value === 'string' && (NUMERIC_TYPES as readonly string[]).includes(value);
}

function isNonNumericPrimitiveType(value: unknown): boolean {
  return (
    typeof value === 'string' && (NON_NUMERIC_PRIMITIVE_TYPES as readonly string[]).includes(value)
  );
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

function resolveMinimum(
  inclusive: number | undefined,
  exclusive: number | undefined,
): ModelNumericBound | undefined {
  if (inclusive === undefined && exclusive === undefined) return undefined;
  if (inclusive === undefined) return { value: exclusive!, exclusive: true };
  if (exclusive === undefined) return { value: inclusive, exclusive: false };
  if (exclusive >= inclusive) return { value: exclusive, exclusive: true };
  return { value: inclusive, exclusive: false };
}

function resolveMaximum(
  inclusive: number | undefined,
  exclusive: number | undefined,
): ModelNumericBound | undefined {
  if (inclusive === undefined && exclusive === undefined) return undefined;
  if (inclusive === undefined) return { value: exclusive!, exclusive: true };
  if (exclusive === undefined) return { value: inclusive, exclusive: false };
  if (exclusive <= inclusive) return { value: exclusive, exclusive: true };
  return { value: inclusive, exclusive: false };
}

function extractNumeric(
  value: Record<string, unknown>,
  type: ModelNumericOutputType,
): NumericNode | null {
  if (!hasOnlyKeys(value, NUMERIC_KEYS)) return null;

  const min = value.minimum === undefined ? undefined : readFiniteNumber(value.minimum);
  const exMin =
    value.exclusiveMinimum === undefined ? undefined : readFiniteNumber(value.exclusiveMinimum);
  const max = value.maximum === undefined ? undefined : readFiniteNumber(value.maximum);
  const exMax =
    value.exclusiveMaximum === undefined ? undefined : readFiniteNumber(value.exclusiveMaximum);

  if (min === null || exMin === null || max === null || exMax === null) return null;

  const minimum = resolveMinimum(min, exMin);
  const maximum = resolveMaximum(max, exMax);

  if (
    minimum !== undefined &&
    maximum !== undefined &&
    (minimum.value > maximum.value ||
      (minimum.value === maximum.value && (minimum.exclusive || maximum.exclusive)))
  ) {
    return null;
  }

  return {
    kind: 'numeric',
    type,
    ...(minimum === undefined ? {} : { minimum }),
    ...(maximum === undefined ? {} : { maximum }),
  };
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
  if (isNumericType(value.type)) {
    return extractNumeric(value, value.type);
  }
  if (hasOnlyKeys(value, NON_NUMERIC_PRIMITIVE_KEYS) && isNonNumericPrimitiveType(value.type)) {
    return { kind: 'other-primitive' };
  }
  return null;
}

function isTighterMinimum(
  before: ModelNumericBound | undefined,
  after: ModelNumericBound | undefined,
): after is ModelNumericBound {
  if (!after) return false;
  if (!before) return true;
  return (
    after.value > before.value ||
    (after.value === before.value && after.exclusive && !before.exclusive)
  );
}

function isTighterMaximum(
  before: ModelNumericBound | undefined,
  after: ModelNumericBound | undefined,
): after is ModelNumericBound {
  if (!after) return false;
  if (!before) return true;
  return (
    after.value < before.value ||
    (after.value === before.value && after.exclusive && !before.exclusive)
  );
}

function inconclusive(): ModelNumericOutputBoundsResult {
  return {
    validatorVersion: MODEL_NUMERIC_OUTPUT_BOUNDS_VERSION,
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

/** Compares explicit numeric constraints on retained integer and number output properties. */
export function compareModelNumericOutputBounds(
  before: unknown,
  after: unknown,
): ModelNumericOutputBoundsResult {
  if (!bound(before) || !bound(after)) return inconclusive();
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object') {
    return inconclusive();
  }

  const diagnostics: ModelNumericOutputBoundsDiagnostic[] = [];
  let incompatibleShape = false;

  function compare(oldObject: ObjectNode, newObject: ObjectNode, parent: readonly string[]): void {
    for (const [name, oldField] of oldObject.properties) {
      const newField = newObject.properties.get(name);
      if (!newField) continue;
      const path = [...parent, name];
      if (oldField.kind === 'object' && newField.kind === 'object') {
        compare(oldField, newField, path);
      } else if (oldField.kind === 'numeric' && newField.kind === 'numeric') {
        if (isTighterMinimum(oldField.minimum, newField.minimum)) {
          diagnostics.push({
            code: 'tightened-minimum',
            path,
            ...(oldField.minimum === undefined ? {} : { beforeBound: oldField.minimum }),
            afterBound: newField.minimum,
            evidenceLevel: 'model_inferred',
          });
        }
        if (isTighterMaximum(oldField.maximum, newField.maximum)) {
          diagnostics.push({
            code: 'tightened-maximum',
            path,
            ...(oldField.maximum === undefined ? {} : { beforeBound: oldField.maximum }),
            afterBound: newField.maximum,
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
    validatorVersion: MODEL_NUMERIC_OUTPUT_BOUNDS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
