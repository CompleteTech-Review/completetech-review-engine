/** Offline comparison of caller-normalized structured log field declarations. */
export const LOG_FIELD_CARDINALITY_VERSION = '1.0.0';

export type LogFieldElementType = 'string' | 'number' | 'boolean';
export type LogFieldCardinality = 'single' | 'repeated';

export interface LogFieldCardinalityContract {
  readonly version: string;
  readonly events: readonly {
    readonly name: string;
    readonly fields: readonly {
      readonly name: string;
      readonly cardinality: LogFieldCardinality;
      readonly elementType: LogFieldElementType;
      readonly required: boolean;
      readonly nullable: boolean;
    }[];
  }[];
}

export interface LogFieldCardinalityInventory {
  readonly status: 'complete' | 'incomplete' | 'conflicting';
  readonly contract: LogFieldCardinalityContract;
}

export interface LogFieldCardinalityInput {
  readonly before: LogFieldCardinalityInventory;
  readonly after: LogFieldCardinalityInventory;
}

export type LogFieldCardinalityDiagnostic =
  | {
      readonly code: 'inconclusive';
      readonly side: 'before' | 'after';
      readonly reason: 'incomplete' | 'conflicting';
    }
  | {
      readonly code: 'changed-cardinality';
      readonly event: string;
      readonly field: string;
      readonly beforeCardinality: LogFieldCardinality;
      readonly afterCardinality: LogFieldCardinality;
    }
  | {
      readonly code: 'changed-element-type';
      readonly event: string;
      readonly field: string;
      readonly beforeType: LogFieldElementType;
      readonly afterType: LogFieldElementType;
    };

export interface LogFieldCardinalityResult {
  readonly validatorVersion: typeof LOG_FIELD_CARDINALITY_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogFieldCardinalityDiagnostic[];
}

const MAX_EVENTS = 1_000;
const MAX_FIELDS = 10_000;
const MAX_DIAGNOSTICS = 20_000;
const VERSION_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const CARDINALITIES = new Set<string>(['single', 'repeated']);
const TYPES = new Set<string>(['string', 'number', 'boolean']);

function invalid(): never {
  throw new Error('invalid input');
}

function plain(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalize(inventory: LogFieldCardinalityInventory) {
  if (
    !plain(inventory) ||
    !['complete', 'incomplete', 'conflicting'].includes(String(inventory.status))
  )
    invalid();
  const contract = inventory.contract;
  if (
    !plain(contract) ||
    typeof contract.version !== 'string' ||
    !VERSION_RE.test(contract.version) ||
    !Array.isArray(contract.events) ||
    contract.events.length > MAX_EVENTS
  )
    invalid();

  const events = new Map<
    string,
    Map<string, LogFieldCardinalityContract['events'][number]['fields'][number]>
  >();
  let count = 0;
  for (const event of contract.events) {
    if (
      !plain(event) ||
      typeof event.name !== 'string' ||
      !IDENTIFIER_RE.test(event.name) ||
      events.has(event.name) ||
      !Array.isArray(event.fields)
    )
      invalid();
    const fields = new Map<
      string,
      LogFieldCardinalityContract['events'][number]['fields'][number]
    >();
    for (const field of event.fields) {
      if (
        ++count > MAX_FIELDS ||
        !plain(field) ||
        typeof field.name !== 'string' ||
        !IDENTIFIER_RE.test(field.name) ||
        fields.has(field.name) ||
        typeof field.cardinality !== 'string' ||
        !CARDINALITIES.has(field.cardinality) ||
        typeof field.elementType !== 'string' ||
        !TYPES.has(field.elementType) ||
        typeof field.required !== 'boolean' ||
        typeof field.nullable !== 'boolean'
      )
        invalid();
      fields.set(field.name, {
        name: field.name,
        cardinality: field.cardinality as LogFieldCardinality,
        elementType: field.elementType as LogFieldElementType,
        required: field.required,
        nullable: field.nullable,
      });
    }
    events.set(event.name, fields);
  }
  return { status: inventory.status, version: contract.version, events };
}

/** Compares exact event and field identities; never reads log values or executes tools. */
export function compareLogFieldCardinality(
  input: LogFieldCardinalityInput,
): LogFieldCardinalityResult {
  if (!plain(input)) invalid();
  const before = normalize(input.before);
  const after = normalize(input.after);
  const unresolved = [
    ['before', before],
    ['after', after],
  ] as const;
  const unresolvedDiagnostics: LogFieldCardinalityDiagnostic[] = [];
  for (const [side, inventory] of unresolved) {
    if (inventory.status !== 'complete') {
      unresolvedDiagnostics.push({ code: 'inconclusive', side, reason: inventory.status });
    }
  }
  if (unresolvedDiagnostics.length > 0) {
    return {
      validatorVersion: LOG_FIELD_CARDINALITY_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: unresolvedDiagnostics,
    };
  }

  const diagnostics: LogFieldCardinalityDiagnostic[] = [];
  for (const [eventName, beforeFields] of before.events) {
    const afterFields = after.events.get(eventName);
    if (!afterFields) continue;
    for (const [fieldName, oldField] of beforeFields) {
      const newField = afterFields.get(fieldName);
      if (!newField) continue;
      if (oldField.cardinality !== newField.cardinality) {
        diagnostics.push({
          code: 'changed-cardinality',
          event: eventName,
          field: fieldName,
          beforeCardinality: oldField.cardinality,
          afterCardinality: newField.cardinality,
        });
      }
      if (oldField.elementType !== newField.elementType) {
        diagnostics.push({
          code: 'changed-element-type',
          event: eventName,
          field: fieldName,
          beforeType: oldField.elementType,
          afterType: newField.elementType,
        });
      }
      if (diagnostics.length > MAX_DIAGNOSTICS) invalid();
    }
  }
  diagnostics.sort(
    (a, b) =>
      compare('event' in a ? a.event : '', 'event' in b ? b.event : '') ||
      compare('field' in a ? a.field : '', 'field' in b ? b.field : '') ||
      compare(a.code, b.code),
  );
  return {
    validatorVersion: LOG_FIELD_CARDINALITY_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
