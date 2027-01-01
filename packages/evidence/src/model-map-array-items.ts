/** Bounded offline comparison of array items in decoded ModelGuard dictionaries. */
export const MODEL_MAP_ARRAY_ITEMS_VERSION = '1.0.0';

export type ModelMapArrayItemPrimitiveType = 'string' | 'number' | 'integer' | 'boolean';

export type ModelMapArrayItemsDiagnostic =
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' }
  | {
      readonly code: 'lost-item-constraint';
      /** Dictionary path followed by `$additionalProperties` and `$item`. */
      readonly path: readonly string[];
      readonly keyword: string;
      readonly beforeValue: unknown;
      readonly afterValue?: unknown;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'newly-nullable-items';
      readonly path: readonly string[];
      readonly beforeType: ModelMapArrayItemPrimitiveType;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'changed-item-type';
      readonly path: readonly string[];
      readonly beforeType: ModelMapArrayItemPrimitiveType;
      readonly afterType: ModelMapArrayItemPrimitiveType;
      readonly evidenceLevel: 'model_inferred';
    };

export interface ModelMapArrayItemsResult {
  readonly validatorVersion: typeof MODEL_MAP_ARRAY_ITEMS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelMapArrayItemsDiagnostic[];
}

interface ObjectNode {
  readonly kind: 'object';
  readonly properties: ReadonlyMap<string, Node>;
  readonly dictionaryItems?: ItemNode;
}
interface LeafNode {
  readonly kind: 'leaf';
}
type Node = ObjectNode | LeafNode;
interface ItemNode {
  readonly type: ModelMapArrayItemPrimitiveType;
  readonly nullable: boolean;
  readonly constraints: ReadonlyMap<string, unknown>;
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const PRIMITIVES: readonly string[] = ['string', 'number', 'integer', 'boolean', 'null'];
const CONSTRAINTS = [
  'minimum',
  'exclusiveMinimum',
  'maximum',
  'exclusiveMaximum',
  'minLength',
  'maxLength',
  'pattern',
  'format',
  'enum',
  'const',
] as const;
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
    )
      throw new Error('invalid or oversized input');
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
      )
        throw new Error('invalid or oversized input');
      visit(descriptor.value, depth + 1);
    }
    active.delete(node);
  }
  visit(value, 0);
}

function parseItem(value: unknown, depth: number): ItemNode | null {
  if (!isRecord(value)) return null;
  let baseType: string | undefined;
  let nullable = false;
  if (typeof value.type === 'string') baseType = value.type;
  else if (
    Array.isArray(value.type) &&
    value.type.length === 2 &&
    value.type.every((type) => typeof type === 'string')
  ) {
    const types = value.type as string[];
    if (types.filter((type) => type === 'null').length !== 1) return null;
    baseType = types.find((type) => type !== 'null');
    nullable = true;
  } else return null;
  if (!baseType || !PRIMITIVES.includes(baseType) || baseType === 'null') return null;
  const constraints = new Map<string, unknown>();
  for (const [key, constraint] of Object.entries(value)) {
    if (key === 'type') continue;
    if (!(CONSTRAINTS as readonly string[]).includes(key)) return null;
    if (
      (key === 'minimum' ||
        key === 'maximum' ||
        key === 'exclusiveMinimum' ||
        key === 'exclusiveMaximum') &&
      (typeof constraint !== 'number' || !Number.isFinite(constraint))
    )
      return null;
    if (
      (key === 'minLength' || key === 'maxLength') &&
      (!Number.isSafeInteger(constraint) || (constraint as number) < 0)
    )
      return null;
    if ((key === 'pattern' || key === 'format') && typeof constraint !== 'string') return null;
    if (key === 'enum' && (!Array.isArray(constraint) || constraint.length === 0)) return null;
    constraints.set(key, constraint);
  }
  if (depth > MAX_DEPTH) return null;
  return { type: baseType as ModelMapArrayItemPrimitiveType, nullable, constraints };
}

