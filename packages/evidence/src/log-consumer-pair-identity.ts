/** Offline detection of composite log keys whose distinct source bindings collapse. */
import type {
  LogFieldContract,
  LogLocation,
  StructuredLogContract,
} from './structured-log-contract.js';

export const LOG_CONSUMER_PAIR_IDENTITY_VERSION = '1.0.0';

export interface LogConsumerPairSourceBinding {
  readonly event: string;
  readonly field: string;
  /** Caller supplied stable identity for the value source within this producer revision. */
  readonly sourceId: string;
  readonly location: LogLocation;
}

export interface LogConsumerPairProducerRevision {
  readonly id: string;
  readonly revision: string;
  readonly bindings: readonly LogConsumerPairSourceBinding[];
}

export interface LogConsumerPairInventory {
  readonly complete: boolean;
  /** True only when every relevant producer revision is represented. */
  readonly producerCoverageComplete: boolean;
  readonly contract: StructuredLogContract;
  readonly producers: readonly LogConsumerPairProducerRevision[];
}

export interface LogConsumerPairConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly event: string;
  /** Ordered composite key fields; every pair in the key is compared. */
  readonly keyFields: readonly string[];
}

export interface LogConsumerPairIdentityInput {
  readonly before: LogConsumerPairInventory;
  readonly after: LogConsumerPairInventory;
  readonly consumers: readonly LogConsumerPairConsumer[];
}

export interface LogConsumerPairIdentityDiagnostic {
  readonly consumerId: string;
  readonly schemaVersion: string;
  readonly event: string;
  readonly fields: readonly [string, string];
  readonly beforeLocations: readonly [LogLocation, LogLocation];
  readonly afterLocations: readonly [LogLocation, LogLocation];
}

export interface LogConsumerPairIdentityResult {
  readonly validatorVersion: typeof LOG_CONSUMER_PAIR_IDENTITY_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogConsumerPairIdentityDiagnostic[];
}

const EVENT_LIMIT = 1_000;
const FIELD_LIMIT = 10_000;
const PRODUCER_LIMIT = 1_000;
const BINDING_LIMIT = 20_000;
const CONSUMER_LIMIT = 1_000;
const KEY_FIELD_LIMIT = 10_000;
const DIAGNOSTIC_LIMIT = 20_000;
const VERSION = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const SOURCE_ID = /^[A-Za-z0-9_][A-Za-z0-9_.:/-]{0,255}$/;
const TYPES = new Set<string>(['string', 'number', 'boolean']);

