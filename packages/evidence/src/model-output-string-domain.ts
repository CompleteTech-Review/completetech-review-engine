/** Bounded offline comparison of retained ModelGuard string enum domains. */
export const MODEL_OUTPUT_STRING_DOMAIN_VERSION = '1.0.0';

export type ModelOutputStringDomainDiagnostic =
  | {
      readonly code: 'empty-retained-string-domain';
      readonly property: string;
      readonly beforeFeasibleCount: number;
      readonly afterFeasibleCount: 0;
      readonly afterEnumCount: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface ModelOutputStringDomainResult {
  readonly validatorVersion: typeof MODEL_OUTPUT_STRING_DOMAIN_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly ModelOutputStringDomainDiagnostic[];
}

interface StringDomain {
  readonly minLength: number;
  readonly maxLength: number | null;
  readonly enumValues: readonly string[] | null;
}

const MAX_NODES = 20_000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1_000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const TOP_LEVEL_KEYS = ['type', 'properties', 'required'] as const;
const STRING_KEYS = ['type', 'minLength', 'maxLength', 'enum'] as const;
const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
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

function validLimit(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function extract(value: unknown): ReadonlyMap<string, StringDomain> | null {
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

  const properties = new Map<string, StringDomain>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    if (!PROPERTY_NAME_PATTERN.test(name)) return null;
    const field = value.properties[name];
    if (!isPlainRecord(field) || typeof field.type !== 'string') return null;
    if (field.type !== 'string') {
      if (
        !hasOnlyKeys(field, ['type']) ||
        !(PRIMITIVE_TYPES as readonly string[]).includes(field.type)
      )
        return null;
      continue;
    }
    if (!hasOnlyKeys(field, STRING_KEYS)) return null;
    if (
      (field.minLength !== undefined && !validLimit(field.minLength)) ||
      (field.maxLength !== undefined && !validLimit(field.maxLength))
    )
      return null;
    const minLength = (field.minLength as number | undefined) ?? 0;
    const maxLength = (field.maxLength as number | undefined) ?? null;
    if (maxLength !== null && minLength > maxLength) return null;

    let enumValues: readonly string[] | null = null;
    if (field.enum !== undefined) {
      if (!Array.isArray(field.enum) || field.enum.length === 0) return null;
      const seen = new Set<string>();
      const values: string[] = [];
      for (const item of field.enum) {
        if (typeof item !== 'string' || seen.has(item)) return null;
        seen.add(item);
        values.push(item);
      }
      enumValues = values;
    }
    properties.set(name, { minLength, maxLength, enumValues });
  }
  return properties;
}

function feasibleCount(domain: StringDomain): number {
  if (domain.enumValues === null) return 0;
  return domain.enumValues.filter((value) => {
    const length = [...value].length;
    return length >= domain.minLength && (domain.maxLength === null || length <= domain.maxLength);
  }).length;
}

function inconclusive(): ModelOutputStringDomainResult {
  return {
    validatorVersion: MODEL_OUTPUT_STRING_DOMAIN_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/** Compares retained string enum feasibility in the decoded primitive-property subset only. */
export function compareModelOutputStringDomain(
  before: unknown,
  after: unknown,
): ModelOutputStringDomainResult {
  bound(before);
  bound(after);
  const oldProperties = extract(before);
  const newProperties = extract(after);
  if (!oldProperties || !newProperties) return inconclusive();

  const diagnostics: ModelOutputStringDomainDiagnostic[] = [];
  for (const [property, oldDomain] of oldProperties) {
    const newDomain = newProperties.get(property);
    if (!newDomain || oldDomain.enumValues === null || newDomain.enumValues === null) continue;
    const beforeFeasibleCount = feasibleCount(oldDomain);
    const afterFeasibleCount = feasibleCount(newDomain);
    if (beforeFeasibleCount > 0 && afterFeasibleCount === 0) {
      diagnostics.push({
        code: 'empty-retained-string-domain',
        property,
        beforeFeasibleCount,
        afterFeasibleCount: 0,
        afterEnumCount: newDomain.enumValues.length,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return {
    validatorVersion: MODEL_OUTPUT_STRING_DOMAIN_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
