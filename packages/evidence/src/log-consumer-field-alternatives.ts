/** Offline comparison of consumer-declared structured log field alternatives. */
import type { LogFieldContract, StructuredLogContract } from './structured-log-contract.js';

export const LOG_CONSUMER_FIELD_ALTERNATIVES_VERSION = '1.0.0';

export interface LogConsumerFieldAlternativeInventory {
  readonly complete: boolean;
  readonly contract: StructuredLogContract;
}

export interface LogConsumerFieldAlternative {
  readonly field: string;
  readonly type: LogFieldContract['type'];
  /** When true, the accepted field must be non-nullable. */
  readonly requiresNonNull: boolean;
}

export interface LogConsumerFieldAlternativeGroup {
  readonly id: string;
  readonly event: string;
  readonly alternatives: readonly LogConsumerFieldAlternative[];
}

export interface LogConsumerFieldAlternativeConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly groups: readonly LogConsumerFieldAlternativeGroup[];
}

export interface LogConsumerFieldAlternativesInput {
  readonly before: LogConsumerFieldAlternativeInventory;
  readonly after: LogConsumerFieldAlternativeInventory;
  readonly consumers: readonly LogConsumerFieldAlternativeConsumer[];
}

export type LogConsumerFieldAlternativesDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'missing-event' | 'no-accepted-field';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly groupId: string;
      readonly event: string;
      readonly state: 'existing-mismatch' | 'newly-incompatible';
    };

export interface LogConsumerFieldAlternativesResult {
  readonly validatorVersion: typeof LOG_CONSUMER_FIELD_ALTERNATIVES_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogConsumerFieldAlternativesDiagnostic[];
}

const EVENT_LIMIT = 1_000;
const FIELD_LIMIT = 10_000;
const CONSUMER_LIMIT = 1_000;
const GROUP_LIMIT = 10_000;
const ALTERNATIVE_LIMIT = 10_000;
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
  readonly events: Map<string, Map<string, LogFieldContract>>;
};

function validateInventory(inventory: LogConsumerFieldAlternativeInventory): ValidInventory {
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

  const events = new Map<string, Map<string, LogFieldContract>>();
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
      )
        fail();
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

function validateConsumers(consumers: readonly LogConsumerFieldAlternativeConsumer[]): void {
  if (!Array.isArray(consumers) || consumers.length > CONSUMER_LIMIT) fail();
  const ids = new Set<string>();
  let groupCount = 0;
  let alternativeCount = 0;
  for (const consumer of consumers) {
    if (
      !isPlainObject(consumer) ||
      typeof consumer.id !== 'string' ||
      !IDENTIFIER_PATTERN.test(consumer.id) ||
      ids.has(consumer.id) ||
      typeof consumer.schemaVersion !== 'string' ||
      !VERSION_PATTERN.test(consumer.schemaVersion) ||
      !Array.isArray(consumer.groups)
    )
      fail();
    ids.add(consumer.id);
    const groupIds = new Set<string>();
    for (const group of consumer.groups) {
      if (
        ++groupCount > GROUP_LIMIT ||
        !isPlainObject(group) ||
        typeof group.id !== 'string' ||
        !IDENTIFIER_PATTERN.test(group.id) ||
        groupIds.has(group.id) ||
        typeof group.event !== 'string' ||
        !IDENTIFIER_PATTERN.test(group.event) ||
        !Array.isArray(group.alternatives) ||
        group.alternatives.length === 0
      )
        fail();
      groupIds.add(group.id);
      const fields = new Set<string>();
      for (const alternative of group.alternatives) {
        if (
          ++alternativeCount > ALTERNATIVE_LIMIT ||
          !isPlainObject(alternative) ||
          typeof alternative.field !== 'string' ||
          !IDENTIFIER_PATTERN.test(alternative.field) ||
          fields.has(alternative.field) ||
          typeof alternative.type !== 'string' ||
          !TYPES.has(alternative.type) ||
          typeof alternative.requiresNonNull !== 'boolean'
        )
          fail();
        fields.add(alternative.field);
      }
    }
  }
}

function groupProblem(
  inventory: ValidInventory,
  group: LogConsumerFieldAlternativeGroup,
): 'missing-event' | 'no-accepted-field' | undefined {
  const fields = inventory.events.get(group.event);
  if (!fields) return 'missing-event';
  const accepted = group.alternatives.some((alternative) => {
    const field = fields.get(alternative.field);
    return (
      field !== undefined &&
      field.required &&
      field.type === alternative.type &&
      (!alternative.requiresNonNull || !field.nullable)
    );
  });
  return accepted ? undefined : 'no-accepted-field';
}

/** Checks explicit alternatives independently within each declared event and group. */
export function compareLogConsumerFieldAlternatives(
  input: LogConsumerFieldAlternativesInput,
): LogConsumerFieldAlternativesResult {
  if (!isPlainObject(input)) fail();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  validateConsumers(input.consumers);

  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOG_CONSUMER_FIELD_ALTERNATIVES_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: Extract<LogConsumerFieldAlternativesDiagnostic, { consumerId: string }>[] = [];
  for (const consumer of input.consumers) {
    for (const group of consumer.groups) {
      const afterProblem = groupProblem(after, group);
      if (!afterProblem) continue;
      if (diagnostics.length >= DIAGNOSTIC_LIMIT) fail();
      diagnostics.push({
        code: afterProblem,
        consumerId: consumer.id,
        schemaVersion: consumer.schemaVersion,
        groupId: group.id,
        event: group.event,
        state: groupProblem(before, group) ? 'existing-mismatch' : 'newly-incompatible',
      });
    }
  }
  diagnostics.sort(
    (a, b) =>
      compareStrings(a.consumerId, b.consumerId) ||
      compareStrings(a.event, b.event) ||
      compareStrings(a.groupId, b.groupId) ||
      compareStrings(a.code, b.code),
  );
  return {
    validatorVersion: LOG_CONSUMER_FIELD_ALTERNATIVES_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
