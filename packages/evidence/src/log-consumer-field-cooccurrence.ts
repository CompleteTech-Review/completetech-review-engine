/** Offline check that explicit consumer field combinations coexist in a log event variant. */
import type { LogFieldContract } from './structured-log-contract.js';

export const LOG_CONSUMER_FIELD_COOCCURRENCE_VERSION = '1.0.0';

export interface LogConsumerVariantInventory {
  readonly complete: boolean;
  readonly contract: {
    readonly version: string;
    readonly events: readonly {
      readonly name: string;
      readonly variants: readonly {
        readonly id: string;
        readonly fields: readonly LogFieldContract[];
      }[];
    }[];
  };
}

export interface LogConsumerFieldCombination {
  readonly event: string;
  /** Every field in this set must be guaranteed together in one event variant. */
  readonly fields: readonly string[];
}

export interface LogConsumerFieldCooccurrenceConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly combinations: readonly LogConsumerFieldCombination[];
}

export interface LogConsumerFieldCooccurrenceInput {
  readonly before: LogConsumerVariantInventory;
  readonly after: LogConsumerVariantInventory;
  readonly consumers: readonly LogConsumerFieldCooccurrenceConsumer[];
}

export type LogConsumerFieldCooccurrenceDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'missing-combination';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly fields: readonly string[];
      readonly state: 'existing-mismatch' | 'newly-incompatible';
    };

export interface LogConsumerFieldCooccurrenceResult {
  readonly validatorVersion: typeof LOG_CONSUMER_FIELD_COOCCURRENCE_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogConsumerFieldCooccurrenceDiagnostic[];
}

const EVENT_LIMIT = 1_000;
const FIELD_LIMIT = 10_000;
const VARIANT_LIMIT = 10_000;
const CONSUMER_LIMIT = 1_000;
const COMBINATION_LIMIT = 10_000;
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
  readonly events: Map<string, readonly Map<string, LogFieldContract>[]>;
};

function validateInventory(inventory: LogConsumerVariantInventory): ValidInventory {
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

  const events = new Map<string, readonly Map<string, LogFieldContract>[]>();
  let fieldCount = 0;
  let variantCount = 0;
  for (const event of contract.events) {
    if (
      !isPlainObject(event) ||
      typeof event.name !== 'string' ||
      !IDENTIFIER_PATTERN.test(event.name) ||
      events.has(event.name) ||
      !Array.isArray(event.variants) ||
      event.variants.length === 0
    )
      fail();
    const ids = new Set<string>();
    const variants: Map<string, LogFieldContract>[] = [];
    for (const variant of event.variants) {
      if (
        ++variantCount > VARIANT_LIMIT ||
        !isPlainObject(variant) ||
        typeof variant.id !== 'string' ||
        !IDENTIFIER_PATTERN.test(variant.id) ||
        ids.has(variant.id) ||
        !Array.isArray(variant.fields)
      )
        fail();
      ids.add(variant.id);
      const fields = new Map<string, LogFieldContract>();
      for (const field of variant.fields) {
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
        )
          fail();
        fields.set(field.name, {
          name: field.name,
          type: field.type as LogFieldContract['type'],
          required: field.required,
          nullable: field.nullable,
        });
      }
      variants.push(fields);
    }
    events.set(event.name, variants);
  }
  return { complete: inventory.complete, version: contract.version, events };
}

function validateConsumers(
  consumers: readonly LogConsumerFieldCooccurrenceConsumer[],
): readonly LogConsumerFieldCooccurrenceConsumer[] {
  if (!Array.isArray(consumers) || consumers.length > CONSUMER_LIMIT) fail();
  const ids = new Set<string>();
  let combinationCount = 0;
  for (const consumer of consumers) {
    if (
      !isPlainObject(consumer) ||
      typeof consumer.id !== 'string' ||
      !IDENTIFIER_PATTERN.test(consumer.id) ||
      ids.has(consumer.id) ||
      typeof consumer.schemaVersion !== 'string' ||
      !VERSION_PATTERN.test(consumer.schemaVersion) ||
      !Array.isArray(consumer.combinations)
    )
      fail();
    ids.add(consumer.id);
    const combinations = new Set<string>();
    for (const combination of consumer.combinations) {
      if (
        ++combinationCount > COMBINATION_LIMIT ||
        !isPlainObject(combination) ||
        typeof combination.event !== 'string' ||
        !IDENTIFIER_PATTERN.test(combination.event) ||
        !Array.isArray(combination.fields) ||
        combination.fields.length === 0
      )
        fail();
      const fields = new Set<string>();
      for (const field of combination.fields) {
        if (typeof field !== 'string' || !IDENTIFIER_PATTERN.test(field) || fields.has(field))
          fail();
        fields.add(field);
      }
      const key = `${combination.event}\0${[...fields].sort(compareStrings).join('\0')}`;
      if (combinations.has(key)) fail();
      combinations.add(key);
    }
  }
  return consumers;
}

function supports(inventory: ValidInventory, combination: LogConsumerFieldCombination): boolean {
  const variants = inventory.events.get(combination.event);
  return !!variants?.some((fields) =>
    combination.fields.every((name) => {
      const field = fields.get(name);
      return field?.required && !field.nullable;
    }),
  );
}

/** Compares explicit requirements against normalized variants; it does not inspect logs or infer requirements. */
export function compareLogConsumerFieldCooccurrence(
  input: LogConsumerFieldCooccurrenceInput,
): LogConsumerFieldCooccurrenceResult {
  if (!isPlainObject(input)) fail();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const consumers = validateConsumers(input.consumers);
  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOG_CONSUMER_FIELD_COOCCURRENCE_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: Extract<LogConsumerFieldCooccurrenceDiagnostic, { consumerId: string }>[] = [];
  for (const consumer of consumers) {
    for (const combination of consumer.combinations) {
      if (supports(after, combination)) continue;
      if (diagnostics.length >= DIAGNOSTIC_LIMIT) fail();
      const fields = [...combination.fields].sort(compareStrings);
      diagnostics.push({
        code: 'missing-combination',
        consumerId: consumer.id,
        schemaVersion: consumer.schemaVersion,
        event: combination.event,
        fields,
        state: supports(before, combination) ? 'newly-incompatible' : 'existing-mismatch',
      });
    }
  }
  diagnostics.sort(
    (a, b) =>
      compareStrings(a.consumerId, b.consumerId) ||
      compareStrings(a.event, b.event) ||
      compareStrings(a.fields.join('\0'), b.fields.join('\0')) ||
      compareStrings(a.code, b.code),
  );
  return {
    validatorVersion: LOG_CONSUMER_FIELD_COOCCURRENCE_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
