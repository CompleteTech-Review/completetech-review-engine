/** Narrow offline comparison of decoded ModelGuard array output schemas. */
export const MODEL_ARRAY_SCHEMA_DELTA_VERSION = '1.0.0';

const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
export type ModelArrayItemType = (typeof PRIMITIVE_TYPES)[number];

export type ModelArraySchemaDiagnostic =
  | {
      readonly code: 'changed-array-item-type';
      readonly property: string;
      readonly beforeType: ModelArrayItemType;
      readonly afterType: ModelArrayItemType;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'increased-min-items' | 'decreased-max-items';
      readonly property: string;
      readonly beforeLimit?: number;
      readonly afterLimit?: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface ModelArraySchemaDeltaResult {
  readonly validatorVersion: typeof MODEL_ARRAY_SCHEMA_DELTA_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelArraySchemaDiagnostic[];
}

interface ArraySchema {
  readonly itemType: ModelArrayItemType;
  readonly minItems?: number;
  readonly maxItems?: number;
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const TOP_LEVEL_KEYS = ['type', 'properties', 'required'] as const;
const ARRAY_KEYS = ['type', 'items', 'minItems', 'maxItems'] as const;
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
    properties.set(name, {
      itemType: field.items.type,
      ...(minItems === undefined ? {} : { minItems }),
      ...(maxItems === undefined ? {} : { maxItems }),
    });
  }
  return properties;
}

function inconclusive(): ModelArraySchemaDeltaResult {
  return {
    validatorVersion: MODEL_ARRAY_SCHEMA_DELTA_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares matching array properties in the decoded primitive-item subset only. */
export function compareModelArraySchemas(
  before: unknown,
  after: unknown,
): ModelArraySchemaDeltaResult {
  bound(before);
  bound(after);
  const oldProperties = extract(before);
  const newProperties = extract(after);
  if (!oldProperties || !newProperties) return inconclusive();

  const diagnostics: ModelArraySchemaDiagnostic[] = [];
  for (const [property, oldArray] of oldProperties) {
    const newArray = newProperties.get(property);
    if (!newArray) continue;
    if (oldArray.itemType !== newArray.itemType) {
      diagnostics.push({
        code: 'changed-array-item-type',
        property,
        beforeType: oldArray.itemType,
        afterType: newArray.itemType,
        evidenceLevel: 'model_inferred',
      });
    }
    // JSON Schema defaults minItems to zero; omission is retained in diagnostics when changed.
    if ((newArray.minItems ?? 0) > (oldArray.minItems ?? 0)) {
      diagnostics.push({
        code: 'increased-min-items',
        property,
        ...(oldArray.minItems === undefined ? {} : { beforeLimit: oldArray.minItems }),
        ...(newArray.minItems === undefined ? {} : { afterLimit: newArray.minItems }),
        evidenceLevel: 'model_inferred',
      });
    }
    if (
      (newArray.maxItems ?? Number.POSITIVE_INFINITY) <
      (oldArray.maxItems ?? Number.POSITIVE_INFINITY)
    ) {
      diagnostics.push({
        code: 'decreased-max-items',
        property,
        ...(oldArray.maxItems === undefined ? {} : { beforeLimit: oldArray.maxItems }),
        ...(newArray.maxItems === undefined ? {} : { afterLimit: newArray.maxItems }),
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return {
    validatorVersion: MODEL_ARRAY_SCHEMA_DELTA_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
