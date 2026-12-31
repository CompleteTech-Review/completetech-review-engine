/** Offline compatibility comparison for bounded structured log array-of-object contracts. */
export const LOG_ARRAY_ELEMENT_CONTRACTS_VERSION = '1.0.0';

export const ARRAY_ELEMENT_PATH_SEGMENT = '[]';

export type LogArrayElementPrimitive = 'string' | 'number' | 'boolean';

export type LogArrayElementInconclusiveReason =
  | 'incomplete-snapshot'
  | 'unsupported-union'
  | 'heterogeneous-tuple'
  | 'unavailable-schema'
  | 'kind-change';

export type LogArrayElementItems =
  | {
      readonly type: 'object';
      readonly properties: readonly LogArrayElementField[];
    }
  | {
      readonly type: 'array';
      readonly items: LogArrayElementItems;
    }
  | {
      readonly type: 'union' | 'tuple' | 'unavailable';
    };

export type LogArrayElementField =
  | {
      readonly name: string;
      readonly type: LogArrayElementPrimitive;
      readonly required: boolean;
    }
  | {
      readonly name: string;
      readonly type: 'object';
      readonly required: boolean;
      readonly properties: readonly LogArrayElementField[];
    }
  | {
      readonly name: string;
      readonly type: 'array';
      readonly required: boolean;
      readonly items: LogArrayElementItems;
    };

export interface LogArrayElementContract {
  readonly version: string;
  readonly events: readonly {
    readonly name: string;
    readonly fields: readonly LogArrayElementField[];
  }[];
}

export interface LogArrayElementInventory {
  readonly complete: boolean;
  readonly contract: LogArrayElementContract;
}

export interface LogArrayElementContractsInput {
  readonly before: LogArrayElementInventory;
  readonly after: LogArrayElementInventory;
}

export type LogArrayElementDiagnostic =
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-snapshot';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: Exclude<LogArrayElementInconclusiveReason, 'incomplete-snapshot'>;
      readonly event: string;
      readonly path: readonly string[];
    }
  | {
      readonly code: 'removed-required-field' | 'required-became-optional';
      readonly event: string;
      readonly path: readonly string[];
    }
  | {
      readonly code: 'changed-field-type';
      readonly event: string;
      readonly path: readonly string[];
      readonly beforeType: LogArrayElementPrimitive;
      readonly afterType: LogArrayElementPrimitive;
    };

export interface LogArrayElementContractsResult {
  readonly validatorVersion: typeof LOG_ARRAY_ELEMENT_CONTRACTS_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogArrayElementDiagnostic[];
}

const MAX_EVENTS = 1_000;
const MAX_FIELDS = 10_000;
const MAX_DEPTH = 8;
const MAX_DIAGNOSTICS = 20_000;
const VERSION_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const PRIMITIVES = new Set<string>(['string', 'number', 'boolean']);
const UNSUPPORTED_ITEM_REASONS: Record<
  'union' | 'tuple' | 'unavailable',
  Exclude<LogArrayElementInconclusiveReason, 'incomplete-snapshot'>
> = {
  union: 'unsupported-union',
  tuple: 'heterogeneous-tuple',
  unavailable: 'unavailable-schema',
};

type FieldMap = Map<string, ValidField>;

type ValidItems =
  | { readonly type: 'object'; readonly properties: FieldMap }
  | { readonly type: 'array'; readonly items: ValidItems }
  | { readonly type: 'union' | 'tuple' | 'unavailable' };

type ValidField =
  | { readonly type: LogArrayElementPrimitive; readonly required: boolean }
  | { readonly type: 'object'; readonly required: boolean; readonly properties: FieldMap }
  | { readonly type: 'array'; readonly required: boolean; readonly items: ValidItems };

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

