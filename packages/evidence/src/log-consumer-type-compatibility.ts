/** Offline comparison of explicit accepted primitive types and versioned log contracts. */
import type { LogFieldContract, StructuredLogContract } from './structured-log-contract.js';

export const LOG_CONSUMER_TYPE_COMPATIBILITY_VERSION = '1.0.0';

export type LogConsumerType = LogFieldContract['type'];

export interface LogTypeConsumerRequirement {
  readonly event: string;
  readonly field: string;
  readonly acceptedTypes: readonly LogConsumerType[];
}

export interface LogTypeConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly requirements: readonly LogTypeConsumerRequirement[];
}

export interface LogConsumerTypeCompatibilityInput {
  readonly before: { readonly complete: boolean; readonly contract: StructuredLogContract };
  readonly after: { readonly complete: boolean; readonly contract: StructuredLogContract };
  readonly consumers: readonly LogTypeConsumer[];
}

export type LogConsumerTypeCompatibilityDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'unsupported-type';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly field: string;
      readonly beforeType: LogConsumerType;
      readonly afterType: LogConsumerType;
      readonly state: 'existing-mismatch' | 'newly-incompatible';
    };

export interface LogConsumerTypeCompatibilityResult {
  readonly validatorVersion: typeof LOG_CONSUMER_TYPE_COMPATIBILITY_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogConsumerTypeCompatibilityDiagnostic[];
}

const EVENT_LIMIT = 1_000;
const FIELD_LIMIT = 10_000;
const CONSUMER_LIMIT = 1_000;
const REQUIREMENT_LIMIT = 10_000;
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

type ValidInventory = {
  readonly complete: boolean;
  readonly version: string;
  readonly events: Map<string, Map<string, LogConsumerType>>;
};

function validateInventory(inventory: LogConsumerTypeCompatibilityInput['before']): ValidInventory {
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
  const events = new Map<string, Map<string, LogConsumerType>>();
  let fieldCount = 0;
  for (const definition of contract.events) {
    if (
      !isPlainObject(definition) ||
      typeof definition.name !== 'string' ||
      !IDENTIFIER_PATTERN.test(definition.name) ||
      events.has(definition.name) ||
      !Array.isArray(definition.fields)
    )
      fail();
    const fields = new Map<string, LogConsumerType>();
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
      fields.set(field.name, field.type as LogConsumerType);
    }
    events.set(definition.name, fields);
  }
  return { complete: inventory.complete, version: contract.version, events };
}

function validateConsumers(consumers: readonly LogTypeConsumer[]): void {
  if (!Array.isArray(consumers) || consumers.length > CONSUMER_LIMIT) fail();
  const ids = new Set<string>();
  let requirementCount = 0;
  for (const consumer of consumers) {
    if (
      !isPlainObject(consumer) ||
      typeof consumer.id !== 'string' ||
      !IDENTIFIER_PATTERN.test(consumer.id) ||
      ids.has(consumer.id) ||
      typeof consumer.schemaVersion !== 'string' ||
      !VERSION_PATTERN.test(consumer.schemaVersion) ||
      !Array.isArray(consumer.requirements)
    )
      fail();
    ids.add(consumer.id);
    const requirements = new Set<string>();
    for (const requirement of consumer.requirements) {
      if (
        ++requirementCount > REQUIREMENT_LIMIT ||
        !isPlainObject(requirement) ||
        typeof requirement.event !== 'string' ||
        !IDENTIFIER_PATTERN.test(requirement.event) ||
        typeof requirement.field !== 'string' ||
        !IDENTIFIER_PATTERN.test(requirement.field) ||
        !Array.isArray(requirement.acceptedTypes) ||
        requirement.acceptedTypes.length === 0 ||
        requirement.acceptedTypes.length > TYPES.size
      )
        fail();
      const key = `${requirement.event}\0${requirement.field}`;
      if (requirements.has(key)) fail();
      requirements.add(key);
      const accepted = new Set<string>();
      for (const type of requirement.acceptedTypes) {
        if (typeof type !== 'string' || !TYPES.has(type) || accepted.has(type)) fail();
        accepted.add(type);
      }
    }
  }
}

/** Compares declared field types only; presence and nullability remain the existing helper's scope. */
export function compareLogConsumerTypeCompatibility(
  input: LogConsumerTypeCompatibilityInput,
): LogConsumerTypeCompatibilityResult {
  if (!isPlainObject(input)) fail();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  validateConsumers(input.consumers);
  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOG_CONSUMER_TYPE_COMPATIBILITY_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }
  const diagnostics: Extract<LogConsumerTypeCompatibilityDiagnostic, { consumerId: string }>[] = [];
  for (const consumer of input.consumers) {
    for (const requirement of consumer.requirements) {
      const beforeType = before.events.get(requirement.event)?.get(requirement.field);
      const afterType = after.events.get(requirement.event)?.get(requirement.field);
      if (
        beforeType === undefined ||
        afterType === undefined ||
        requirement.acceptedTypes.includes(afterType)
      )
        continue;
      if (diagnostics.length >= DIAGNOSTIC_LIMIT) fail();
      diagnostics.push({
        code: 'unsupported-type',
        consumerId: consumer.id,
        schemaVersion: consumer.schemaVersion,
        event: requirement.event,
        field: requirement.field,
        beforeType,
        afterType,
        state: requirement.acceptedTypes.includes(beforeType)
          ? 'newly-incompatible'
          : 'existing-mismatch',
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
    validatorVersion: LOG_CONSUMER_TYPE_COMPATIBILITY_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
