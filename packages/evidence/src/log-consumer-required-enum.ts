/** Offline comparison of producer enum domains with pinned consumer equality filters. */
import type { LogFieldContract, StructuredLogContract } from './structured-log-contract.js';

export const LOG_CONSUMER_REQUIRED_ENUM_VERSION = '1.0.0';

type PrimitiveValue = string | number | boolean;

export interface LogEnumFieldContract extends LogFieldContract {
  /** Omitted means the producer domain is open; present means this is the complete finite domain. */
  readonly enum?: readonly PrimitiveValue[];
}

export interface LogEnumProducerContract extends Omit<StructuredLogContract, 'events'> {
  readonly events: readonly {
    readonly name: string;
    readonly fields: readonly LogEnumFieldContract[];
  }[];
}

export interface LogEnumProducerInventory {
  readonly complete: boolean;
  readonly contract: LogEnumProducerContract;
}

export interface LogConsumerEqualityFilter {
  readonly event: string;
  readonly field: string;
  readonly equals: PrimitiveValue;
}

export interface LogEnumConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly filters: readonly LogConsumerEqualityFilter[];
}

export interface LogConsumerRequiredEnumInput {
  readonly before: LogEnumProducerInventory;
  readonly after: LogEnumProducerInventory;
  readonly consumers: readonly LogEnumConsumer[];
}

export type LogConsumerRequiredEnumDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'required-value-unreachable';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly field: string;
    };

export interface LogConsumerRequiredEnumResult {
  readonly validatorVersion: typeof LOG_CONSUMER_REQUIRED_ENUM_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogConsumerRequiredEnumDiagnostic[];
}

const EVENT_LIMIT = 1_000;
const FIELD_LIMIT = 10_000;
const ENUM_VALUE_LIMIT = 10_000;
const CONSUMER_LIMIT = 1_000;
const FILTER_LIMIT = 10_000;
const DIAGNOSTIC_LIMIT = 20_000;
const VERSION_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const TYPES = new Set<string>(['string', 'number', 'boolean']);

