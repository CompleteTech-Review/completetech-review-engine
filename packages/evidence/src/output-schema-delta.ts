/** Narrow offline comparison of decoded ModelGuard object output schemas. */
export const OUTPUT_SCHEMA_DELTA_VERSION = '1.0.0';

const PRIMITIVE_TYPES = ['string', 'number', 'integer', 'boolean', 'null'] as const;
export type OutputSchemaPrimitiveType = (typeof PRIMITIVE_TYPES)[number];

export type OutputSchemaChangeCode =
  'removed-required-property' | 'required-became-optional' | 'changed-primitive-type';

export type OutputSchemaDiagnostic =
  | {
      readonly code: 'inconclusive';
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'removed-required-property' | 'required-became-optional';
      readonly property: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'changed-primitive-type';
      readonly property: string;
      readonly beforeType: OutputSchemaPrimitiveType;
      readonly afterType: OutputSchemaPrimitiveType;
      readonly evidenceLevel: 'model_inferred';
    };

export interface OutputSchemaDeltaResult {
  readonly validatorVersion: typeof OUTPUT_SCHEMA_DELTA_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly OutputSchemaDiagnostic[];
}

interface ExtractedObjectSchema {
  readonly properties: ReadonlyMap<string, OutputSchemaPrimitiveType>;
  readonly required: ReadonlySet<string>;
}

const MAX_NODES = 20000;
const MAX_DEPTH = 12;
const MAX_WIDTH = 1000;
const MAX_STRING_LENGTH = 512;
const PROPERTY_NAME_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const TOP_LEVEL_KEYS = ['type', 'properties', 'required'] as const;
const PROPERTY_KEYS = ['type'] as const;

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

function isPrimitiveType(value: unknown): value is OutputSchemaPrimitiveType {
  return typeof value === 'string' && (PRIMITIVE_TYPES as readonly string[]).includes(value);
}

// Traverse the full decoded graph before interpretation to bound work and refuse non-JSON data.
function bound(value: unknown): void {
  let count = 0;
  const active = new Set<object>();

  function visit(node: unknown, depth: number): void {
    if (++count > MAX_NODES || depth > MAX_DEPTH) {
      throw new Error('invalid or oversized input');
    }
    if (typeof node === 'string') {
      if (node.length > MAX_STRING_LENGTH) {
        throw new Error('invalid or oversized input');
      }
      return;
    }
    if (
      node === null ||
      typeof node === 'boolean' ||
      (typeof node === 'number' && Number.isFinite(node))
    ) {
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
    ) {
      throw new Error('invalid or oversized input');
    }
    for (const key of keys) {
      if (array && key === 'length') continue;
      if (typeof key !== 'string') throw new Error('invalid or oversized input');
      if (key.length > MAX_STRING_LENGTH) {
        throw new Error('invalid or oversized input');
      }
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

function extract(value: unknown): ExtractedObjectSchema | null {
  if (!isPlainRecord(value) || !hasOnlyKeys(value, TOP_LEVEL_KEYS)) return null;
  if (value.type !== 'object' || !isPlainRecord(value.properties)) return null;

  const properties = new Map<string, OutputSchemaPrimitiveType>();
  for (const name of Object.keys(value.properties).sort(compareStrings)) {
    if (!PROPERTY_NAME_PATTERN.test(name)) return null;
    const field = value.properties[name];
    if (!isPlainRecord(field) || !hasOnlyKeys(field, PROPERTY_KEYS)) return null;
    if (!isPrimitiveType(field.type)) return null;
    properties.set(name, field.type);
  }

  const required = new Set<string>();
  if (value.required !== undefined) {
    if (!Array.isArray(value.required)) return null;
    for (const name of value.required) {
      if (typeof name !== 'string' || !PROPERTY_NAME_PATTERN.test(name)) return null;
      if (!properties.has(name) || required.has(name)) return null;
      required.add(name);
    }
  }

  return { properties, required };
}

function inconclusive(): OutputSchemaDeltaResult {
  return {
    validatorVersion: OUTPUT_SCHEMA_DELTA_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

/**
 * Compares two decoded object schemas in the declared primitive-property subset.
 * Evidence stays model_inferred and does not establish runtime validation or full compatibility.
 */
export function compareOutputSchemas(before: unknown, after: unknown): OutputSchemaDeltaResult {
  bound(before);
  bound(after);

  const oldSchema = extract(before);
  const newSchema = extract(after);
  if (!oldSchema || !newSchema) {
    return inconclusive();
  }

  const diagnostics: OutputSchemaDiagnostic[] = [];
  for (const [property, beforeType] of oldSchema.properties) {
    const wasRequired = oldSchema.required.has(property);
    const afterType = newSchema.properties.get(property);

    if (afterType === undefined) {
      if (wasRequired) {
        diagnostics.push({
          code: 'removed-required-property',
          property,
          evidenceLevel: 'model_inferred',
        });
      }
      continue;
    }

    if (wasRequired && !newSchema.required.has(property)) {
      diagnostics.push({
        code: 'required-became-optional',
        property,
        evidenceLevel: 'model_inferred',
      });
    }

    if (beforeType !== afterType) {
      diagnostics.push({
        code: 'changed-primitive-type',
        property,
        beforeType,
        afterType,
        evidenceLevel: 'model_inferred',
      });
    }
  }

  return {
    validatorVersion: OUTPUT_SCHEMA_DELTA_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
