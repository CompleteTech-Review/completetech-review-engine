/** Bounded offline check for integer output fields whose explicit range admits no multipleOf value. */
export const MODEL_INTEGER_MULTIPLE_RANGE_FIT_VERSION = '1.0.0';

const OTHER_PRIMITIVE_TYPES = ['number', 'string', 'boolean', 'null'] as const;

export interface ModelIntegerBound {
  readonly value: number;
  readonly exclusive: boolean;
}

export type ModelIntegerMultipleRangeFitDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'empty-integer-range';
      readonly path: readonly string[];
      readonly minimum: ModelIntegerBound;
      readonly maximum: ModelIntegerBound;
      readonly multipleOf?: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'no-multiple-in-range';
      readonly path: readonly string[];
      readonly minimum: ModelIntegerBound;
      readonly maximum: ModelIntegerBound;
      readonly multipleOf: number;
      readonly firstAllowedMultiple: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelIntegerMultipleRangeFitResult {
  readonly validatorVersion: typeof MODEL_INTEGER_MULTIPLE_RANGE_FIT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelIntegerMultipleRangeFitDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
}

interface IntegerNode {
  readonly kind: 'integer';
  readonly multipleOf?: number;
  readonly minimum?: ModelIntegerBound;
  readonly maximum?: ModelIntegerBound;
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
const INTEGER_KEYS = [
  'type',
  'multipleOf',
  'minimum',
  'exclusiveMinimum',
  'maximum',
  'exclusiveMaximum',
] as const;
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

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function readSafeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? normalizeZero(value) : null;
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

function resolveMinimum(
  inclusive: number | undefined,
  exclusive: number | undefined,
): ModelIntegerBound | undefined {
  if (inclusive === undefined && exclusive === undefined) return undefined;
  if (inclusive === undefined) return { value: exclusive!, exclusive: true };
  if (exclusive === undefined) return { value: inclusive, exclusive: false };
  if (exclusive >= inclusive) return { value: exclusive, exclusive: true };
  return { value: inclusive, exclusive: false };
}

function resolveMaximum(
  inclusive: number | undefined,
  exclusive: number | undefined,
): ModelIntegerBound | undefined {
  if (inclusive === undefined && exclusive === undefined) return undefined;
  if (inclusive === undefined) return { value: exclusive!, exclusive: true };
  if (exclusive === undefined) return { value: inclusive, exclusive: false };
  if (exclusive <= inclusive) return { value: exclusive, exclusive: true };
  return { value: inclusive, exclusive: false };
}

function extractInteger(value: Record<string, unknown>): IntegerNode | null {
  if (!hasOnlyKeys(value, INTEGER_KEYS)) return null;

  const multipleOf =
    value.multipleOf === undefined ? undefined : readPositiveSafeInteger(value.multipleOf);
  const min = value.minimum === undefined ? undefined : readSafeInteger(value.minimum);
  const exMin =
    value.exclusiveMinimum === undefined ? undefined : readSafeInteger(value.exclusiveMinimum);
  const max = value.maximum === undefined ? undefined : readSafeInteger(value.maximum);
  const exMax =
    value.exclusiveMaximum === undefined ? undefined : readSafeInteger(value.exclusiveMaximum);

  if (multipleOf === null || min === null || exMin === null || max === null || exMax === null) {
    return null;
  }

  const minimum = resolveMinimum(min, exMin);
  const maximum = resolveMaximum(max, exMax);

  return {
    kind: 'integer',
    ...(multipleOf === undefined ? {} : { multipleOf }),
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
  if (value.type === 'integer') {
    return extractInteger(value);
  }
  if (hasOnlyKeys(value, OTHER_PRIMITIVE_KEYS) && isOtherPrimitiveType(value.type)) {
    return { kind: 'other-primitive' };
  }
  return null;
}

/** Exact smallest multiple of positive `divisor` that is greater than or equal to `lower`. */
function firstMultipleAtOrAbove(lower: bigint, divisor: bigint): bigint {
  const remainder = lower % divisor;
  if (remainder === 0n) return lower;
  return remainder > 0n ? lower + (divisor - remainder) : lower - remainder;
}

function inconclusive(): ModelIntegerMultipleRangeFitResult {
  return {
    validatorVersion: MODEL_INTEGER_MULTIPLE_RANGE_FIT_VERSION,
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

/** Checks decoded object schemas for integer properties whose explicit range admits no multiple. */
export function checkModelIntegerMultipleRangeFit(
  schema: unknown,
): ModelIntegerMultipleRangeFitResult {
  if (!bound(schema)) return inconclusive();
  const root = extract(schema);
  if (!root || root.kind !== 'object') return inconclusive();

  const diagnostics: ModelIntegerMultipleRangeFitDiagnostic[] = [];

  function visitObject(node: ObjectNode, parent: readonly string[]): void {
    for (const [name, field] of node.properties) {
      const path = [...parent, name];
      if (field.kind === 'object') {
        visitObject(field, path);
        continue;
      }
      if (field.kind !== 'integer') continue;
      if (field.minimum === undefined || field.maximum === undefined) continue;

      const lower = field.minimum.exclusive
        ? BigInt(field.minimum.value) + 1n
        : BigInt(field.minimum.value);
      const upper = field.maximum.exclusive
        ? BigInt(field.maximum.value) - 1n
        : BigInt(field.maximum.value);

      if (lower > upper) {
        diagnostics.push({
          code: 'empty-integer-range',
          path,
          minimum: field.minimum,
          maximum: field.maximum,
          ...(field.multipleOf === undefined ? {} : { multipleOf: field.multipleOf }),
          evidenceLevel: 'model_inferred',
        });
        continue;
      }

      if (field.multipleOf === undefined || field.multipleOf === 1) continue;

      const firstAllowed = firstMultipleAtOrAbove(lower, BigInt(field.multipleOf));
      if (firstAllowed > upper) {
        diagnostics.push({
          code: 'no-multiple-in-range',
          path,
          minimum: field.minimum,
          maximum: field.maximum,
          multipleOf: field.multipleOf,
          firstAllowedMultiple: firstAllowed.toString(),
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  visitObject(root, []);

  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    const pathDelta = comparePath(a.path, b.path);
    if (pathDelta !== 0) return pathDelta;
    return compareStrings(a.code, b.code);
  });

  return {
    validatorVersion: MODEL_INTEGER_MULTIPLE_RANGE_FIT_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
