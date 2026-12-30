/** Bounded offline detection of widened numeric ranges in decoded ModelGuard output arrays. */
export const MODEL_ARRAY_ITEM_BOUNDS_VERSION = '1.0.0';

interface Bound {
  readonly value: number;
  readonly exclusive: boolean;
}

export type ModelArrayItemBoundsDiagnostic =
  | {
      readonly code: 'widened-minimum' | 'widened-maximum';
      /** Property path followed by the reserved `$item` segment. */
      readonly path: readonly string[];
      readonly beforeBound: Bound;
      readonly afterBound?: Bound;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'widened-min-items' | 'widened-max-items';
      readonly path: readonly string[];
      readonly beforeBound: number;
      readonly afterBound?: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface ModelArrayItemBoundsResult {
  readonly validatorVersion: typeof MODEL_ARRAY_ITEM_BOUNDS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelArrayItemBoundsDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, Node>;
}
interface ArrayNode {
  readonly kind: 'array';
  readonly item: NumericNode | OtherNode;
  readonly minItems?: number;
  readonly maxItems?: number;
}
interface NumericNode {
  readonly kind: 'numeric';
  readonly type: (typeof NUMERIC_TYPES)[number];
  readonly minimum?: Bound;
  readonly maximum?: Bound;
}
interface OtherNode {
  readonly kind: 'other';
  readonly type: string;
}
type Node = ObjectNode | ArrayNode | NumericNode | OtherNode;

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const NUMERIC_TYPES = ['number', 'integer'] as const;
const PRIMITIVE_TYPES = ['string', 'boolean', 'null'] as const;
const OBJECT_KEYS = ['type', 'properties', 'required'] as const;
const ARRAY_KEYS = ['type', 'items', 'minItems', 'maxItems'] as const;
const NUMERIC_KEYS = [
  'type',
  'minimum',
  'exclusiveMinimum',
  'maximum',
  'exclusiveMaximum',
] as const;

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function checkBounded(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): void {
    if (++count > MAX_NODES || depth > MAX_DEPTH) throw new Error('invalid or oversized input');
    if (typeof node === 'string') {
      if (node.length > MAX_STRING_LENGTH) throw new Error('invalid or oversized input');
      return;
    }
    if (
      node === null ||
      typeof node === 'boolean' ||
      (typeof node === 'number' && Number.isFinite(node))
    )
      return;
    if ((!isRecord(node) && !Array.isArray(node)) || active.has(node))
      throw new Error('invalid or oversized input');
    active.add(node);
    const array = Array.isArray(node);
    const keys = Reflect.ownKeys(node);
    if (
      keys.length > MAX_WIDTH + (array ? 1 : 0) ||
      (array && (node.length > MAX_WIDTH || keys.length !== node.length + 1))
    ) {
      throw new Error('invalid or oversized input');
    }
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string' || key.length > MAX_STRING_LENGTH)
        throw new Error('invalid or oversized input');
      const descriptor = Object.getOwnPropertyDescriptor(node, key);
      if (
        !descriptor ||
        !descriptor.enumerable ||
        !('value' in descriptor) ||
        (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= node.length))
      ) {
        throw new Error('invalid or oversized input');
      }
      visit(descriptor.value, depth + 1);
    }
    active.delete(node);
  }
  visit(value, 0);
}

function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? (value === 0 ? 0 : value) : null;
}

function resolveMin(
  inclusive: number | undefined,
  exclusive: number | undefined,
): Bound | undefined {
  if (inclusive === undefined && exclusive === undefined) return undefined;
  if (inclusive === undefined) return { value: exclusive!, exclusive: true };
  if (exclusive === undefined) return { value: inclusive, exclusive: false };
  return exclusive >= inclusive
    ? { value: exclusive, exclusive: true }
    : { value: inclusive, exclusive: false };
}

function resolveMax(
  inclusive: number | undefined,
  exclusive: number | undefined,
): Bound | undefined {
  if (inclusive === undefined && exclusive === undefined) return undefined;
  if (inclusive === undefined) return { value: exclusive!, exclusive: true };
  if (exclusive === undefined) return { value: inclusive, exclusive: false };
  return exclusive <= inclusive
    ? { value: exclusive, exclusive: true }
    : { value: inclusive, exclusive: false };
}

function extractNumeric(
  value: Record<string, unknown>,
  type: (typeof NUMERIC_TYPES)[number],
): NumericNode | null {
  if (!onlyKeys(value, NUMERIC_KEYS)) return null;
  const min = value.minimum === undefined ? undefined : readNumber(value.minimum);
  const exMin =
    value.exclusiveMinimum === undefined ? undefined : readNumber(value.exclusiveMinimum);
  const max = value.maximum === undefined ? undefined : readNumber(value.maximum);
  const exMax =
    value.exclusiveMaximum === undefined ? undefined : readNumber(value.exclusiveMaximum);
  if (min === null || exMin === null || max === null || exMax === null) return null;
  const minimum = resolveMin(min, exMin);
  const maximum = resolveMax(max, exMax);
  if (
    minimum &&
    maximum &&
    (minimum.value > maximum.value ||
      (minimum.value === maximum.value && (minimum.exclusive || maximum.exclusive)))
  )
    return null;
  return {
    kind: 'numeric',
    type,
    ...(minimum ? { minimum } : {}),
    ...(maximum ? { maximum } : {}),
  };
}

