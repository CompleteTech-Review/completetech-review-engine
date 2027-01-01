/** Bounded offline comparison for newly impossible required string enums in decoded ModelGuard output schemas. */
export const MODEL_OUTPUT_ENUM_LENGTH_FIT_VERSION = '1.0.0';

const OTHER_PRIMITIVE_TYPES = ['number', 'integer', 'boolean', 'null'] as const;

export type ModelOutputEnumLengthFitDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'newly-impossible-required-string-enum';
      readonly path: readonly string[];
      readonly excludedCount: number;
      readonly belowMinLengthCount: number;
      readonly aboveMaxLengthCount: number;
      readonly minLength?: number;
      readonly maxLength?: number;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelOutputEnumLengthFitResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_ENUM_LENGTH_FIT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputEnumLengthFitDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, SchemaNode>;
  readonly required: ReadonlySet<string>;
}

interface StringNode {
  readonly kind: 'string';
  readonly enumValues?: readonly string[];
  readonly minLength?: number;
  readonly maxLength?: number;
}

interface OtherPrimitiveNode {
  readonly kind: 'other-primitive';
}

type SchemaNode = ObjectNode | StringNode | OtherPrimitiveNode;

interface LengthEvaluation {
  readonly excludedCount: number;
  readonly belowMinLengthCount: number;
  readonly aboveMaxLengthCount: number;
  readonly impossible: boolean;
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const OBJECT_KEYS = ['type', 'properties', 'required'] as const;
const STRING_KEYS = ['type', 'enum', 'minLength', 'maxLength'] as const;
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

function readNonNegativeSafeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function isOtherPrimitiveType(value: unknown): boolean {
  return typeof value === 'string' && (OTHER_PRIMITIVE_TYPES as readonly string[]).includes(value);
}

function countCodePoints(value: string): number {
  let count = 0;
  for (const _ of value) {
    count++;
  }
  return count;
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

function extractString(value: Record<string, unknown>): StringNode | null {
  if (!hasOnlyKeys(value, STRING_KEYS)) return null;
  let minLength: number | undefined;
  if (value.minLength !== undefined) {
    const parsed = readNonNegativeSafeInteger(value.minLength);
    if (parsed === null) return null;
    minLength = parsed;
  }
  let maxLength: number | undefined;
  if (value.maxLength !== undefined) {
    const parsed = readNonNegativeSafeInteger(value.maxLength);
    if (parsed === null) return null;
    maxLength = parsed;
  }
  let enumValues: readonly string[] | undefined;
  if (value.enum !== undefined) {
    if (
      !Array.isArray(value.enum) ||
      value.enum.length === 0 ||
      !value.enum.every((entry): entry is string => typeof entry === 'string')
    )
      return null;
    enumValues = value.enum;
  }
  return {
    kind: 'string',
    ...(enumValues === undefined ? {} : { enumValues }),
    ...(minLength === undefined ? {} : { minLength }),
    ...(maxLength === undefined ? {} : { maxLength }),
  };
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
  if (value.type === 'string') {
    return extractString(value);
  }
  if (hasOnlyKeys(value, OTHER_PRIMITIVE_KEYS) && isOtherPrimitiveType(value.type)) {
    return { kind: 'other-primitive' };
  }
  return null;
}

function evaluateStringNode(node: StringNode): LengthEvaluation {
  const hasContradictoryBounds =
    node.minLength !== undefined && node.maxLength !== undefined && node.minLength > node.maxLength;
  if (node.enumValues === undefined) {
    return {
      excludedCount: 0,
      belowMinLengthCount: 0,
      aboveMaxLengthCount: 0,
      impossible: hasContradictoryBounds,
    };
  }
  let excludedCount = 0;
  let belowMinLengthCount = 0;
  let aboveMaxLengthCount = 0;
  for (const member of node.enumValues) {
    const length = countCodePoints(member);
    const belowMin = node.minLength !== undefined && length < node.minLength;
    const aboveMax = node.maxLength !== undefined && length > node.maxLength;
    if (belowMin) belowMinLengthCount++;
    if (aboveMax) aboveMaxLengthCount++;
    if (belowMin || aboveMax) excludedCount++;
  }
  return {
    excludedCount,
    belowMinLengthCount,
    aboveMaxLengthCount,
    impossible: hasContradictoryBounds || excludedCount === node.enumValues.length,
  };
}

function inconclusive(): ModelOutputEnumLengthFitResult {
  return {
    validatorVersion: MODEL_OUTPUT_ENUM_LENGTH_FIT_VERSION,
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

/** Reports retained required string enum properties where every declared member violates minLength or maxLength. */
export function compareModelOutputEnumLengthFit(
  before: unknown,
  after: unknown,
): ModelOutputEnumLengthFitResult {
  if (!isBounded(before) || !isBounded(after)) return inconclusive();
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object') {
    return inconclusive();
  }

  const diagnostics: ModelOutputEnumLengthFitDiagnostic[] = [];

  function compare(oldObject: ObjectNode, newObject: ObjectNode, parent: readonly string[]): void {
    for (const [name, oldField] of oldObject.properties) {
      const newField = newObject.properties.get(name);
      if (!newField) continue;
      const path = [...parent, name];
      if (oldField.kind === 'object' && newField.kind === 'object') {
        compare(oldField, newField, path);
        continue;
      }
      if (
        newField.kind !== 'string' ||
        newField.enumValues === undefined ||
        !newObject.required.has(name)
      ) {
        continue;
      }
      const afterEval = evaluateStringNode(newField);
      if (afterEval.excludedCount !== newField.enumValues.length) continue;

      const wasImpossibleRequired =
        oldObject.required.has(name) &&
        oldField.kind === 'string' &&
        evaluateStringNode(oldField).impossible;
      if (wasImpossibleRequired) continue;

      diagnostics.push({
        code: 'newly-impossible-required-string-enum',
        path,
        excludedCount: afterEval.excludedCount,
        belowMinLengthCount: afterEval.belowMinLengthCount,
        aboveMaxLengthCount: afterEval.aboveMaxLengthCount,
        ...(newField.minLength === undefined ? {} : { minLength: newField.minLength }),
        ...(newField.maxLength === undefined ? {} : { maxLength: newField.maxLength }),
        evidenceLevel: 'model_inferred',
      });
    }
  }

  compare(oldRoot, newRoot, []);
  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    return comparePath(a.path, b.path);
  });

  return {
    validatorVersion: MODEL_OUTPUT_ENUM_LENGTH_FIT_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
