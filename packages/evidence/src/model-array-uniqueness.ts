/** Narrow offline check for newly imposed uniqueItems on ModelGuard array output schemas. */
export const MODEL_ARRAY_UNIQUENESS_VERSION = '1.0.0';

const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
export type ModelArrayItemType = (typeof PRIMITIVE_TYPES)[number];

export type ModelArrayUniquenessDiagnostic =
  | {
      readonly code: 'added-unique-items';
      readonly property: string;
      readonly beforeUniqueItems?: boolean;
      readonly afterUniqueItems: true;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface ModelArrayUniquenessResult {
  readonly validatorVersion: typeof MODEL_ARRAY_UNIQUENESS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelArrayUniquenessDiagnostic[];
}

interface ArraySchema {
  readonly maxItems?: number;
  readonly uniqueItems?: boolean;
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const TOP_LEVEL_KEYS = ['type', 'properties', 'required'] as const;
const ARRAY_KEYS = ['type', 'items', 'minItems', 'maxItems', 'uniqueItems'] as const;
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

function isPrimitiveType(value: unknown): value is ModelArrayItemType {
  return typeof value === 'string' && (PRIMITIVE_TYPES as readonly string[]).includes(value);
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
    if (
      node === null ||
      typeof node === 'boolean' ||
      (typeof node === 'number' && Number.isFinite(node))
    )
      return;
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

function validLimit(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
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
    if (
      !isPlainRecord(field.items) ||
      !hasOnlyKeys(field.items, ['type']) ||
      !isPrimitiveType(field.items.type)
    ) {
      return null;
    }
    if (
      (field.minItems !== undefined && !validLimit(field.minItems)) ||
      (field.maxItems !== undefined && !validLimit(field.maxItems))
    )
      return null;
    const minItems = field.minItems as number | undefined;
    const maxItems = field.maxItems as number | undefined;
    if (minItems !== undefined && maxItems !== undefined && minItems > maxItems) return null;
    if (field.uniqueItems !== undefined && typeof field.uniqueItems !== 'boolean') return null;
    properties.set(name, {
      ...(maxItems === undefined ? {} : { maxItems }),
      ...(field.uniqueItems === undefined ? {} : { uniqueItems: field.uniqueItems }),
    });
  }
  return properties;
}

function inconclusive(): ModelArrayUniquenessResult {
  return {
    validatorVersion: MODEL_ARRAY_UNIQUENESS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Detects retained primitive-item arrays that begin requiring unique items when duplicates were previously possible. */
export function compareModelArrayUniqueness(
  before: unknown,
  after: unknown,
): ModelArrayUniquenessResult {
  bound(before);
  bound(after);
  const oldProperties = extract(before);
  const newProperties = extract(after);
  if (!oldProperties || !newProperties) return inconclusive();

  const diagnostics: ModelArrayUniquenessDiagnostic[] = [];
  for (const [property, oldArray] of oldProperties) {
    const newArray = newProperties.get(property);
    if (!newArray) continue;
    // JSON Schema defaults uniqueItems to false; omission is retained separately from explicit false.
    const oldUnique = oldArray.uniqueItems ?? false;
    const newUnique = newArray.uniqueItems ?? false;
    const duplicatesWerePossible = (oldArray.maxItems ?? Number.POSITIVE_INFINITY) > 1;
    if (!oldUnique && newUnique && duplicatesWerePossible) {
      diagnostics.push({
        code: 'added-unique-items',
        property,
        ...(oldArray.uniqueItems === undefined ? {} : { beforeUniqueItems: oldArray.uniqueItems }),
        afterUniqueItems: true,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return {
    validatorVersion: MODEL_ARRAY_UNIQUENESS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
