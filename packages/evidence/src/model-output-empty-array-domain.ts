/** Bounded offline comparison for impossible unique primitive-array output domains. */
export const MODEL_OUTPUT_EMPTY_ARRAY_DOMAIN_VERSION = '1.0.0';

export type ModelOutputEmptyArrayDomainDiagnostic =
  | {
      readonly code:
        | 'newly-impossible-required-property'
        | 'already-impossible-property'
        | 'optional-property-invalid-when-present';
      readonly property: string;
      readonly minimum: number;
      readonly distinctValues: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface ModelOutputEmptyArrayDomainResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_EMPTY_ARRAY_DOMAIN_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputEmptyArrayDomainDiagnostic[];
}

type PrimitiveType = 'string' | 'number' | 'integer' | 'boolean' | 'null';
interface ArrayDomain {
  readonly minimum?: number;
  readonly uniqueItems: boolean;
  readonly capacity: number;
}
interface ObjectSchema {
  readonly properties: ReadonlyMap<string, ArrayDomain>;
  readonly required: ReadonlySet<string>;
}

const TYPES: readonly PrimitiveType[] = ['string', 'number', 'integer', 'boolean', 'null'];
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
    if ((!isPlainRecord(node) && !Array.isArray(node)) || active.has(node))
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

function parseTypes(value: unknown): ReadonlySet<PrimitiveType> | null {
  const candidates = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const types = new Set<PrimitiveType>();
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !(TYPES as readonly string[]).includes(candidate))
      return null;
    if (types.has(candidate as PrimitiveType)) return null;
    types.add(candidate as PrimitiveType);
  }
  return types;
}

function valueType(value: unknown): PrimitiveType | null {
  if (value === null) return 'null';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return null;
}

function enumKey(value: string | number | boolean | null): string {
  // JSON Schema treats integer and number as the same JSON number value.
  const type = value === null ? 'null' : typeof value === 'number' ? 'number' : typeof value;
  return `${type}:${JSON.stringify(value === 0 ? 0 : value)}`;
}

function parseArray(value: unknown): ArrayDomain | null {
  if (
    !isPlainRecord(value) ||
    !hasOnlyKeys(value, ['type', 'items', 'minItems', 'maxItems', 'uniqueItems']) ||
    value.type !== 'array'
  )
    return null;
  const minItems = value.minItems;
  const maxItems = value.maxItems;
  if (
    (minItems !== undefined && (!Number.isSafeInteger(minItems) || (minItems as number) < 0)) ||
    (maxItems !== undefined && (!Number.isSafeInteger(maxItems) || (maxItems as number) < 0)) ||
    (minItems !== undefined &&
      maxItems !== undefined &&
      (minItems as number) > (maxItems as number)) ||
    (value.uniqueItems !== undefined && typeof value.uniqueItems !== 'boolean')
  )
    return null;
  const items = value.items;
  if (!isPlainRecord(items) || !hasOnlyKeys(items, ['type', 'enum'])) return null;
  const types = parseTypes(items.type);
  if (!types || !Array.isArray(items.enum)) return null;
  const seen = new Set<string>();
  let capacity = 0;
  for (const entry of items.enum) {
    const type = valueType(entry);
    if (!type) return null;
    const key = enumKey(entry as string | number | boolean | null);
    if (seen.has(key)) return null;
    seen.add(key);
    if (types.has(type) || (type === 'integer' && types.has('number'))) capacity++;
  }
  return {
    ...(minItems === undefined ? {} : { minimum: minItems as number }),
    uniqueItems: value.uniqueItems === true,
    capacity,
  };
}

function extract(value: unknown): ObjectSchema | null {
  if (
    !isPlainRecord(value) ||
    !hasOnlyKeys(value, ['type', 'properties', 'required']) ||
    value.type !== 'object' ||
    !isPlainRecord(value.properties)
  )
    return null;
  const properties = new Map<string, ArrayDomain>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    if (!PROPERTY_NAME_PATTERN.test(name)) return null;
    const field = parseArray(value.properties[name]);
    if (!field) return null;
    properties.set(name, field);
  }
  const required = new Set<string>();
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    for (const name of value.required) {
      if (
        typeof name !== 'string' ||
        !PROPERTY_NAME_PATTERN.test(name) ||
        required.has(name) ||
        !properties.has(name)
      )
        return null;
      required.add(name);
    }
  }
  return { properties, required };
}

function impossible(domain: ArrayDomain): boolean {
  return domain.uniqueItems && domain.minimum !== undefined && domain.minimum > domain.capacity;
}

function inconclusive(): ModelOutputEmptyArrayDomainResult {
  return {
    validatorVersion: MODEL_OUTPUT_EMPTY_ARRAY_DOMAIN_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares finite unique primitive array domains for retained properties in decoded object schemas. */
export function compareModelOutputEmptyArrayDomain(
  before: unknown,
  after: unknown,
): ModelOutputEmptyArrayDomainResult {
  bound(before);
  bound(after);
  const oldSchema = extract(before);
  const newSchema = extract(after);
  if (!oldSchema || !newSchema) return inconclusive();

  const diagnostics: ModelOutputEmptyArrayDomainDiagnostic[] = [];
  for (const [property, next] of newSchema.properties) {
    const previous = oldSchema.properties.get(property);
    if (!previous || !impossible(next)) continue;
    const wasImpossible = impossible(previous);
    if (!wasImpossible && !next.uniqueItems) continue;
    const code = wasImpossible
      ? 'already-impossible-property'
      : newSchema.required.has(property)
        ? 'newly-impossible-required-property'
        : 'optional-property-invalid-when-present';
    diagnostics.push({
      code,
      property,
      minimum: next.minimum!,
      distinctValues: next.capacity,
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    validatorVersion: MODEL_OUTPUT_EMPTY_ARRAY_DOMAIN_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
