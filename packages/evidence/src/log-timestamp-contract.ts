/** Offline comparison of normalized timestamp encodings and explicit consumer inventories. */
export const LOG_TIMESTAMP_CONTRACT_VERSION = '1.0.0';

export interface LogTimestampEncoding {
  readonly format: string;
  readonly epochUnit?: 'seconds' | 'milliseconds' | 'microseconds' | 'nanoseconds';
  readonly zone?: 'offset-required' | 'utc' | 'local';
}

export interface LogTimestampField {
  readonly name: string;
  readonly type: 'string' | 'number';
  readonly encoding: LogTimestampEncoding;
}

export interface LogTimestampInventory {
  readonly complete: boolean;
  readonly contract: {
    readonly version: string;
    readonly events: readonly {
      readonly name: string;
      readonly fields: readonly LogTimestampField[];
    }[];
  };
}

export interface LogTimestampConsumerRequirement {
  readonly event: string;
  readonly field: string;
  readonly acceptedEncodings: readonly LogTimestampEncoding[];
}

export interface LogTimestampConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly requirements: readonly LogTimestampConsumerRequirement[];
}

export interface LogTimestampContractsInput {
  readonly before: LogTimestampInventory;
  readonly after: LogTimestampInventory;
  readonly consumers: readonly LogTimestampConsumer[];
}

export type LogTimestampDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code:
        'missing-event' | 'missing-field' | 'incompatible-encoding' | 'unresolved-format';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly field: string;
      readonly state: 'existing-mismatch' | 'newly-incompatible';
    };

export interface LogTimestampContractsResult {
  readonly validatorVersion: typeof LOG_TIMESTAMP_CONTRACT_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogTimestampDiagnostic[];
}

const EVENT_LIMIT = 1_000;
const FIELD_LIMIT = 10_000;
const CONSUMER_LIMIT = 1_000;
const REQUIREMENT_LIMIT = 10_000;
const DIAGNOSTIC_LIMIT = 20_000;
const VERSION = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const EPOCH_UNITS = new Set(['seconds', 'milliseconds', 'microseconds', 'nanoseconds']);
const ZONES = new Set(['offset-required', 'utc', 'local']);

function fail(): never {
  throw new Error('invalid input');
}

function plain(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validEncoding(value: unknown, complete: boolean): value is LogTimestampEncoding {
  if (
    !plain(value) ||
    typeof value.format !== 'string' ||
    !IDENTIFIER.test(value.format) ||
    (value.epochUnit !== undefined && !EPOCH_UNITS.has(String(value.epochUnit))) ||
    (value.zone !== undefined && !ZONES.has(String(value.zone))) ||
    (value.epochUnit !== undefined && value.zone !== undefined) ||
    (value.format === 'epoch' && value.zone !== undefined) ||
    (value.format === 'iso8601' && value.epochUnit !== undefined)
  )
    return false;
  if (!complete) return true;
  return (
    (value.format !== 'epoch' || value.epochUnit !== undefined) &&
    (value.format !== 'iso8601' || value.zone !== undefined)
  );
}

interface ValidInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly events: Map<string, Map<string, LogTimestampField>>;
}

function validateInventory(inventory: LogTimestampInventory): ValidInventory {
  if (!plain(inventory) || typeof inventory.complete !== 'boolean' || !plain(inventory.contract))
    fail();
  const contract = inventory.contract;
  if (
    typeof contract.version !== 'string' ||
    !VERSION.test(contract.version) ||
    !Array.isArray(contract.events) ||
    contract.events.length > EVENT_LIMIT
  )
    fail();
  const events = new Map<string, Map<string, LogTimestampField>>();
  let count = 0;
  for (const event of contract.events) {
    if (
      !plain(event) ||
      typeof event.name !== 'string' ||
      !IDENTIFIER.test(event.name) ||
      events.has(event.name) ||
      !Array.isArray(event.fields)
    )
      fail();
    const fields = new Map<string, LogTimestampField>();
    for (const field of event.fields) {
      if (
        ++count > FIELD_LIMIT ||
        !plain(field) ||
        typeof field.name !== 'string' ||
        !IDENTIFIER.test(field.name) ||
        fields.has(field.name) ||
        (field.type !== 'number' && field.type !== 'string') ||
        !validEncoding(field.encoding, false)
      )
        fail();
      fields.set(field.name, field as unknown as LogTimestampField);
    }
    events.set(event.name, fields);
  }
  return { complete: inventory.complete, version: contract.version, events };
}

