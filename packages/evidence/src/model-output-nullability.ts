/** Narrow offline comparison of decoded ModelGuard output property nullability. */
export const MODEL_OUTPUT_NULLABILITY_VERSION = '1.0.0';

export type ModelOutputNullabilityDiagnostic =
  | {
      readonly code: 'became-non-nullable';
      readonly property: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'became-nullable';
      readonly property: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface ModelOutputNullabilityResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_NULLABILITY_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputNullabilityDiagnostic[];
}

type PropertyNullability = 'nullable' | 'non-nullable';
const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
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

function parseProperty(value: unknown): PropertyNullability | null {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, ['type'])) return null;
  if (typeof value.type === 'string') {
    return (TYPES as readonly string[]).includes(value.type)
      ? value.type === 'null'
        ? 'nullable'
        : 'non-nullable'
      : null;
  }
  if (!Array.isArray(value.type) || value.type.length !== 2) return null;
  const [first, second] = value.type;
  if (
    first === 'null' &&
    typeof second === 'string' &&
    second !== 'null' &&
    (TYPES as readonly string[]).includes(second)
  )
    return 'nullable';
  if (
    second === 'null' &&
    typeof first === 'string' &&
    first !== 'null' &&
    (TYPES as readonly string[]).includes(first)
  )
    return 'nullable';
  return null;
}

function extract(value: unknown): ReadonlyMap<string, PropertyNullability> | null {
  if (
    !isPlainRecord(value) ||
    !hasOnlyKeys(value, ['type', 'properties', 'required']) ||
    value.type !== 'object' ||
    !isPlainRecord(value.properties)
  )
    return null;
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    const required = new Set<string>();
    for (const name of value.required) {
      if (
        typeof name !== 'string' ||
        !PROPERTY_NAME_PATTERN.test(name) ||
        required.has(name) ||
        !Object.hasOwn(value.properties, name)
      )
        return null;
      required.add(name);
    }
  }
  const properties = new Map<string, PropertyNullability>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    if (!PROPERTY_NAME_PATTERN.test(name)) return null;
    const parsed = parseProperty(value.properties[name]);
    if (!parsed) return null;
    properties.set(name, parsed);
  }
  return properties;
}

function inconclusive(): ModelOutputNullabilityResult {
  return {
    validatorVersion: MODEL_OUTPUT_NULLABILITY_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares null acceptance for properties present in both decoded object schemas. */
export function compareModelOutputNullability(
  before: unknown,
  after: unknown,
): ModelOutputNullabilityResult {
  bound(before);
  bound(after);
  const oldProperties = extract(before);
  const newProperties = extract(after);
  if (!oldProperties || !newProperties) return inconclusive();
  const diagnostics: ModelOutputNullabilityDiagnostic[] = [];
  for (const [property, oldNullability] of oldProperties) {
    const newNullability = newProperties.get(property);
    if (!newNullability || newNullability === oldNullability) continue;
    diagnostics.push({
      code: newNullability === 'nullable' ? 'became-nullable' : 'became-non-nullable',
      property,
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    validatorVersion: MODEL_OUTPUT_NULLABILITY_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
