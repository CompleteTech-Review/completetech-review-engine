/** Bounded offline comparison of decoded ModelGuard array item enumerations. */
export const MODEL_ARRAY_ITEM_ENUMS_VERSION = '1.0.0';

const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
export type ModelArrayItemEnumType = (typeof PRIMITIVE_TYPES)[number];

export type ModelArrayItemEnumsDiagnostic =
  | {
      readonly code: 'items-became-enumerated';
      readonly path: readonly [string];
      readonly afterCount: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'enum-options-removed';
      readonly path: readonly [string];
      readonly beforeCount: number;
      readonly afterCount: number;
      readonly removedCount: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface ModelArrayItemEnumsResult {
  readonly validatorVersion: typeof MODEL_ARRAY_ITEM_ENUMS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelArrayItemEnumsDiagnostic[];
}

interface ArraySchema {
  readonly itemType: ModelArrayItemEnumType;
  /** Undefined means unrestricted; otherwise these are unique, type-aware keys. */
  readonly enumKeys?: ReadonlySet<string>;
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const TOP_LEVEL_KEYS = ['type', 'properties', 'required'] as const;
const ARRAY_KEYS = ['type', 'items', 'minItems', 'maxItems'] as const;
const ITEM_KEYS = ['type', 'enum'] as const;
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

function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();
  function visit(node: unknown, depth: number): void {
    if (++count > MAX_NODES || depth > MAX_DEPTH) throw new Error('invalid or oversized input');
    if (typeof node === 'string') {
      if (node.length > MAX_STRING_LENGTH) throw new Error('invalid or oversized input');
      return;
    }
    if (node === null || typeof node === 'boolean') return;
    if (typeof node === 'number') {
      if (!Number.isFinite(node)) throw new Error('invalid or oversized input');
      return;
    }
    if ((!isPlainRecord(node) && !Array.isArray(node)) || active.has(node)) {
      throw new Error('invalid or oversized input');
    }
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
      if (typeof key !== 'string' || key.length > MAX_STRING_LENGTH) {
        throw new Error('invalid or oversized input');
      }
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

function validLimit(value: unknown): boolean {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isPrimitiveType(value: unknown): value is ModelArrayItemEnumType {
  return typeof value === 'string' && (PRIMITIVE_TYPES as readonly string[]).includes(value);
}

function valueKey(type: ModelArrayItemEnumType, value: unknown): string | null {
  if (type === 'null') return value === null ? 'null:' : null;
  if (type === 'string') return typeof value === 'string' ? `string:${value}` : null;
  if (type === 'boolean') return typeof value === 'boolean' ? `boolean:${value}` : null;
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (type === 'integer' && !Number.isInteger(value)) return null;
  return `${type}:${Object.is(value, -0) ? '0' : value}`;
}

function extract(value: unknown): ReadonlyMap<string, ArraySchema> | null {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, TOP_LEVEL_KEYS)) return null;
  if (value.type !== 'object' || !isPlainRecord(value.properties)) return null;
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    const required = new Set<string>();
    for (const name of value.required) {
      if (typeof name !== 'string' || !PROPERTY_NAME_PATTERN.test(name) || required.has(name))
        return null;
      if (!Object.hasOwn(value.properties, name)) return null;
      required.add(name);
    }
  }

  const properties = new Map<string, ArraySchema>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    if (!PROPERTY_NAME_PATTERN.test(name)) return null;
    const field = value.properties[name];
    if (!isPlainRecord(field) || !hasOnlyKeys(field, ARRAY_KEYS) || field.type !== 'array')
      return null;
    if (!isPlainRecord(field.items) || !hasOnlyKeys(field.items, ITEM_KEYS)) return null;
    const itemType = field.items.type;
    if (!isPrimitiveType(itemType)) return null;
    if (
      (field.minItems !== undefined && !validLimit(field.minItems)) ||
      (field.maxItems !== undefined && !validLimit(field.maxItems)) ||
      (field.minItems !== undefined &&
        field.maxItems !== undefined &&
        (field.minItems as number) > (field.maxItems as number))
    )
      return null;

    let enumKeys: Set<string> | undefined;
    if (field.items.enum !== undefined) {
      if (!Array.isArray(field.items.enum) || field.items.enum.length === 0) return null;
      enumKeys = new Set();
      for (const member of field.items.enum) {
        const key = valueKey(itemType, member);
        if (key === null) return null;
        enumKeys.add(key);
      }
    }
    properties.set(name, { itemType, ...(enumKeys === undefined ? {} : { enumKeys }) });
  }
  return properties;
}

function inconclusive(): ModelArrayItemEnumsResult {
  return {
    validatorVersion: MODEL_ARRAY_ITEM_ENUMS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Reports narrowed item enums for matching arrays with an unchanged primitive item type. */
export function compareModelArrayItemEnums(
  before: unknown,
  after: unknown,
): ModelArrayItemEnumsResult {
  bound(before);
  bound(after);
  const oldProperties = extract(before);
  const newProperties = extract(after);
  if (!oldProperties || !newProperties) return inconclusive();

  const diagnostics: ModelArrayItemEnumsDiagnostic[] = [];
  for (const [property, oldArray] of oldProperties) {
    const newArray = newProperties.get(property);
    if (!newArray || oldArray.itemType !== newArray.itemType || !newArray.enumKeys) continue;
    const path = [property] as const;
    if (!oldArray.enumKeys) {
      diagnostics.push({
        code: 'items-became-enumerated',
        path,
        afterCount: newArray.enumKeys.size,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    let removedCount = 0;
    for (const key of oldArray.enumKeys) if (!newArray.enumKeys.has(key)) removedCount++;
    if (removedCount > 0) {
      diagnostics.push({
        code: 'enum-options-removed',
        path,
        beforeCount: oldArray.enumKeys.size,
        afterCount: newArray.enumKeys.size,
        removedCount,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return {
    validatorVersion: MODEL_ARRAY_ITEM_ENUMS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
