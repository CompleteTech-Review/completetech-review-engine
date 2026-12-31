/** Offline comparison of caller-normalized structured log object declarations. */
export const STRUCTURED_LOG_NESTED_FIELDS_VERSION = '1.0.0';

export type StructuredLogNestedPrimitive = 'string' | 'number' | 'boolean';

export interface StructuredLogNestedField {
  readonly name: string;
  readonly type: StructuredLogNestedPrimitive | 'object';
  readonly required: boolean;
  readonly properties?: readonly StructuredLogNestedField[];
}

export interface StructuredLogNestedContract {
  readonly version: string;
  readonly events: readonly {
    readonly name: string;
    readonly fields: readonly StructuredLogNestedField[];
  }[];
}

export interface StructuredLogNestedInventory {
  readonly complete: boolean;
  readonly contract: StructuredLogNestedContract;
}

export interface StructuredLogNestedFieldsInput {
  readonly before: StructuredLogNestedInventory;
  readonly after: StructuredLogNestedInventory;
}

export type StructuredLogNestedFieldsDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'removed-required-field' | 'required-became-optional';
      readonly event: string;
      readonly path: readonly string[];
    }
  | {
      readonly code: 'changed-field-type';
      readonly event: string;
      readonly path: readonly string[];
      readonly beforeType: StructuredLogNestedPrimitive;
      readonly afterType: StructuredLogNestedPrimitive;
    }
  | {
      readonly code: 'changed-container-type';
      readonly event: string;
      readonly path: readonly string[];
      readonly beforeType: StructuredLogNestedField['type'];
      readonly afterType: StructuredLogNestedField['type'];
      readonly beforeVersion: string;
      readonly afterVersion: string;
    };

export interface StructuredLogNestedFieldsResult {
  readonly validatorVersion: typeof STRUCTURED_LOG_NESTED_FIELDS_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly StructuredLogNestedFieldsDiagnostic[];
}

const MAX_EVENTS = 1_000;
const MAX_FIELDS = 10_000;
const MAX_DEPTH = 8;
const MAX_DIAGNOSTICS = 20_000;
const VERSION_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const PRIMITIVES = new Set<string>(['string', 'number', 'boolean']);

type FieldMap = Map<string, ValidField>;
interface ValidField {
  readonly type: StructuredLogNestedField['type'];
  readonly required: boolean;
  readonly properties?: FieldMap;
}
interface ValidInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly events: Map<string, FieldMap>;
}

function invalid(): never {
  throw new Error('invalid input');
}

function plainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateFields(value: unknown, depth: number, counter: { count: number }): FieldMap {
  if (!Array.isArray(value) || depth > MAX_DEPTH) invalid();
  const fields: FieldMap = new Map();
  for (const field of value) {
    if (++counter.count > MAX_FIELDS) invalid();
    if (
      !plainObject(field) ||
      typeof field.name !== 'string' ||
      !IDENTIFIER_PATTERN.test(field.name) ||
      fields.has(field.name) ||
      typeof field.required !== 'boolean' ||
      typeof field.type !== 'string'
    )
      invalid();

    if (field.type === 'object') {
      if (!Object.hasOwn(field, 'properties')) invalid();
      fields.set(field.name, {
        type: 'object',
        required: field.required,
        properties: validateFields(field.properties, depth + 1, counter),
      });
    } else {
      if (!PRIMITIVES.has(field.type) || Object.hasOwn(field, 'properties')) invalid();
      fields.set(field.name, {
        type: field.type as StructuredLogNestedPrimitive,
        required: field.required,
      });
    }
  }
  return fields;
}

function validateInventory(value: unknown): ValidInventory {
  if (!plainObject(value) || typeof value.complete !== 'boolean' || !plainObject(value.contract))
    invalid();
  const contract = value.contract;
  if (
    typeof contract.version !== 'string' ||
    !VERSION_PATTERN.test(contract.version) ||
    !Array.isArray(contract.events) ||
    contract.events.length > MAX_EVENTS
  )
    invalid();

  const events: Map<string, FieldMap> = new Map();
  const counter = { count: 0 };
  for (const event of contract.events) {
    if (
      !plainObject(event) ||
      typeof event.name !== 'string' ||
      !IDENTIFIER_PATTERN.test(event.name) ||
      events.has(event.name)
    )
      invalid();
    events.set(event.name, validateFields(event.fields, 1, counter));
  }
  return { complete: value.complete, version: contract.version, events };
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    if (a[i]! < b[i]!) return -1;
    if (a[i]! > b[i]!) return 1;
  }
  return a.length - b.length;
}

/** Compares bounded normalized declarations only; it never reads log payloads or runs tools. */
export function compareStructuredLogNestedFields(
  input: StructuredLogNestedFieldsInput,
): StructuredLogNestedFieldsResult {
  if (!plainObject(input)) invalid();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  if (!before.complete || !after.complete) {
    return {
      validatorVersion: STRUCTURED_LOG_NESTED_FIELDS_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: StructuredLogNestedFieldsDiagnostic[] = [];
  const push = (diagnostic: StructuredLogNestedFieldsDiagnostic) => {
    if (diagnostics.length >= MAX_DIAGNOSTICS) invalid();
    diagnostics.push(diagnostic);
  };
  const compareFields = (
    event: string,
    oldFields: FieldMap,
    newFields: FieldMap,
    prefix: readonly string[],
  ) => {
    for (const [name, oldField] of oldFields) {
      const path = [...prefix, name];
      const newField = newFields.get(name);
      if (!newField) {
        if (oldField.required) push({ code: 'removed-required-field', event, path });
        continue;
      }
      if (oldField.required && !newField.required) {
        push({ code: 'required-became-optional', event, path });
      }
      if ((oldField.type === 'object') !== (newField.type === 'object')) {
        push({
          code: 'changed-container-type',
          event,
          path,
          beforeType: oldField.type,
          afterType: newField.type,
          beforeVersion: before.version,
          afterVersion: after.version,
        });
        continue;
      }
      if (
        PRIMITIVES.has(oldField.type) &&
        PRIMITIVES.has(newField.type) &&
        oldField.type !== newField.type
      ) {
        push({
          code: 'changed-field-type',
          event,
          path,
          beforeType: oldField.type as StructuredLogNestedPrimitive,
          afterType: newField.type as StructuredLogNestedPrimitive,
        });
      }
      if (oldField.type === 'object' && newField.type === 'object') {
        compareFields(event, oldField.properties!, newField.properties!, path);
      }
    }
  };

  for (const [event, oldFields] of before.events) {
    const newFields = after.events.get(event);
    if (newFields) compareFields(event, oldFields, newFields, []);
  }
  diagnostics.sort((a, b) => {
    const eventOrder = ('event' in a ? a.event : '').localeCompare('event' in b ? b.event : '');
    const pathOrder = 'path' in a && 'path' in b ? comparePath(a.path, b.path) : 0;
    return eventOrder || pathOrder || a.code.localeCompare(b.code);
  });
  return {
    validatorVersion: STRUCTURED_LOG_NESTED_FIELDS_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