function extract(value: unknown, depth = 0): Node | null {
  if (depth > MAX_DEPTH || !isRecord(value)) return null;
  if (value.type === 'object') {
    if (!onlyKeys(value, OBJECT_KEYS) || !isRecord(value.properties)) return null;
    const properties = new Map<string, Node>();
    for (const name of Object.keys(value.properties).sort(compareStrings)) {
      if (!NAME.test(name)) return null;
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
          !NAME.test(name) ||
          !properties.has(name) ||
          required.has(name)
        )
          return null;
        required.add(name);
      }
    }
    return { kind: 'object', properties };
  }
  if (value.type === 'array') {
    if (!onlyKeys(value, ARRAY_KEYS)) return null;
    const minItems = value.minItems;
    const maxItems = value.maxItems;
    if (
      (minItems !== undefined && (!Number.isSafeInteger(minItems) || (minItems as number) < 0)) ||
      (maxItems !== undefined && (!Number.isSafeInteger(maxItems) || (maxItems as number) < 0)) ||
      (minItems !== undefined &&
        maxItems !== undefined &&
        (minItems as number) > (maxItems as number))
    )
      return null;
    const item = extract(value.items, depth + 1);
    if (!item || item.kind === 'object' || item.kind === 'array') return null;
    return {
      kind: 'array',
      item,
      ...(minItems === undefined ? {} : { minItems: minItems as number }),
      ...(maxItems === undefined ? {} : { maxItems: maxItems as number }),
    };
  }
  if (typeof value.type === 'string' && (NUMERIC_TYPES as readonly string[]).includes(value.type)) {
    return extractNumeric(value, value.type as (typeof NUMERIC_TYPES)[number]);
  }
  if (
    onlyKeys(value, ['type']) &&
    typeof value.type === 'string' &&
    (PRIMITIVE_TYPES as readonly string[]).includes(value.type)
  )
    return { kind: 'other', type: value.type };
  return null;
}

function widerMin(before: Bound | undefined, after: Bound | undefined): before is Bound {
  return (
    !!before &&
    (!after ||
      after.value < before.value ||
      (after.value === before.value && before.exclusive && !after.exclusive))
  );
}
function widerMax(before: Bound | undefined, after: Bound | undefined): before is Bound {
  return (
    !!before &&
    (!after ||
      after.value > before.value ||
      (after.value === before.value && before.exclusive && !after.exclusive))
  );
}
function inconclusive(): ModelArrayItemBoundsResult {
  return {
    validatorVersion: MODEL_ARRAY_ITEM_BOUNDS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Detects widened numeric item domains and length limits on retained homogeneous arrays. */
export function compareModelArrayItemBounds(
  before: unknown,
  after: unknown,
): ModelArrayItemBoundsResult {
  checkBounded(before);
  checkBounded(after);
  const oldRoot = extract(before);
  const newRoot = extract(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object')
    return inconclusive();

  const diagnostics: ModelArrayItemBoundsDiagnostic[] = [];
  let incompatible = false;
  function compare(oldNode: ObjectNode, newNode: ObjectNode, parent: readonly string[]): void {
    for (const [name, oldField] of oldNode.properties) {
      const newField = newNode.properties.get(name);
      if (!newField) continue;
      const path = [...parent, name];
      if (oldField.kind === 'object' && newField.kind === 'object')
        compare(oldField, newField, path);
      else if (oldField.kind === 'array' && newField.kind === 'array') {
        if (
          oldField.minItems !== undefined &&
          (newField.minItems === undefined || newField.minItems < oldField.minItems)
        )
          diagnostics.push({
            code: 'widened-min-items',
            path,
            beforeBound: oldField.minItems,
            ...(newField.minItems === undefined ? {} : { afterBound: newField.minItems }),
            evidenceLevel: 'model_inferred',
          });
        if (
          oldField.maxItems !== undefined &&
          (newField.maxItems === undefined || newField.maxItems > oldField.maxItems)
        )
          diagnostics.push({
            code: 'widened-max-items',
            path,
            beforeBound: oldField.maxItems,
            ...(newField.maxItems === undefined ? {} : { afterBound: newField.maxItems }),
            evidenceLevel: 'model_inferred',
          });
        if (oldField.item.kind === 'numeric' && newField.item.kind === 'numeric') {
          const itemPath = [...path, '$item'];
          if (oldField.item.type !== newField.item.type) incompatible = true;
          else if (widerMin(oldField.item.minimum, newField.item.minimum))
            diagnostics.push({
              code: 'widened-minimum',
              path: itemPath,
              beforeBound: oldField.item.minimum,
              ...(newField.item.minimum ? { afterBound: newField.item.minimum } : {}),
              evidenceLevel: 'model_inferred',
            });
          if (
            oldField.item.type === newField.item.type &&
            widerMax(oldField.item.maximum, newField.item.maximum)
          )
            diagnostics.push({
              code: 'widened-maximum',
              path: itemPath,
              beforeBound: oldField.item.maximum,
              ...(newField.item.maximum ? { afterBound: newField.item.maximum } : {}),
              evidenceLevel: 'model_inferred',
            });
        } else if (
          oldField.item.kind !== 'other' ||
          newField.item.kind !== 'other' ||
          oldField.item.type !== newField.item.type
        ) {
          incompatible = true;
        }
      } else if (oldField.kind === 'object' || newField.kind === 'object') incompatible = true;
    }
  }
  compare(oldRoot, newRoot, []);
  if (incompatible) return inconclusive();
  diagnostics.sort((a, b) => {
    if (!('path' in a)) return -1;
    if (!('path' in b)) return 1;
    for (let index = 0; index < Math.min(a.path.length, b.path.length); index++) {
      const delta = compareStrings(a.path[index]!, b.path[index]!);
      if (delta) return delta;
    }
    return a.path.length - b.path.length || compareStrings(a.code, b.code);
  });
  return {
    validatorVersion: MODEL_ARRAY_ITEM_BOUNDS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