function validateConsumers(consumers: readonly LogTimestampConsumer[]): void {
  if (!Array.isArray(consumers) || consumers.length > CONSUMER_LIMIT) fail();
  const ids = new Set<string>();
  let count = 0;
  for (const consumer of consumers) {
    if (
      !plain(consumer) ||
      typeof consumer.id !== 'string' ||
      !IDENTIFIER.test(consumer.id) ||
      typeof consumer.schemaVersion !== 'string' ||
      !VERSION.test(consumer.schemaVersion) ||
      !Array.isArray(consumer.requirements)
    )
      fail();
    const identity = `${consumer.id}\0${consumer.schemaVersion}`;
    if (ids.has(identity)) fail();
    ids.add(identity);
    const keys = new Set<string>();
    for (const requirement of consumer.requirements) {
      if (
        ++count > REQUIREMENT_LIMIT ||
        !plain(requirement) ||
        typeof requirement.event !== 'string' ||
        !IDENTIFIER.test(requirement.event) ||
        typeof requirement.field !== 'string' ||
        !IDENTIFIER.test(requirement.field) ||
        !Array.isArray(requirement.acceptedEncodings) ||
        requirement.acceptedEncodings.length === 0 ||
        requirement.acceptedEncodings.some((encoding) => !validEncoding(encoding, true))
      )
        fail();
      const key = `${requirement.event}\0${requirement.field}`;
      if (keys.has(key)) fail();
      keys.add(key);
    }
  }
}

type Problem = 'missing-event' | 'missing-field' | 'incompatible-encoding' | 'unresolved-format';
function problem(
  inventory: ValidInventory,
  requirement: LogTimestampConsumerRequirement,
): Problem | undefined {
  const fields = inventory.events.get(requirement.event);
  if (!fields) return 'missing-event';
  const field = fields.get(requirement.field);
  if (!field) return 'missing-field';
  if (!validEncoding(field.encoding, true)) return 'unresolved-format';
  const key = (encoding: LogTimestampEncoding) =>
    `${encoding.format}\0${encoding.epochUnit ?? ''}\0${encoding.zone ?? ''}`;
  return requirement.acceptedEncodings.some((accepted) => key(accepted) === key(field.encoding))
    ? undefined
    : 'incompatible-encoding';
}

/** Compares explicit, normalized declarations only; it does not infer formats or inspect log values. */
export function compareLogTimestampContracts(
  input: LogTimestampContractsInput,
): LogTimestampContractsResult {
  if (!plain(input)) fail();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  validateConsumers(input.consumers);
  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOG_TIMESTAMP_CONTRACT_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }
  const diagnostics: Exclude<LogTimestampDiagnostic, { code: 'inconclusive' }>[] = [];
  for (const consumer of input.consumers) {
    for (const requirement of consumer.requirements) {
      const current = problem(after, requirement);
      if (!current) continue;
      if (diagnostics.length >= DIAGNOSTIC_LIMIT) fail();
      diagnostics.push({
        code: current,
        consumerId: consumer.id,
        schemaVersion: consumer.schemaVersion,
        event: requirement.event,
        field: requirement.field,
        state: problem(before, requirement) ? 'existing-mismatch' : 'newly-incompatible',
      });
    }
  }
  diagnostics.sort(
    (a, b) =>
      a.consumerId.localeCompare(b.consumerId) ||
      a.schemaVersion.localeCompare(b.schemaVersion) ||
      a.event.localeCompare(b.event) ||
      a.field.localeCompare(b.field) ||
      a.code.localeCompare(b.code),
  );
  return {
    validatorVersion: LOG_TIMESTAMP_CONTRACT_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