function parse(value: unknown, depth = 0): Node | null {
  if (depth > MAX_DEPTH || !isRecord(value)) return null;
  if (value.type !== 'object') return { kind: 'leaf' };
  if (
    Object.keys(value).some(
      (key) => !['type', 'properties', 'required', 'additionalProperties'].includes(key),
    )
  )
    return null;
  if (!isRecord(value.properties)) return null;
  const properties = new Map<string, Node>();
  for (const name of Object.keys(value.properties).sort()) {
    if (!NAME.test(name)) return null;
    const child = parse(value.properties[name], depth + 1);
    if (!child) return null;
    properties.set(name, child);
  }
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    const seen = new Set<string>();
    for (const name of value.required) {
      if (typeof name !== 'string' || !properties.has(name) || seen.has(name)) return null;
      seen.add(name);
    }
  }
  let dictionaryItems: ItemNode | undefined;
  if (Object.hasOwn(value, 'additionalProperties')) {
    if (value.additionalProperties === false || value.additionalProperties === true) return null;
    const dict = value.additionalProperties;
    if (
      !isRecord(dict) ||
      dict.type !== 'array' ||
      Object.keys(dict).some((key) => !['type', 'items', 'minItems', 'maxItems'].includes(key))
    )
      return null;
    if (
      dict.minItems !== undefined &&
      (!Number.isSafeInteger(dict.minItems) || (dict.minItems as number) < 0)
    )
      return null;
    if (
      dict.maxItems !== undefined &&
      (!Number.isSafeInteger(dict.maxItems) || (dict.maxItems as number) < 0)
    )
      return null;
    if (
      dict.minItems !== undefined &&
      dict.maxItems !== undefined &&
      (dict.minItems as number) > (dict.maxItems as number)
    )
      return null;
    const item = parseItem(dict.items, depth + 2);
    if (!item) return null;
    dictionaryItems = item;
  }
  return { kind: 'object', properties, ...(dictionaryItems ? { dictionaryItems } : {}) };
}

function lostConstraints(
  before: ItemNode,
  after: ItemNode,
  path: readonly string[],
  out: ModelMapArrayItemsDiagnostic[],
): void {
  for (const [keyword, beforeValue] of before.constraints) {
    const afterValue = after.constraints.get(keyword);
    let lost = afterValue === undefined;
    if (!lost && typeof beforeValue === 'number' && typeof afterValue === 'number') {
      lost =
        keyword === 'minimum' || keyword === 'exclusiveMinimum'
          ? afterValue < beforeValue
          : keyword === 'maximum' || keyword === 'exclusiveMaximum'
            ? afterValue > beforeValue
            : false;
    }
    if (!lost && (keyword === 'enum' || keyword === 'const')) {
      lost = JSON.stringify(beforeValue) !== JSON.stringify(afterValue);
    }
    if (lost)
      out.push({
        code: 'lost-item-constraint',
        path,
        keyword,
        beforeValue,
        ...(afterValue === undefined ? {} : { afterValue }),
        evidenceLevel: 'model_inferred',
      });
  }
}

function inconclusive(): ModelMapArrayItemsResult {
  return {
    validatorVersion: MODEL_MAP_ARRAY_ITEMS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares item contracts on retained dictionary paths in decoded object schemas. */
export function compareModelMapArrayItems(
  before: unknown,
  after: unknown,
): ModelMapArrayItemsResult {
  checkBounded(before);
  checkBounded(after);
  const oldRoot = parse(before);
  const newRoot = parse(after);
  if (!oldRoot || !newRoot || oldRoot.kind !== 'object' || newRoot.kind !== 'object')
    return inconclusive();
  const diagnostics: ModelMapArrayItemsDiagnostic[] = [];
  let incompatible = false;
  function compare(oldNode: ObjectNode, newNode: ObjectNode, parent: readonly string[]): void {
    if (oldNode.dictionaryItems && newNode.dictionaryItems) {
      const oldItem = oldNode.dictionaryItems;
      const newItem = newNode.dictionaryItems;
      const path = [...parent, '$additionalProperties', '$item'];
      if (oldItem.type !== newItem.type) {
        diagnostics.push({
          code: 'changed-item-type',
          path,
          beforeType: oldItem.type,
          afterType: newItem.type,
          evidenceLevel: 'model_inferred',
        });
      } else {
        lostConstraints(oldItem, newItem, path, diagnostics);
        if (!oldItem.nullable && newItem.nullable)
          diagnostics.push({
            code: 'newly-nullable-items',
            path,
            beforeType: oldItem.type,
            evidenceLevel: 'model_inferred',
          });
      }
    }
    for (const [name, oldField] of oldNode.properties) {
      const newField = newNode.properties.get(name);
      if (!newField) continue;
      if (oldField.kind === 'object' && newField.kind === 'object')
        compare(oldField, newField, [...parent, name]);
      else if (oldField.kind !== newField.kind) incompatible = true;
    }
  }
  compare(oldRoot, newRoot, []);
  if (incompatible) return inconclusive();
  diagnostics.sort((a, b) =>
    !('path' in a)
      ? -1
      : !('path' in b)
        ? 1
        : comparePath(a.path, b.path) || a.code.localeCompare(b.code),
  );
  return {
    validatorVersion: MODEL_MAP_ARRAY_ITEMS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
