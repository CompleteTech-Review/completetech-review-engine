/** Pure offline comparison of two caller-normalized StructuredLogContract inventories. */
import type { LogFieldContract, StructuredLogContract } from './structured-log-contract.js';

export const STRUCTURED_LOG_SCHEMA_DELTA_VERSION = '1.0.0';

export interface StructuredLogContractInventory {
  readonly complete: boolean;
  readonly contract: StructuredLogContract;
}

export interface StructuredLogSchemaDeltaInput {
  readonly before: StructuredLogContractInventory;
  readonly after: StructuredLogContractInventory;
}

export type StructuredLogSchemaDeltaCode =
  | 'removed-event'
  | 'removed-required-field'
  | 'required-became-optional'
  | 'required-became-nullable'
  | 'changed-field-type'
  | 'inconclusive';

export type StructuredLogSchemaDeltaDiagnostic =
  | {
      readonly code: 'inconclusive';
    }
  | {
      readonly code: 'removed-event';
      readonly event: string;
    }
  | {
      readonly code:
        'removed-required-field' | 'required-became-optional' | 'required-became-nullable';
      readonly event: string;
      readonly field: string;
    }
  | {
      readonly code: 'changed-field-type';
      readonly event: string;
      readonly field: string;
      readonly beforeType: LogFieldContract['type'];
      readonly afterType: LogFieldContract['type'];
    };

export interface StructuredLogSchemaDeltaResult {
  readonly validatorVersion: typeof STRUCTURED_LOG_SCHEMA_DELTA_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly StructuredLogSchemaDeltaDiagnostic[];
}

const LIMIT_EVENTS = 1_000;
const LIMIT_FIELDS = 10_000;
const DIAGNOSTIC_LIMIT = 20_000;
const VERSION_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const PRIMITIVE_TYPES = new Set<string>(['string', 'number', 'boolean']);

function fail(): never {
  throw new Error('invalid input');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateInventory(inventory: StructuredLogContractInventory): {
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
    contract.events.length > LIMIT_EVENTS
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
      if (++fieldCount > LIMIT_FIELDS) fail();
      if (
        !isPlainObject(field) ||
        typeof field.name !== 'string' ||
        !IDENTIFIER_PATTERN.test(field.name) ||
        fields.has(field.name) ||
        typeof field.type !== 'string' ||
        !PRIMITIVE_TYPES.has(field.type) ||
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

  return {
    complete: inventory.complete,
    version: contract.version,
    events,
  };
}

/**
 * Compares two caller-normalized StructuredLogContract inventories offline.
 * Does not inspect log values, send telemetry, run external tools, or infer outages.
 */
export function compareStructuredLogContracts(
  input: StructuredLogSchemaDeltaInput,
): StructuredLogSchemaDeltaResult {
  if (!isPlainObject(input)) fail();

  // Validate both inventories before checking completeness so malformed contracts always fail.
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);

  if (!before.complete || !after.complete) {
    return {
      validatorVersion: STRUCTURED_LOG_SCHEMA_DELTA_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: StructuredLogSchemaDeltaDiagnostic[] = [];
  const push = (diagnostic: StructuredLogSchemaDeltaDiagnostic) => {
    if (diagnostics.length >= DIAGNOSTIC_LIMIT) fail();
    diagnostics.push(diagnostic);
  };

  for (const [eventName, beforeFields] of before.events) {
    const afterFields = after.events.get(eventName);
    if (!afterFields) {
      push({ code: 'removed-event', event: eventName });
      continue;
    }

    for (const [fieldName, beforeField] of beforeFields) {
      const afterField = afterFields.get(fieldName);
      if (!afterField) {
        if (beforeField.required) {
          push({ code: 'removed-required-field', event: eventName, field: fieldName });
        }
        continue;
      }

      if (beforeField.required && !afterField.required) {
        push({ code: 'required-became-optional', event: eventName, field: fieldName });
      }
      if (beforeField.required && !beforeField.nullable && afterField.nullable) {
        push({ code: 'required-became-nullable', event: eventName, field: fieldName });
      }
      if (beforeField.type !== afterField.type) {
        push({
          code: 'changed-field-type',
          event: eventName,
          field: fieldName,
          beforeType: beforeField.type,
          afterType: afterField.type,
        });
      }
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareStrings('event' in a ? a.event : '', 'event' in b ? b.event : '') ||
      compareStrings('field' in a ? a.field : '', 'field' in b ? b.field : '') ||
      compareStrings(a.code, b.code),
  );

  return {
    validatorVersion: STRUCTURED_LOG_SCHEMA_DELTA_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
