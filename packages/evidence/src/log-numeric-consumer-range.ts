/** Offline comparison of normalized numeric log ranges with reader limits. */
import type { StructuredLogContract } from './structured-log-contract.js';

export const LOG_NUMERIC_CONSUMER_RANGE_VERSION = '1.0.0';

export interface LogNumericRange {
  /** `null` means this side has no limit. */
  readonly lower: number | null;
  /** `null` means this side has no limit. */
  readonly upper: number | null;
}

export interface LogNumericProducerRange extends LogNumericRange {
  readonly event: string;
  readonly field: string;
}

export interface LogNumericInventory {
  readonly complete: boolean;
  readonly contract: StructuredLogContract;
  /** An absent event/field entry means no range observation was supplied. */
  readonly ranges: readonly LogNumericProducerRange[];
}

export interface LogNumericConsumerRange extends LogNumericRange {
  readonly event: string;
  readonly field: string;
}

export interface LogNumericConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly ranges: readonly LogNumericConsumerRange[];
}

export interface LogNumericConsumerRangeInput {
  readonly before: LogNumericInventory;
  readonly after: LogNumericInventory;
  readonly consumers: readonly LogNumericConsumer[];
}

export type LogNumericConsumerRangeDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'range-exceeds-reader';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly field: string;
      readonly state: 'existing-mismatch' | 'newly-incompatible';
      readonly producerRange: LogNumericRange;
      readonly readerRange: LogNumericRange;
    };

export interface LogNumericConsumerRangeResult {
  readonly validatorVersion: typeof LOG_NUMERIC_CONSUMER_RANGE_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogNumericConsumerRangeDiagnostic[];
}

const EVENT_LIMIT = 1_000;
const FIELD_LIMIT = 10_000;
const RANGE_LIMIT = 10_000;
const CONSUMER_LIMIT = 1_000;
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

function validateRange(value: unknown): LogNumericRange {
  if (!isPlainObject(value)) fail();
  const { lower, upper } = value;
  if (
    (lower !== null && (typeof lower !== 'number' || !Number.isFinite(lower))) ||
    (upper !== null && (typeof upper !== 'number' || !Number.isFinite(upper))) ||
    (lower !== null && upper !== null && lower > upper)
  )
    fail();
  return { lower: lower as number | null, upper: upper as number | null };
}

function identity(event: unknown, field: unknown): string {
  if (
    typeof event !== 'string' ||
    !IDENTIFIER_PATTERN.test(event) ||
    typeof field !== 'string' ||
    !IDENTIFIER_PATTERN.test(field)
  )
    fail();
  return `${event}\0${field}`;
}

interface ValidInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly numericFields: Set<string>;
  readonly ranges: Map<string, LogNumericRange>;
}

function validateInventory(inventory: LogNumericInventory): ValidInventory {
  if (!isPlainObject(inventory) || typeof inventory.complete !== 'boolean') fail();
  const contract = inventory.contract;
  if (
    !isPlainObject(contract) ||
    typeof contract.version !== 'string' ||
    !VERSION_PATTERN.test(contract.version) ||
    !Array.isArray(contract.events) ||
    contract.events.length > EVENT_LIMIT ||
    !Array.isArray(inventory.ranges) ||
    inventory.ranges.length > RANGE_LIMIT
  )
    fail();

  const eventFields = new Map<string, Set<string>>();
  const numericFields = new Set<string>();
  let fieldCount = 0;
  for (const event of contract.events) {
    if (
      !isPlainObject(event) ||
      typeof event.name !== 'string' ||
      !IDENTIFIER_PATTERN.test(event.name) ||
      eventFields.has(event.name) ||
      !Array.isArray(event.fields)
    )
      fail();
    const fields = new Set<string>();
    for (const field of event.fields) {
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
      fields.add(field.name);
      if (field.type === 'number') numericFields.add(identity(event.name, field.name));
    }
    eventFields.set(event.name, fields);
  }

  const ranges = new Map<string, LogNumericRange>();
  for (const entry of inventory.ranges) {
    if (!isPlainObject(entry)) fail();
    const key = identity(entry.event, entry.field);
    if (ranges.has(key) || !numericFields.has(key)) fail();
    ranges.set(key, validateRange(entry));
  }
  return { complete: inventory.complete, version: contract.version, numericFields, ranges };
}

function validateConsumers(
  consumers: readonly LogNumericConsumer[],
): readonly LogNumericConsumer[] {
  if (!Array.isArray(consumers) || consumers.length > CONSUMER_LIMIT) fail();
  const ids = new Set<string>();
  let rangeCount = 0;
  for (const consumer of consumers) {
    if (
      !isPlainObject(consumer) ||
      typeof consumer.id !== 'string' ||
      !IDENTIFIER_PATTERN.test(consumer.id) ||
      ids.has(consumer.id) ||
      typeof consumer.schemaVersion !== 'string' ||
      !VERSION_PATTERN.test(consumer.schemaVersion) ||
      !Array.isArray(consumer.ranges)
    )
      fail();
    ids.add(consumer.id);
    const keys = new Set<string>();
    for (const range of consumer.ranges) {
      if (++rangeCount > RANGE_LIMIT || !isPlainObject(range)) fail();
      const key = identity(range.event, range.field);
      if (keys.has(key)) fail();
      keys.add(key);
      validateRange(range);
    }
  }
  return consumers;
}

function exceedsReader(producer: LogNumericRange, reader: LogNumericRange): boolean {
  return (
    (reader.lower !== null && (producer.lower === null || producer.lower < reader.lower)) ||
    (reader.upper !== null && (producer.upper === null || producer.upper > reader.upper))
  );
}

/** Compares explicit normalized numeric guarantees without inspecting log samples. */
export function compareLogNumericConsumerRanges(
  input: LogNumericConsumerRangeInput,
): LogNumericConsumerRangeResult {
  if (!isPlainObject(input)) fail();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const consumers = validateConsumers(input.consumers);

  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOG_NUMERIC_CONSUMER_RANGE_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: Extract<LogNumericConsumerRangeDiagnostic, { consumerId: string }>[] = [];
  let missingObservation = false;
  for (const consumer of consumers) {
    for (const reader of consumer.ranges) {
      if (reader.lower === null && reader.upper === null) continue;
      const key = identity(reader.event, reader.field);
      const beforeRange = before.ranges.get(key);
      const afterRange = after.ranges.get(key);
      if (!after.numericFields.has(key)) continue;
      if (!beforeRange || !afterRange) {
        missingObservation = true;
        continue;
      }
      if (!exceedsReader(afterRange, reader)) continue;
      if (diagnostics.length >= DIAGNOSTIC_LIMIT) fail();
      diagnostics.push({
        code: 'range-exceeds-reader',
        consumerId: consumer.id,
        schemaVersion: consumer.schemaVersion,
        event: reader.event,
        field: reader.field,
        state: exceedsReader(beforeRange, reader) ? 'existing-mismatch' : 'newly-incompatible',
        producerRange: afterRange,
        readerRange: { lower: reader.lower, upper: reader.upper },
      });
    }
  }
  if (missingObservation) {
    return {
      validatorVersion: LOG_NUMERIC_CONSUMER_RANGE_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }
  diagnostics.sort(
    (a, b) =>
      compareStrings(a.consumerId, b.consumerId) ||
      compareStrings(a.event, b.event) ||
      compareStrings(a.field, b.field),
  );
  return {
    validatorVersion: LOG_NUMERIC_CONSUMER_RANGE_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
