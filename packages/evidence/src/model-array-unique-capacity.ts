/** Bounded offline detection of newly impossible unique scalar-enum array lengths. */
export const MODEL_ARRAY_UNIQUE_CAPACITY_VERSION = '1.0.0';

const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
type PrimitiveType = (typeof PRIMITIVE_TYPES)[number];

export type ModelArrayUniqueCapacityDiagnostic =
  | {
      readonly code: 'newly-impossible';
      readonly property: string;
      readonly requiredLength: number;
      readonly capacity: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface ModelArrayUniqueCapacityResult {
  readonly validatorVersion: typeof MODEL_ARRAY_UNIQUE_CAPACITY_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelArrayUniqueCapacityDiagnostic[];
}

interface ArrayDomain {
  readonly capacity: number;
  readonly minItems: number;
  readonly uniqueItems: boolean;
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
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

function isPrimitiveType(value: unknown): value is PrimitiveType {
  return typeof value === 'string' && (PRIMITIVE_TYPES as readonly string[]).includes(value);
}

function enumValueMatches(type: PrimitiveType, value: unknown): boolean {
  switch (type) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isSafeInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
  }
}

function extract(value: unknown): ReadonlyMap<string, ArrayDomain> | null {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, ['type', 'properties', 'required'])) return null;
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

  const properties = new Map<string, ArrayDomain>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    if (!PROPERTY_NAME_PATTERN.test(name)) return null;
    const field = value.properties[name];
    if (
      !isPlainRecord(field) ||
      !hasOnlyKeys(field, ['type', 'items', 'minItems', 'maxItems', 'uniqueItems']) ||
      field.type !== 'array'
    )
      return null;
    if (
      !isPlainRecord(field.items) ||
      !hasOnlyKeys(field.items, ['type', 'enum']) ||
      !isPrimitiveType(field.items.type) ||
      !Array.isArray(field.items.enum) ||
      field.items.enum.length === 0
    )
      return null;

    const itemType = field.items.type;
    const values = new Set<unknown>();
    for (const item of field.items.enum) {
      if (!enumValueMatches(itemType, item) || values.has(item)) return null;
      values.add(item);
    }
    if (
      (field.minItems !== undefined &&
        (!Number.isSafeInteger(field.minItems) || (field.minItems as number) < 0)) ||
      (field.maxItems !== undefined &&
        (!Number.isSafeInteger(field.maxItems) || (field.maxItems as number) < 0)) ||
      (field.minItems !== undefined &&
        field.maxItems !== undefined &&
        (field.minItems as number) > (field.maxItems as number)) ||
      (field.uniqueItems !== undefined && typeof field.uniqueItems !== 'boolean')
    )
      return null;
    properties.set(name, {
      capacity: values.size,
      minItems: (field.minItems as number | undefined) ?? 0,
      uniqueItems: (field.uniqueItems as boolean | undefined) ?? false,
    });
  }
  return properties;
}

function inconclusive(): ModelArrayUniqueCapacityResult {
  return {
    validatorVersion: MODEL_ARRAY_UNIQUE_CAPACITY_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Reports retained properties that become impossible under unique scalar-enum capacity. */
export function compareModelArrayUniqueCapacity(
  before: unknown,
  after: unknown,
): ModelArrayUniqueCapacityResult {
  bound(before);
  bound(after);
  const oldProperties = extract(before);
  const newProperties = extract(after);
  if (!oldProperties || !newProperties) return inconclusive();

  const diagnostics: ModelArrayUniqueCapacityDiagnostic[] = [];
  for (const [property, oldDomain] of oldProperties) {
    const newDomain = newProperties.get(property);
    if (!newDomain) continue;
    const wasImpossible = oldDomain.uniqueItems && oldDomain.minItems > oldDomain.capacity;
    const isImpossible = newDomain.uniqueItems && newDomain.minItems > newDomain.capacity;
    if (!wasImpossible && isImpossible) {
      diagnostics.push({
        code: 'newly-impossible',
        property,
        requiredLength: newDomain.minItems,
        capacity: newDomain.capacity,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return {
    validatorVersion: MODEL_ARRAY_UNIQUE_CAPACITY_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
