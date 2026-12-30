/** Offline comparison of explicit consumer requirements with versioned log contracts. */
import type { LogFieldContract, StructuredLogContract } from './structured-log-contract.js';

export const LOG_CONSUMER_CONTRACTS_VERSION = '1.0.0';

export interface LogConsumerInventory {
  readonly complete: boolean;
  readonly contract: StructuredLogContract;
}

export interface LogConsumerRequirement {
  readonly event: string;
  readonly field: string;
  /** The consumer requires this field to be present with a non-null value. */
  readonly requiresNonNull: boolean;
}

export interface LogConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly requirements: readonly LogConsumerRequirement[];
}

export interface LogConsumerContractsInput {
  readonly before: LogConsumerInventory;
  readonly after: LogConsumerInventory;
  readonly consumers: readonly LogConsumer[];
}

export type LogConsumerContractsDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'missing-event' | 'missing-field' | 'not-guaranteed';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly field: string;
      readonly state: 'existing-mismatch' | 'newly-incompatible';
    };

export interface LogConsumerContractsResult {
  readonly validatorVersion: typeof LOG_CONSUMER_CONTRACTS_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogConsumerContractsDiagnostic[];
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
  readonly events: Map<string, Map<string, LogFieldContract>>;
};

function validateInventory(inventory: LogConsumerInventory): ValidInventory {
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

function validateConsumers(consumers: readonly LogConsumer[]): readonly LogConsumer[] {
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
      if (++requirementCount > REQUIREMENT_LIMIT) fail();
      if (
        !isPlainObject(requirement) ||
        typeof requirement.event !== 'string' ||
        !IDENTIFIER_PATTERN.test(requirement.event) ||
        typeof requirement.field !== 'string' ||
        !IDENTIFIER_PATTERN.test(requirement.field) ||
        typeof requirement.requiresNonNull !== 'boolean'
      )
        fail();
      const key = `${requirement.event}\0${requirement.field}`;
      if (requirements.has(key)) fail();
      requirements.add(key);
    }
  }
  return consumers;
}

function incompatibility(
  inventory: ValidInventory,
  requirement: LogConsumerRequirement,
): 'missing-event' | 'missing-field' | 'not-guaranteed' | undefined {
  if (!requirement.requiresNonNull) return undefined;
  const fields = inventory.events.get(requirement.event);
  if (!fields) return 'missing-event';
  const field = fields.get(requirement.field);
  if (!field) return 'missing-field';
  return field.required && !field.nullable ? undefined : 'not-guaranteed';
}

/** Checks only caller supplied consumer requirements; does not infer expectations or inspect logs. */
export function compareLogConsumerContracts(
  input: LogConsumerContractsInput,
): LogConsumerContractsResult {
  if (!isPlainObject(input)) fail();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const consumers = validateConsumers(input.consumers);

  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOG_CONSUMER_CONTRACTS_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: Extract<LogConsumerContractsDiagnostic, { consumerId: string }>[] = [];
  for (const consumer of consumers) {
    for (const requirement of consumer.requirements) {
      const beforeProblem = incompatibility(before, requirement);
      const afterProblem = incompatibility(after, requirement);
      if (!afterProblem) continue;
      if (diagnostics.length >= DIAGNOSTIC_LIMIT) fail();
      diagnostics.push({
        code: afterProblem,
        consumerId: consumer.id,
        schemaVersion: consumer.schemaVersion,
        event: requirement.event,
        field: requirement.field,
        state: beforeProblem ? 'existing-mismatch' : 'newly-incompatible',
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
    validatorVersion: LOG_CONSUMER_CONTRACTS_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