function validateItems(value: unknown, depth: number, counter: { count: number }): ValidItems {
  if (!plainObject(value) || depth > MAX_DEPTH || typeof value.type !== 'string') invalid();
  if (value.type === 'object') {
    if (!Object.hasOwn(value, 'properties') || Object.hasOwn(value, 'items')) invalid();
    return {
      type: 'object',
      properties: validateFields(value.properties, depth + 1, counter),
    };
  }
  if (value.type === 'array') {
    if (!Object.hasOwn(value, 'items') || Object.hasOwn(value, 'properties')) invalid();
    return {
      type: 'array',
      items: validateItems(value.items, depth + 1, counter),
    };
  }
  if (value.type === 'union' || value.type === 'tuple' || value.type === 'unavailable') {
    if (Object.hasOwn(value, 'properties') || Object.hasOwn(value, 'items')) invalid();
    return { type: value.type };
  }
  invalid();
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
      if (!Object.hasOwn(field, 'properties') || Object.hasOwn(field, 'items')) invalid();
      fields.set(field.name, {
        type: 'object',
        required: field.required,
        properties: validateFields(field.properties, depth + 1, counter),
      });
    } else if (field.type === 'array') {
      if (!Object.hasOwn(field, 'items') || Object.hasOwn(field, 'properties')) invalid();
      fields.set(field.name, {
        type: 'array',
        required: field.required,
        items: validateItems(field.items, depth + 1, counter),
      });
    } else {
      if (
        !PRIMITIVES.has(field.type) ||
        Object.hasOwn(field, 'properties') ||
        Object.hasOwn(field, 'items')
      )
        invalid();
      fields.set(field.name, {
        type: field.type as LogArrayElementPrimitive,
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

function isUnsupportedItem(
  item: ValidItems,
): item is { readonly type: 'union' | 'tuple' | 'unavailable' } {
  return item.type === 'union' || item.type === 'tuple' || item.type === 'unavailable';
}

/** Compares bounded schema metadata only; it never reads or prints log payloads. */
export function compareLogArrayElementContracts(
  input: LogArrayElementContractsInput,
): LogArrayElementContractsResult {
  if (!plainObject(input)) invalid();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOG_ARRAY_ELEMENT_CONTRACTS_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive', reason: 'incomplete-snapshot' }],
    };
  }

  let status: 'complete' | 'inconclusive' = 'complete';
  const diagnostics: LogArrayElementDiagnostic[] = [];
  const push = (diagnostic: LogArrayElementDiagnostic) => {
    if (diagnostics.length >= MAX_DIAGNOSTICS) invalid();
    if (diagnostic.code === 'inconclusive') status = 'inconclusive';
    diagnostics.push(diagnostic);
  };

  const compareItems = (
    event: string,
    oldItems: ValidItems,
    newItems: ValidItems,
    path: readonly string[],
  ) => {
    const elementPath = [...path, ARRAY_ELEMENT_PATH_SEGMENT];
    if (isUnsupportedItem(oldItems)) {
      push({
        code: 'inconclusive',
        reason: UNSUPPORTED_ITEM_REASONS[oldItems.type],
        event,
        path: elementPath,
      });
      return;
    }
    if (isUnsupportedItem(newItems)) {
      push({
        code: 'inconclusive',
        reason: UNSUPPORTED_ITEM_REASONS[newItems.type],
        event,
        path: elementPath,
      });
      return;
    }
    if (oldItems.type === 'object' && newItems.type === 'object') {
      compareFields(event, oldItems.properties, newItems.properties, elementPath);
      return;
    }
    if (oldItems.type === 'array' && newItems.type === 'array') {
      compareItems(event, oldItems.items, newItems.items, elementPath);
      return;
    }
    push({ code: 'inconclusive', reason: 'kind-change', event, path: elementPath });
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
      const primitiveChange =
        PRIMITIVES.has(oldField.type) &&
        PRIMITIVES.has(newField.type) &&
        oldField.type !== newField.type;
      if (primitiveChange) {
        push({
          code: 'changed-field-type',
          event,
          path,
          beforeType: oldField.type as LogArrayElementPrimitive,
          afterType: newField.type as LogArrayElementPrimitive,
        });
      } else if (oldField.type !== newField.type) {
        push({ code: 'inconclusive', reason: 'kind-change', event, path });
      }
      if (oldField.type === 'object' && newField.type === 'object') {
        compareFields(event, oldField.properties, newField.properties, path);
      }
      if (oldField.type === 'array' && newField.type === 'array') {
        compareItems(event, oldField.items, newField.items, path);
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
    const reasonOrder = ('reason' in a ? a.reason : '').localeCompare(
      'reason' in b ? b.reason : '',
    );
    return eventOrder || pathOrder || a.code.localeCompare(b.code) || reasonOrder;
  });

  return {
    validatorVersion: LOG_ARRAY_ELEMENT_CONTRACTS_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status,
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
