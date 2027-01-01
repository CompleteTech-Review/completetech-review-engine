/** Pure offline comparison of declared units on caller-normalized numeric structured log fields. */
export const STRUCTURED_LOG_FIELD_UNITS_VERSION = '1.0.0';

export const KNOWN_LOG_FIELD_UNITS = [
  'ns',
  'us',
  'ms',
  's',
  'min',
  'h',
  'bytes',
  'kib',
  'mib',
  'gib',
  'count',
  'percent',
  'ratio',
] as const;

export type KnownLogFieldUnit = (typeof KNOWN_LOG_FIELD_UNITS)[number];
export type StructuredLogFieldType = 'string' | 'number' | 'boolean';

export interface StructuredLogUnitField {
  readonly name: string;
  readonly type: StructuredLogFieldType;
  /** Explicit unit identifier declared by the caller; never inferred from suffixes or values. */
  readonly unit?: string;
}

export interface StructuredLogUnitEvent {
  readonly name: string;
  readonly fields: readonly StructuredLogUnitField[];
}

export interface StructuredLogUnitInventory {
  readonly source: string;
  readonly version: string;
  readonly complete: boolean;
  readonly events: readonly StructuredLogUnitEvent[];
}

export interface StructuredLogFieldUnitsInput {
  readonly before: StructuredLogUnitInventory;
  readonly after: StructuredLogUnitInventory;
}

export interface StructuredLogFieldUnitChange {
  readonly code: 'field-unit-changed';
  readonly event: string;
  readonly field: string;
  readonly beforeUnit: KnownLogFieldUnit;
  readonly afterUnit: KnownLogFieldUnit;
}

export type StructuredLogFieldUnitUnresolved =
  | {
      readonly code: 'incomplete-inventory';
      readonly side: 'before' | 'after';
    }
  | {
      readonly code: 'unavailable-unit';
      readonly side: 'before' | 'after';
      readonly event: string;
      readonly field: string;
    }
  | {
      readonly code: 'unknown-unit-alias';
      readonly side: 'before' | 'after';
      readonly event: string;
      readonly field: string;
      readonly unit: string;
    }
  | {
      readonly code: 'field-type-changed';
      readonly event: string;
      readonly field: string;
      readonly beforeType: StructuredLogFieldType;
      readonly afterType: StructuredLogFieldType;
    };

export interface StructuredLogFieldUnitsResult {
  readonly comparatorVersion: typeof STRUCTURED_LOG_FIELD_UNITS_VERSION;
  readonly beforeSource: string;
  readonly afterSource: string;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly changes: readonly StructuredLogFieldUnitChange[];
  readonly unresolved: readonly StructuredLogFieldUnitUnresolved[];
}

const MAX_EVENTS = 1_000;
const MAX_FIELDS = 10_000;
const MAX_DIAGNOSTICS = 20_000;
const SOURCE_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_./:@-]{0,255}$/;
const VERSION_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const UNIT_PATTERN = /^[A-Za-z][A-Za-z0-9_/-]{0,63}$/;
const PRIMITIVE_TYPES = new Set<string>(['string', 'number', 'boolean']);
const KNOWN_UNIT_SET = new Set<string>(KNOWN_LOG_FIELD_UNITS);

interface ValidField {
  readonly type: StructuredLogFieldType;
  readonly unit?: string;
}

interface ValidInventory {
  readonly source: string;
  readonly version: string;
  readonly complete: boolean;
  readonly events: Map<string, Map<string, ValidField>>;
}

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

function validateInventory(inventory: unknown): ValidInventory {
  if (
    !isPlainObject(inventory) ||
    typeof inventory.source !== 'string' ||
    !SOURCE_PATTERN.test(inventory.source) ||
    typeof inventory.version !== 'string' ||
    !VERSION_PATTERN.test(inventory.version) ||
    typeof inventory.complete !== 'boolean' ||
    !Array.isArray(inventory.events) ||
    inventory.events.length > MAX_EVENTS
  ) {
    fail();
  }

  const events = new Map<string, Map<string, ValidField>>();
  let fieldCount = 0;

  for (const event of inventory.events) {
    if (
      !isPlainObject(event) ||
      typeof event.name !== 'string' ||
      !IDENTIFIER_PATTERN.test(event.name) ||
      events.has(event.name) ||
      !Array.isArray(event.fields)
    ) {
      fail();
    }

    const fields = new Map<string, ValidField>();
    for (const field of event.fields) {
      if (++fieldCount > MAX_FIELDS) fail();
      if (
        !isPlainObject(field) ||
        typeof field.name !== 'string' ||
        !IDENTIFIER_PATTERN.test(field.name) ||
        fields.has(field.name) ||
        typeof field.type !== 'string' ||
        !PRIMITIVE_TYPES.has(field.type)
      ) {
        fail();
      }

      const unit = field.unit;
      if (unit !== undefined) {
        if (field.type !== 'number' || typeof unit !== 'string' || !UNIT_PATTERN.test(unit)) {
          fail();
        }
      }

      fields.set(field.name, {
        type: field.type as StructuredLogFieldType,
        ...(unit !== undefined ? { unit } : {}),
      });
    }

    events.set(event.name, fields);
  }

  return {
    source: inventory.source,
    version: inventory.version,
    complete: inventory.complete,
    events,
  };
}

