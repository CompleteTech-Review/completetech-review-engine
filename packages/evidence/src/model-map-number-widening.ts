/** Bounded offline comparison of numeric dictionary value ranges. */
export const MODEL_MAP_NUMBER_WIDENING_VERSION = '1.0.0';

export interface ModelMapNumberBound {
  readonly value: number;
  readonly exclusive: boolean;
}

export type ModelMapNumberWideningDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'widened-minimum' | 'widened-maximum';
      readonly path: readonly string[];
      readonly beforeBound: ModelMapNumberBound;
      readonly afterBound?: ModelMapNumberBound;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelMapNumberWideningResult {
  readonly validatorVersion: typeof MODEL_MAP_NUMBER_WIDENING_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelMapNumberWideningDiagnostic[];
}

type NumericType = 'number' | 'integer';
type PrimitiveType = NumericType | 'string' | 'boolean' | 'null';
interface Bound {
  readonly value: number;
  readonly exclusive: boolean;
}
interface NumericValue {
  readonly type: NumericType;
  readonly minimum?: Bound;
  readonly maximum?: Bound;
}
interface ObjectNode {
  readonly properties: ReadonlyMap<string, SchemaNode>;
  readonly mapValue?: NumericValue | PrimitiveType;
  readonly mapClosed: boolean;
}
type SchemaNode = ObjectNode | NumericValue | PrimitiveType;
const isObjectNode = (value: SchemaNode): value is ObjectNode =>
  typeof value === 'object' && value !== null && 'properties' in value;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PRIMITIVES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
const comparePath = (a: readonly string[], b: readonly string[]): number => {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i]! < b[i]! ? -1 : 1;
  }
  return a.length - b.length;
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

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

function effective(
  inclusive: number | undefined,
  exclusive: number | undefined,
  lower: boolean,
): Bound | undefined {
  if (inclusive === undefined && exclusive === undefined) return undefined;
  if (inclusive === undefined) return { value: exclusive!, exclusive: true };
  if (exclusive === undefined) return { value: inclusive, exclusive: false };
  if (lower ? exclusive >= inclusive : exclusive <= inclusive)
    return { value: exclusive, exclusive: true };
  return { value: inclusive, exclusive: false };
}

function integerThreshold(bound: Bound, lower: boolean): number {
  if (Math.abs(bound.value) > Number.MAX_SAFE_INTEGER) throw new Error('unsafe integer bound');
  return lower
    ? bound.exclusive
      ? Math.floor(bound.value) + 1
      : Math.ceil(bound.value)
    : bound.exclusive
      ? Math.ceil(bound.value) - 1
      : Math.floor(bound.value);
}

function parseNumeric(value: Record<string, unknown>, type: NumericType): NumericValue | null {
  const allowed = ['type', 'minimum', 'exclusiveMinimum', 'maximum', 'exclusiveMaximum'];
  if (Object.keys(value).some((key) => !allowed.includes(key))) return null;
  const read = (key: string): number | undefined | null =>
    value[key] === undefined
      ? undefined
      : typeof value[key] === 'number' && Number.isFinite(value[key])
        ? (value[key] as number)
        : null;
  const min = read('minimum');
  const exMin = read('exclusiveMinimum');
  const max = read('maximum');
  const exMax = read('exclusiveMaximum');
  if (min === null || exMin === null || max === null || exMax === null) return null;
  const minimum = effective(min, exMin, true);
  const maximum = effective(max, exMax, false);
  if (type === 'integer') {
    if (
      [min, exMin, max, exMax].some(
        (endpoint) => endpoint !== undefined && Math.abs(endpoint) > Number.MAX_SAFE_INTEGER,
      )
    )
      return null;
    if (minimum && maximum && integerThreshold(minimum, true) > integerThreshold(maximum, false))
      return null;
  } else if (
    minimum &&
    maximum &&
    (minimum.value > maximum.value ||
      (minimum.value === maximum.value && (minimum.exclusive || maximum.exclusive)))
  )
    return null;
  return { type, ...(minimum ? { minimum } : {}), ...(maximum ? { maximum } : {}) };
}

