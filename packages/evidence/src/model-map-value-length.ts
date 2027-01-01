/** Bounded offline comparison of retained ModelGuard dictionary string values. */
export const MODEL_MAP_VALUE_LENGTH_VERSION = '1.0.0';

export type ModelMapValueLengthDiagnostic =
  | {
      readonly code: 'increased-map-value-min-length';
      readonly path: readonly string[];
      readonly beforeLimit: number;
      readonly afterLimit: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'decreased-map-value-max-length';
      readonly path: readonly string[];
      readonly beforeLimit: number | null;
      readonly afterLimit: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface ModelMapValueLengthResult {
  readonly validatorVersion: typeof MODEL_MAP_VALUE_LENGTH_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelMapValueLengthDiagnostic[];
}

interface StringBounds {
  readonly minLength: number;
  readonly maxLength: number | null;
}
type PrimitiveType = 'string' | 'number' | 'integer' | 'boolean' | 'null';
interface PrimitiveNode {
  readonly type: PrimitiveType;
}
interface ObjectNode {
  readonly properties: ReadonlyMap<string, SchemaNode>;
  readonly mapValue?: { readonly type: PrimitiveType; readonly stringBounds?: StringBounds };
  readonly mapClosed: boolean;
}
type SchemaNode = ObjectNode | PrimitiveNode;

const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const isPropertyName = (name: string): boolean => name.length > 0 && name.length <= 128;
const comparePath = (a: readonly string[], b: readonly string[]): number => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  }
  return a.length - b.length;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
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
    if ((!isRecord(node) && !Array.isArray(node)) || active.has(node)) return false;
    active.add(node);
    const keys = Reflect.ownKeys(node);
    const array = Array.isArray(node);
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

function validLimit(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function stringBounds(value: Record<string, unknown>): StringBounds | null {
  if (
    Object.keys(value).some((key) => !['type', 'minLength', 'maxLength'].includes(key)) ||
    (value.minLength !== undefined && !validLimit(value.minLength)) ||
    (value.maxLength !== undefined && !validLimit(value.maxLength))
  )
    return null;
  const minLength = (value.minLength as number | undefined) ?? 0;
  const maxLength = (value.maxLength as number | undefined) ?? null;
  if (maxLength !== null && minLength > maxLength) return null;
  return { minLength, maxLength };
}

function parseSchema(value: unknown, depth = 0): SchemaNode | null {
  if (depth > MAX_DEPTH || !isRecord(value) || typeof value.type !== 'string') return null;
  if (value.type !== 'object') {
    if (!PRIMITIVE_TYPES.includes(value.type as PrimitiveType)) return null;
    if (value.type === 'string') return stringBounds(value) ? { type: 'string' } : null;
    if (Object.keys(value).length !== 1) return null;
    return { type: value.type as PrimitiveType };
  }
  if (
    Object.keys(value).some(
      (key) => !['type', 'properties', 'required', 'additionalProperties'].includes(key),
    ) ||
    (value.properties !== undefined && !isRecord(value.properties))
  )
    return null;
  const properties = new Map<string, SchemaNode>();
  const rawProperties = value.properties ?? {};
  for (const name of Object.keys(rawProperties).sort()) {
    if (!isPropertyName(name)) return null;
    const parsed = parseSchema(rawProperties[name], depth + 1);
    if (!parsed) return null;
    properties.set(name, parsed);
  }
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    const seen = new Set<string>();
    for (const name of value.required) {
      if (
        typeof name !== 'string' ||
        !isPropertyName(name) ||
        !properties.has(name) ||
        seen.has(name)
      )
        return null;
      seen.add(name);
    }
  }
  let mapValue: ObjectNode['mapValue'];
  let mapClosed = false;
  if (Object.hasOwn(value, 'additionalProperties')) {
    if (value.additionalProperties === false) mapClosed = true;
    else {
      const mapSchema = value.additionalProperties;
      if (!isRecord(mapSchema) || typeof mapSchema.type !== 'string') return null;
      if (!PRIMITIVE_TYPES.includes(mapSchema.type as PrimitiveType)) return null;
      if (mapSchema.type === 'string') {
        const bounds = stringBounds(mapSchema);
        if (!bounds) return null;
        mapValue = { type: 'string', stringBounds: bounds };
      } else {
        if (Object.keys(mapSchema).length !== 1) return null;
        mapValue = { type: mapSchema.type as PrimitiveType };
      }
    }
  }
  return mapValue === undefined ? { properties, mapClosed } : { properties, mapValue, mapClosed };
}

function inconclusive(): ModelMapValueLengthResult {
  return {
    validatorVersion: MODEL_MAP_VALUE_LENGTH_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares explicit string length limits on retained inline dictionary values. */
export function compareModelMapValueLength(
  before: unknown,
  after: unknown,
): ModelMapValueLengthResult {
  if (!isBounded(before) || !isBounded(after)) return inconclusive();
  const oldRoot = parseSchema(before);
  const newRoot = parseSchema(after);
  if (!oldRoot || !newRoot || !('properties' in oldRoot) || !('properties' in newRoot))
    return inconclusive();

  const diagnostics: ModelMapValueLengthDiagnostic[] = [];
  function compare(oldObject: ObjectNode, newObject: ObjectNode, path: readonly string[]): void {
    const oldBounds =
      oldObject.mapValue?.type === 'string' ? oldObject.mapValue.stringBounds : undefined;
    const newBounds =
      newObject.mapValue?.type === 'string' ? newObject.mapValue.stringBounds : undefined;
    if (oldBounds && newBounds) {
      if (newBounds.minLength > oldBounds.minLength) {
        diagnostics.push({
          code: 'increased-map-value-min-length',
          path,
          beforeLimit: oldBounds.minLength,
          afterLimit: newBounds.minLength,
          evidenceLevel: 'model_inferred',
        });
      }
      if (
        newBounds.maxLength !== null &&
        (oldBounds.maxLength === null || newBounds.maxLength < oldBounds.maxLength)
      ) {
        diagnostics.push({
          code: 'decreased-map-value-max-length',
          path,
          beforeLimit: oldBounds.maxLength,
          afterLimit: newBounds.maxLength,
          evidenceLevel: 'model_inferred',
        });
      }
    }
    for (const [name, oldField] of oldObject.properties) {
      const newField = newObject.properties.get(name);
      if (newField && 'properties' in oldField && 'properties' in newField)
        compare(oldField, newField, [...path, name]);
      else if (newField && 'properties' in oldField !== 'properties' in newField)
        throw new Error('unsupported schema shape');
    }
  }
  try {
    compare(oldRoot, newRoot, []);
  } catch {
    return inconclusive();
  }
  diagnostics.sort((a, b) =>
    !('path' in a)
      ? -1
      : !('path' in b)
        ? 1
        : comparePath(a.path, b.path) ||
          (a.code === b.code ? 0 : a.code === 'increased-map-value-min-length' ? -1 : 1),
  );
  return {
    validatorVersion: MODEL_MAP_VALUE_LENGTH_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
