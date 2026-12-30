/** Pure offline check for older structured log producers against a newer contract. */
import type { LogFieldContract, StructuredLogContract } from './structured-log-contract.js';

export const LOG_PRODUCER_COMPATIBILITY_VERSION = '1.0.0';

export interface LogProducerContractInventory {
  readonly complete: boolean;
  readonly contract: StructuredLogContract;
}

export interface LogProducerCompatibilityInput {
  readonly before: LogProducerContractInventory;
  readonly after: LogProducerContractInventory;
}

export type LogProducerCompatibilityDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code:
        'newly-required-field' | 'optional-became-required' | 'nullable-became-invalid';
      readonly event: string;
      readonly field: string;
    };

export interface LogProducerCompatibilityResult {
  readonly validatorVersion: typeof LOG_PRODUCER_COMPATIBILITY_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogProducerCompatibilityDiagnostic[];
}

const EVENT_LIMIT = 1_000;
const FIELD_LIMIT = 10_000;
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

function validateInventory(inventory: LogProducerContractInventory): {
  readonly complete: boolean;
  readonly version: string;
  readonly events: Map<string, Map<string, LogFieldContract>>;
} {
  if (!isPlainObject(inventory) || typeof inventory.complete !== 'boolean') fail();
  const contract = inventory.contract;
  if (
    !isPlainObject(contract) ||
    typeof contract.version !== 'string' ||
    !VERSION_PATTERN.test(contract.version) ||
    !Array.isArray(contract.events) ||
    contract.events.length > EVENT_LIMIT
  ) {
    fail();
  }

  const events = new Map<string, Map<string, LogFieldContract>>();
  let fieldCount = 0;
  for (const definition of contract.events) {
    if (
      !isPlainObject(definition) ||
      typeof definition.name !== 'string' ||
      !IDENTIFIER_PATTERN.test(definition.name) ||
      events.has(definition.name) ||
      !Array.isArray(definition.fields)
    ) {
      fail();
    }

    const fields = new Map<string, LogFieldContract>();
    for (const field of definition.fields) {
      if (++fieldCount > FIELD_LIMIT) fail();
      if (
        !isPlainObject(field) ||
        typeof field.name !== 'string' ||
        !IDENTIFIER_PATTERN.test(field.name) ||
        fields.has(field.name) ||
        typeof field.type !== 'string' ||
        !TYPES.has(field.type) ||
        typeof field.required !== 'boolean' ||
        typeof field.nullable !== 'boolean'
      ) {
        fail();
      }
      fields.set(field.name, {
        name: field.name,
        type: field.type as LogFieldContract['type'],
        required: field.required,
        nullable: field.nullable,
      });
    }
    events.set(definition.name, fields);
  }

  return { complete: inventory.complete, version: contract.version, events };
}

/** Compares complete, caller-normalized contract inventories without inspecting emissions. */
export function compareLogProducerCompatibility(
  input: LogProducerCompatibilityInput,
): LogProducerCompatibilityResult {
  if (!isPlainObject(input)) fail();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOG_PRODUCER_COMPATIBILITY_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: Extract<LogProducerCompatibilityDiagnostic, { readonly event: string }>[] = [];
  const emit = (
    code: Exclude<LogProducerCompatibilityDiagnostic['code'], 'inconclusive'>,
    event: string,
    field: string,
  ) => {
    if (diagnostics.length >= DIAGNOSTIC_LIMIT) fail();
    diagnostics.push({ code, event, field });
  };

  for (const [eventName, beforeFields] of before.events) {
    const afterFields = after.events.get(eventName);
    if (!afterFields) continue;
    for (const [fieldName, afterField] of afterFields) {
      const beforeField = beforeFields.get(fieldName);
      if (!beforeField) {
        if (afterField.required) emit('newly-required-field', eventName, fieldName);
        continue;
      }
      if (!beforeField.required && afterField.required) {
        emit('optional-became-required', eventName, fieldName);
      }
      if (beforeField.type === afterField.type && beforeField.nullable && !afterField.nullable) {
        emit('nullable-became-invalid', eventName, fieldName);
      }
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareStrings(a.event, b.event) ||
      compareStrings(a.field, b.field) ||
      compareStrings(a.code, b.code),
  );
  return {
    validatorVersion: LOG_PRODUCER_COMPATIBILITY_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