function parseSchema(value: unknown, depth = 0): SchemaNode | null {
  if (depth > MAX_DEPTH || !isRecord(value) || typeof value.type !== 'string') return null;
  if (value.type !== 'object') {
    if (value.type === 'number' || value.type === 'integer') {
      const numeric = parseNumeric(value, value.type);
      return numeric ?? null;
    }
    return Object.keys(value).length === 1 && (PRIMITIVES as readonly string[]).includes(value.type)
      ? (value.type as PrimitiveType)
      : null;
  }
  if (
    Object.keys(value).some(
      (key) => !['type', 'properties', 'required', 'additionalProperties'].includes(key),
    ) ||
    (value.properties !== undefined && !isRecord(value.properties))
  )
    return null;
  const properties = new Map<string, SchemaNode>();
  const raw = value.properties ?? {};
  for (const name of Object.keys(raw).sort()) {
    if (!name || name.length > 128) return null;
    const parsed = parseSchema(raw[name], depth + 1);
    if (!parsed) return null;
    properties.set(name, parsed);
  }
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    const seen = new Set<string>();
    for (const name of value.required) {
      if (typeof name !== 'string' || !properties.has(name) || seen.has(name)) return null;
      seen.add(name);
    }
  }
  let mapValue: ObjectNode['mapValue'];
  let mapClosed = false;
  if (Object.hasOwn(value, 'additionalProperties')) {
    if (value.additionalProperties === false) mapClosed = true;
    else {
      if (
        !isRecord(value.additionalProperties) ||
        typeof value.additionalProperties.type !== 'string'
      )
        return null;
      const type = value.additionalProperties.type;
      if (type === 'number' || type === 'integer') {
        mapValue = parseNumeric(value.additionalProperties, type) ?? undefined;
        if (!mapValue) return null;
      } else if (
        Object.keys(value.additionalProperties).length === 1 &&
        (PRIMITIVES as readonly string[]).includes(type)
      )
        mapValue = type as PrimitiveType;
      else return null;
    }
  }
  return { properties, ...(mapValue === undefined ? {} : { mapValue }), mapClosed };
}

function inconclusive(): ModelMapNumberWideningResult {
  return {
    validatorVersion: MODEL_MAP_NUMBER_WIDENING_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Reports numeric dictionary ranges newly admitted by a retained output schema. */
export function compareModelMapNumberWidening(
  before: unknown,
  after: unknown,
): ModelMapNumberWideningResult {
  if (!isBounded(before) || !isBounded(after)) return inconclusive();
  let oldRoot: SchemaNode | null;
  let newRoot: SchemaNode | null;
  try {
    oldRoot = parseSchema(before);
    newRoot = parseSchema(after);
  } catch {
    return inconclusive();
  }
  if (!oldRoot || !newRoot || !isObjectNode(oldRoot) || !isObjectNode(newRoot))
    return inconclusive();
  const diagnostics: ModelMapNumberWideningDiagnostic[] = [];
  try {
    function compare(
      oldObject: ObjectNode,
      newObject: ObjectNode,
      parent: readonly string[],
    ): void {
      if (
        oldObject.mapValue &&
        typeof oldObject.mapValue !== 'string' &&
        ((newObject.mapValue &&
          typeof newObject.mapValue !== 'string' &&
          oldObject.mapValue.type === newObject.mapValue.type) ||
          (!newObject.mapValue && !newObject.mapClosed))
      ) {
        const oldValue = oldObject.mapValue;
        const newValue =
          newObject.mapValue && typeof newObject.mapValue !== 'string'
            ? newObject.mapValue
            : undefined;
        for (const side of ['minimum', 'maximum'] as const) {
          const oldBound = oldValue[side];
          const newBound = newValue?.[side];
          if (!oldBound) continue;
          let widened = !newBound;
          if (oldBound && newBound) {
            if (oldValue.type === 'integer')
              widened =
                side === 'minimum'
                  ? integerThreshold(newBound, true) < integerThreshold(oldBound, true)
                  : integerThreshold(newBound, false) > integerThreshold(oldBound, false);
            else
              widened =
                side === 'minimum'
                  ? newBound.value < oldBound.value ||
                    (newBound.value === oldBound.value && !newBound.exclusive && oldBound.exclusive)
                  : newBound.value > oldBound.value ||
                    (newBound.value === oldBound.value &&
                      !newBound.exclusive &&
                      oldBound.exclusive);
          }
          if (widened)
            diagnostics.push({
              code: side === 'minimum' ? 'widened-minimum' : 'widened-maximum',
              path: parent,
              beforeBound: oldBound,
              ...(newBound ? { afterBound: newBound } : {}),
              evidenceLevel: 'model_inferred',
            });
        }
      }
      for (const [name, oldField] of oldObject.properties) {
        const newField = newObject.properties.get(name);
        if (newField && isObjectNode(oldField) && isObjectNode(newField))
          compare(oldField, newField, [...parent, name]);
        else if (newField && isObjectNode(oldField) !== isObjectNode(newField))
          throw new Error('shape changed');
      }
    }
    compare(oldRoot, newRoot, []);
  } catch {
    return inconclusive();
  }
  diagnostics.sort((a, b) =>
    !('path' in a)
      ? -1
      : !('path' in b)
        ? 1
        : comparePath(a.path, b.path) || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0),
  );
  return {
    validatorVersion: MODEL_MAP_NUMBER_WIDENING_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