/**
 * Compares declared measurement units on numeric fields across two caller-normalized
 * structured log inventories. Does not ingest logs, retain payloads, convert values,
 * infer units from suffixes or values, run external tools, or export telemetry.
 */
export function compareStructuredLogFieldUnits(
  input: StructuredLogFieldUnitsInput,
): StructuredLogFieldUnitsResult {
  if (!isPlainObject(input)) fail();

  // Validate both inventories before checking completeness so malformed input always fails.
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);

  if (!before.complete || !after.complete) {
    const unresolved: StructuredLogFieldUnitUnresolved[] = [];
    if (!after.complete) unresolved.push({ code: 'incomplete-inventory', side: 'after' });
    if (!before.complete) unresolved.push({ code: 'incomplete-inventory', side: 'before' });
    return {
      comparatorVersion: STRUCTURED_LOG_FIELD_UNITS_VERSION,
      beforeSource: before.source,
      afterSource: after.source,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      changes: [],
      unresolved,
    };
  }

  const changes: StructuredLogFieldUnitChange[] = [];
  const unresolved: StructuredLogFieldUnitUnresolved[] = [];
  const checkBudget = () => {
    if (changes.length + unresolved.length >= MAX_DIAGNOSTICS) fail();
  };

  for (const [eventName, beforeFields] of before.events) {
    const afterFields = after.events.get(eventName);
    if (!afterFields) continue;

    for (const [fieldName, beforeField] of beforeFields) {
      const afterField = afterFields.get(fieldName);
      if (!afterField) continue;

      if (beforeField.type !== afterField.type) {
        if (beforeField.type === 'number' || afterField.type === 'number') {
          checkBudget();
          unresolved.push({
            code: 'field-type-changed',
            event: eventName,
            field: fieldName,
            beforeType: beforeField.type,
            afterType: afterField.type,
          });
        }
        continue;
      }

      if (beforeField.type !== 'number') continue;

      const beforeKnown = beforeField.unit !== undefined && KNOWN_UNIT_SET.has(beforeField.unit);
      const afterKnown = afterField.unit !== undefined && KNOWN_UNIT_SET.has(afterField.unit);

      if (beforeField.unit === undefined) {
        checkBudget();
        unresolved.push({
          code: 'unavailable-unit',
          side: 'before',
          event: eventName,
          field: fieldName,
        });
      } else if (!beforeKnown) {
        checkBudget();
        unresolved.push({
          code: 'unknown-unit-alias',
          side: 'before',
          event: eventName,
          field: fieldName,
          unit: beforeField.unit,
        });
      }

      if (afterField.unit === undefined) {
        checkBudget();
        unresolved.push({
          code: 'unavailable-unit',
          side: 'after',
          event: eventName,
          field: fieldName,
        });
      } else if (!afterKnown) {
        checkBudget();
        unresolved.push({
          code: 'unknown-unit-alias',
          side: 'after',
          event: eventName,
          field: fieldName,
          unit: afterField.unit,
        });
      }

      if (!beforeKnown || !afterKnown) continue;

      if (beforeField.unit !== afterField.unit) {
        checkBudget();
        changes.push({
          code: 'field-unit-changed',
          event: eventName,
          field: fieldName,
          beforeUnit: beforeField.unit as KnownLogFieldUnit,
          afterUnit: afterField.unit as KnownLogFieldUnit,
        });
      }
    }
  }

  changes.sort(
    (a, b) =>
      compareStrings(a.event, b.event) ||
      compareStrings(a.field, b.field) ||
      compareStrings(a.beforeUnit, b.beforeUnit) ||
      compareStrings(a.afterUnit, b.afterUnit),
  );

  unresolved.sort(
    (a, b) =>
      compareStrings('event' in a ? a.event : '', 'event' in b ? b.event : '') ||
      compareStrings('field' in a ? a.field : '', 'field' in b ? b.field : '') ||
      compareStrings('side' in a ? a.side : '', 'side' in b ? b.side : '') ||
      compareStrings(a.code, b.code),
  );

  return {
    comparatorVersion: STRUCTURED_LOG_FIELD_UNITS_VERSION,
    beforeSource: before.source,
    afterSource: after.source,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    changes,
    unresolved,
  };
}