function fail(): never {
  throw new Error('invalid input');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isValue(value: unknown): value is PrimitiveValue {
  return (
    (typeof value === 'string' && value.length <= 100_000) ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function valueKey(value: PrimitiveValue): string {
  return `${typeof value}:${String(value)}`;
}

type ValidField = LogEnumFieldContract & { readonly enum?: readonly PrimitiveValue[] };
type ValidInventory = {
  readonly complete: boolean;
  readonly version: string;
  readonly events: Map<string, Map<string, ValidField>>;
};

function validateInventory(inventory: LogEnumProducerInventory): ValidInventory {
  if (!isPlainObject(inventory) || typeof inventory.complete !== 'boolean') fail();
  const contract = inventory.contract;
  if (
    !isPlainObject(contract) ||
    typeof contract.version !== 'string' ||
    !VERSION_PATTERN.test(contract.version) ||
    !Array.isArray(contract.events) ||
    contract.events.length > EVENT_LIMIT
  )
    fail();
  const events = new Map<string, Map<string, ValidField>>();
  let fieldCount = 0;
  let enumValueCount = 0;
  for (const definition of contract.events) {
    if (
      !isPlainObject(definition) ||
      typeof definition.name !== 'string' ||
      !IDENTIFIER_PATTERN.test(definition.name) ||
      events.has(definition.name) ||
      !Array.isArray(definition.fields)
    )
      fail();
    const fields = new Map<string, ValidField>();
    for (const field of definition.fields) {
      if (
        ++fieldCount > FIELD_LIMIT ||
        !isPlainObject(field) ||
        typeof field.name !== 'string' ||
        !IDENTIFIER_PATTERN.test(field.name) ||
        fields.has(field.name) ||
        typeof field.type !== 'string' ||
        !TYPES.has(field.type) ||
        typeof field.required !== 'boolean' ||
        typeof field.nullable !== 'boolean'
      )
        fail();
      let enumValues: PrimitiveValue[] | undefined;
      if (Object.hasOwn(field, 'enum')) {
        if (!Array.isArray(field.enum)) fail();
        enumValues = [];
        const seen = new Set<string>();
        for (const value of field.enum) {
          if (++enumValueCount > ENUM_VALUE_LIMIT || !isValue(value) || typeof value !== field.type)
            fail();
          const key = valueKey(value);
          if (seen.has(key)) fail();
          seen.add(key);
          enumValues.push(value);
        }
      }
      fields.set(field.name, {
        name: field.name,
        type: field.type as LogFieldContract['type'],
        required: field.required,
        nullable: field.nullable,
        ...(enumValues === undefined ? {} : { enum: enumValues }),
      });
    }
    events.set(definition.name, fields);
  }
  return { complete: inventory.complete, version: contract.version, events };
}

function validateConsumers(consumers: readonly LogEnumConsumer[]): void {
  if (!Array.isArray(consumers) || consumers.length > CONSUMER_LIMIT) fail();
  const ids = new Set<string>();
  let filterCount = 0;
  for (const consumer of consumers) {
    if (
      !isPlainObject(consumer) ||
      typeof consumer.id !== 'string' ||
      !IDENTIFIER_PATTERN.test(consumer.id) ||
      ids.has(consumer.id) ||
      typeof consumer.schemaVersion !== 'string' ||
      !VERSION_PATTERN.test(consumer.schemaVersion) ||
      !Array.isArray(consumer.filters)
    )
      fail();
    ids.add(consumer.id);
    const keys = new Set<string>();
    for (const filter of consumer.filters) {
      if (
        ++filterCount > FILTER_LIMIT ||
        !isPlainObject(filter) ||
        typeof filter.event !== 'string' ||
        !IDENTIFIER_PATTERN.test(filter.event) ||
        typeof filter.field !== 'string' ||
        !IDENTIFIER_PATTERN.test(filter.field) ||
        !isValue(filter.equals)
      )
        fail();
      const key = `${filter.event}\0${filter.field}\0${valueKey(filter.equals)}`;
      if (keys.has(key)) fail();
      keys.add(key);
    }
  }
}

/** Reports a pinned equality filter made impossible by a retained producer field's closed enum. */
export function compareLogConsumerRequiredEnum(
  input: LogConsumerRequiredEnumInput,
): LogConsumerRequiredEnumResult {
  if (!isPlainObject(input)) fail();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  validateConsumers(input.consumers);
  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOG_CONSUMER_REQUIRED_ENUM_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }
  const diagnostics: Extract<LogConsumerRequiredEnumDiagnostic, { consumerId: string }>[] = [];
  for (const consumer of input.consumers) {
    for (const filter of consumer.filters) {
      const oldField = before.events.get(filter.event)?.get(filter.field);
      const newField = after.events.get(filter.event)?.get(filter.field);
      if (
        !oldField ||
        !newField ||
        oldField.type !== typeof filter.equals ||
        newField.type !== oldField.type
      )
        continue;
      if (
        !oldField.enum ||
        !oldField.enum.some((value) => valueKey(value) === valueKey(filter.equals))
      )
        continue;
      if (
        !newField.enum ||
        newField.enum.some((value) => valueKey(value) === valueKey(filter.equals))
      )
        continue;
      // Since the retained field type is unchanged, every remaining enum value stays in the accepted primitive type.
      if (diagnostics.length >= DIAGNOSTIC_LIMIT) fail();
      diagnostics.push({
        code: 'required-value-unreachable',
        consumerId: consumer.id,
        schemaVersion: consumer.schemaVersion,
        event: filter.event,
        field: filter.field,
      });
    }
  }
  diagnostics.sort(
    (a, b) =>
      compareStrings(a.consumerId, b.consumerId) ||
      compareStrings(a.event, b.event) ||
      compareStrings(a.field, b.field) ||
      compareStrings(a.code, b.code),
  );
  return {
    validatorVersion: LOG_CONSUMER_REQUIRED_ENUM_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