function fail(): never {
  throw new Error('invalid input');
}
function object(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function validLocation(value: unknown): value is LogLocation {
  if (!object(value)) return false;
  return (
    typeof value.path === 'string' &&
    value.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(value.path) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0
  );
}

type Inventory = {
  complete: boolean;
  producerCoverageComplete: boolean;
  version: string;
  events: Map<string, Map<string, LogFieldContract>>;
  producers: Map<string, { revision: string; bindings: Map<string, LogConsumerPairSourceBinding> }>;
};
function fieldKey(event: string, field: string): string {
  return `${event}\0${field}`;
}
function validateInventory(value: LogConsumerPairInventory): Inventory {
  if (
    !object(value) ||
    typeof value.complete !== 'boolean' ||
    typeof value.producerCoverageComplete !== 'boolean' ||
    !object(value.contract) ||
    typeof value.contract.version !== 'string' ||
    !VERSION.test(value.contract.version) ||
    !Array.isArray(value.contract.events) ||
    value.contract.events.length > EVENT_LIMIT ||
    !Array.isArray(value.producers) ||
    value.producers.length > PRODUCER_LIMIT
  )
    fail();
  const events = new Map<string, Map<string, LogFieldContract>>();
  let fields = 0;
  for (const event of value.contract.events) {
    if (
      !object(event) ||
      typeof event.name !== 'string' ||
      !IDENTIFIER.test(event.name) ||
      events.has(event.name) ||
      !Array.isArray(event.fields)
    )
      fail();
    const eventFields = new Map<string, LogFieldContract>();
    for (const field of event.fields) {
      if (
        ++fields > FIELD_LIMIT ||
        !object(field) ||
        typeof field.name !== 'string' ||
        !IDENTIFIER.test(field.name) ||
        eventFields.has(field.name) ||
        typeof field.type !== 'string' ||
        !TYPES.has(field.type) ||
        typeof field.required !== 'boolean' ||
        typeof field.nullable !== 'boolean'
      )
        fail();
      eventFields.set(field.name, {
        name: field.name,
        type: field.type as LogFieldContract['type'],
        required: field.required,
        nullable: field.nullable,
      });
    }
    events.set(event.name, eventFields);
  }
  const producers = new Map<
    string,
    { revision: string; bindings: Map<string, LogConsumerPairSourceBinding> }
  >();
  let bindingCount = 0;
  for (const producer of value.producers) {
    if (
      !object(producer) ||
      typeof producer.id !== 'string' ||
      !IDENTIFIER.test(producer.id) ||
      producers.has(producer.id) ||
      typeof producer.revision !== 'string' ||
      !VERSION.test(producer.revision) ||
      !Array.isArray(producer.bindings)
    )
      fail();
    const bindings = new Map<string, LogConsumerPairSourceBinding>();
    for (const binding of producer.bindings) {
      if (
        ++bindingCount > BINDING_LIMIT ||
        !object(binding) ||
        typeof binding.event !== 'string' ||
        !IDENTIFIER.test(binding.event) ||
        typeof binding.field !== 'string' ||
        !IDENTIFIER.test(binding.field) ||
        typeof binding.sourceId !== 'string' ||
        !SOURCE_ID.test(binding.sourceId) ||
        !validLocation(binding.location)
      )
        fail();
      const key = fieldKey(binding.event, binding.field);
      if (bindings.has(key)) fail();
      bindings.set(key, {
        event: binding.event,
        field: binding.field,
        sourceId: binding.sourceId,
        location: { path: binding.location.path, line: binding.location.line },
      });
    }
    producers.set(producer.id, { revision: producer.revision, bindings });
  }
  return {
    complete: value.complete,
    producerCoverageComplete: value.producerCoverageComplete,
    version: value.contract.version,
    events,
    producers,
  };
}
function validateConsumers(consumers: readonly LogConsumerPairConsumer[]): void {
  if (!Array.isArray(consumers) || consumers.length > CONSUMER_LIMIT) fail();
  const ids = new Set<string>();
  let keyFieldCount = 0;
  for (const consumer of consumers) {
    if (
      !object(consumer) ||
      typeof consumer.id !== 'string' ||
      !IDENTIFIER.test(consumer.id) ||
      ids.has(consumer.id) ||
      typeof consumer.schemaVersion !== 'string' ||
      !VERSION.test(consumer.schemaVersion) ||
      typeof consumer.event !== 'string' ||
      !IDENTIFIER.test(consumer.event) ||
      !Array.isArray(consumer.keyFields) ||
      consumer.keyFields.length < 1
    )
      fail();
    ids.add(consumer.id);
    const keys = new Set<string>();
    for (const field of consumer.keyFields) {
      if (
        ++keyFieldCount > KEY_FIELD_LIMIT ||
        typeof field !== 'string' ||
        !IDENTIFIER.test(field) ||
        keys.has(field)
      )
        fail();
      keys.add(field);
    }
  }
}
function validPairFields(
  before: Inventory,
  after: Inventory,
  event: string,
  fields: readonly [string, string],
): boolean {
  for (const name of fields) {
    const a = before.events.get(event)?.get(name);
    const b = after.events.get(event)?.get(name);
    if (!a || !b || !a.required || a.nullable || !b.required || b.nullable || a.type !== b.type)
      return false;
  }
  return true;
}

/** Compares only caller supplied contracts, consumer keys and per-revision source bindings. */
export function compareLogConsumerPairIdentity(
  input: LogConsumerPairIdentityInput,
): LogConsumerPairIdentityResult {
  if (!object(input)) fail();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  validateConsumers(input.consumers);
  if (
    !before.complete ||
    !after.complete ||
    !before.producerCoverageComplete ||
    !after.producerCoverageComplete
  ) {
    return {
      validatorVersion: LOG_CONSUMER_PAIR_IDENTITY_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [],
    };
  }
  const diagnostics: LogConsumerPairIdentityDiagnostic[] = [];
  for (const consumer of input.consumers) {
    const pairs: Array<readonly [string, string]> = [];
    for (let i = 0; i < consumer.keyFields.length; i++) {
      for (let j = i + 1; j < consumer.keyFields.length; j++)
        pairs.push([consumer.keyFields[i]!, consumer.keyFields[j]!]);
    }
    for (const fields of pairs) {
      if (!validPairFields(before, after, consumer.event, fields)) continue;
      for (const [producerId, oldProducer] of before.producers) {
        const newProducer = after.producers.get(producerId);
        if (!newProducer) continue;
        const oldBindings = fields.map((name) =>
          oldProducer.bindings.get(fieldKey(consumer.event, name)),
        );
        const newBindings = fields.map((name) =>
          newProducer.bindings.get(fieldKey(consumer.event, name)),
        );
        if (oldBindings.some((binding) => !binding) || newBindings.some((binding) => !binding))
          continue;
        const oldPair = oldBindings as [LogConsumerPairSourceBinding, LogConsumerPairSourceBinding];
        const newPair = newBindings as [LogConsumerPairSourceBinding, LogConsumerPairSourceBinding];
        if (
          oldPair[0].sourceId === oldPair[1].sourceId ||
          newPair[0].sourceId !== newPair[1].sourceId
        )
          continue;
        if (diagnostics.length >= DIAGNOSTIC_LIMIT) fail();
        diagnostics.push({
          consumerId: consumer.id,
          schemaVersion: consumer.schemaVersion,
          event: consumer.event,
          fields,
          beforeLocations: [oldPair[0].location, oldPair[1].location],
          afterLocations: [newPair[0].location, newPair[1].location],
        });
      }
    }
  }
  diagnostics.sort(
    (a, b) =>
      compare(a.consumerId, b.consumerId) ||
      compare(a.event, b.event) ||
      compare(a.fields[0], b.fields[0]) ||
      compare(a.fields[1], b.fields[1]),
  );
  return {
    validatorVersion: LOG_CONSUMER_PAIR_IDENTITY_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
