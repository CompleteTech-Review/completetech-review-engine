/** Offline comparison of producer array-count ranges against explicit consumer limits. */
export const LOG_CONSUMER_ARRAY_CARDINALITY_VERSION = '1.0.0';

export type LogArrayMaximum = number | 'unbounded';

export interface LogProducerArrayField {
  readonly path: readonly string[];
  readonly presence: 'required' | 'optional';
  /** null means no observation was supplied; 'unbounded' is an explicit maximum. */
  readonly bounds: { readonly minItems: number; readonly maxItems: LogArrayMaximum } | null;
}

export interface LogConsumerArrayCardinalityInventory {
  readonly complete: boolean;
  readonly contract: {
    readonly version: string;
    readonly events: readonly {
      readonly name: string;
      readonly complete: boolean;
      readonly fields: readonly LogProducerArrayField[];
    }[];
  };
}

export interface LogConsumerArrayRequirement {
  readonly event: string;
  readonly path: readonly string[];
  readonly minItems: number;
  readonly maxItems: LogArrayMaximum;
}

export interface LogConsumerArrayCardinalityConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly requirements: readonly LogConsumerArrayRequirement[];
}

export interface LogConsumerArrayCardinalityInput {
  readonly before: LogConsumerArrayCardinalityInventory;
  readonly after: LogConsumerArrayCardinalityInventory;
  readonly consumers: readonly LogConsumerArrayCardinalityConsumer[];
}

export type LogConsumerArrayCardinalityDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'incomplete-event' | 'missing-observation';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly path: readonly string[];
    }
  | {
      readonly code: 'too-short' | 'too-long';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly path: readonly string[];
      readonly state: 'existing-mismatch' | 'newly-incompatible';
    };

export interface LogConsumerArrayCardinalityResult {
  readonly validatorVersion: typeof LOG_CONSUMER_ARRAY_CARDINALITY_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogConsumerArrayCardinalityDiagnostic[];
}

const MAX_EVENTS = 1_000;
const MAX_FIELDS = 10_000;
const MAX_CONSUMERS = 1_000;
const MAX_REQUIREMENTS = 10_000;
const MAX_DIAGNOSTICS = 20_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const VERSION = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

function invalid(): never {
  throw new Error('invalid input');
}
function plain(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function safeCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}
function validMaximum(value: unknown): value is LogArrayMaximum {
  return value === 'unbounded' || safeCount(value);
}
function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    if (a[i]! < b[i]!) return -1;
    if (a[i]! > b[i]!) return 1;
  }
  return a.length - b.length;
}
function pathKey(path: readonly string[]): string {
  return JSON.stringify(path);
}

interface ValidField {
  readonly presence: 'required' | 'optional';
  readonly bounds: LogProducerArrayField['bounds'];
}
interface ValidEvent {
  readonly complete: boolean;
  readonly fields: Map<string, ValidField>;
}
interface ValidInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly events: Map<string, ValidEvent>;
}

function validateInventory(value: unknown): ValidInventory {
  if (!plain(value) || typeof value.complete !== 'boolean' || !plain(value.contract)) invalid();
  const contract = value.contract;
  if (
    typeof contract.version !== 'string' ||
    !VERSION.test(contract.version) ||
    !Array.isArray(contract.events) ||
    contract.events.length > MAX_EVENTS
  )
    invalid();
  const events = new Map<string, ValidEvent>();
  let count = 0;
  for (const rawEvent of contract.events) {
    if (
      !plain(rawEvent) ||
      typeof rawEvent.name !== 'string' ||
      !IDENTIFIER.test(rawEvent.name) ||
      events.has(rawEvent.name) ||
      typeof rawEvent.complete !== 'boolean' ||
      !Array.isArray(rawEvent.fields)
    )
      invalid();
    const fields = new Map<string, ValidField>();
    for (const rawField of rawEvent.fields) {
      if (
        ++count > MAX_FIELDS ||
        !plain(rawField) ||
        !Array.isArray(rawField.path) ||
        rawField.path.length < 1 ||
        rawField.path.length > 8 ||
        rawField.path.some((part) => typeof part !== 'string' || !IDENTIFIER.test(part)) ||
        (rawField.presence !== 'required' && rawField.presence !== 'optional')
      )
        invalid();
      const key = pathKey(rawField.path as string[]);
      if (fields.has(key)) invalid();
      let bounds: ValidField['bounds'];
      if (rawField.bounds === null) bounds = null;
      else {
        if (
          !plain(rawField.bounds) ||
          !safeCount(rawField.bounds.minItems) ||
          !validMaximum(rawField.bounds.maxItems) ||
          (rawField.bounds.maxItems !== 'unbounded' &&
            rawField.bounds.minItems > rawField.bounds.maxItems)
        )
          invalid();
        bounds = { minItems: rawField.bounds.minItems, maxItems: rawField.bounds.maxItems };
      }
      fields.set(key, { presence: rawField.presence, bounds });
    }
    events.set(rawEvent.name, { complete: rawEvent.complete, fields });
  }
  return { complete: value.complete, version: contract.version, events };
}

function validateConsumers(value: unknown): readonly LogConsumerArrayCardinalityConsumer[] {
  if (!Array.isArray(value) || value.length > MAX_CONSUMERS) invalid();
  const ids = new Set<string>();
  let count = 0;
  for (const consumer of value) {
    if (
      !plain(consumer) ||
      typeof consumer.id !== 'string' ||
      !IDENTIFIER.test(consumer.id) ||
      ids.has(consumer.id) ||
      typeof consumer.schemaVersion !== 'string' ||
      !VERSION.test(consumer.schemaVersion) ||
      !Array.isArray(consumer.requirements)
    )
      invalid();
    ids.add(consumer.id);
    const requirements = new Set<string>();
    for (const requirement of consumer.requirements) {
      if (
        ++count > MAX_REQUIREMENTS ||
        !plain(requirement) ||
        typeof requirement.event !== 'string' ||
        !IDENTIFIER.test(requirement.event) ||
        !Array.isArray(requirement.path) ||
        requirement.path.length < 1 ||
        requirement.path.length > 8 ||
        requirement.path.some((part) => typeof part !== 'string' || !IDENTIFIER.test(part)) ||
        !safeCount(requirement.minItems) ||
        !validMaximum(requirement.maxItems) ||
        (requirement.maxItems !== 'unbounded' && requirement.minItems > requirement.maxItems)
      )
        invalid();
      const key = `${requirement.event}\0${pathKey(requirement.path as string[])}`;
      if (requirements.has(key)) invalid();
      requirements.add(key);
    }
  }
  return value as readonly LogConsumerArrayCardinalityConsumer[];
}

function violation(
  bounds: NonNullable<ValidField['bounds']>,
  requirement: LogConsumerArrayRequirement,
  code: 'too-short' | 'too-long',
): boolean {
  if (code === 'too-short') return bounds.minItems < requirement.minItems;
  return (
    requirement.maxItems !== 'unbounded' &&
    (bounds.maxItems === 'unbounded' || bounds.maxItems > requirement.maxItems)
  );
}

/** Compares only explicit count declarations and consumer limits; no logs or tools are read. */
export function compareLogConsumerArrayCardinality(
  input: LogConsumerArrayCardinalityInput,
): LogConsumerArrayCardinalityResult {
  if (!plain(input)) invalid();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const consumers = validateConsumers(input.consumers);
  const diagnostics: LogConsumerArrayCardinalityDiagnostic[] = [];
  const push = (diagnostic: LogConsumerArrayCardinalityDiagnostic) => {
    if (diagnostics.length >= MAX_DIAGNOSTICS) invalid();
    diagnostics.push(diagnostic);
  };
  for (const consumer of consumers)
    for (const requirement of consumer.requirements) {
      const identity = {
        consumerId: consumer.id,
        schemaVersion: consumer.schemaVersion,
        event: requirement.event,
        path: [...requirement.path],
      };
      const oldEvent = before.events.get(requirement.event);
      const newEvent = after.events.get(requirement.event);
      if (
        (oldEvent && !oldEvent.complete) ||
        (newEvent && !newEvent.complete) ||
        ((!oldEvent || !newEvent) && (!before.complete || !after.complete))
      ) {
        push({ code: 'incomplete-event', ...identity });
        continue;
      }
      const oldField = oldEvent?.fields.get(pathKey(requirement.path));
      const newField = newEvent?.fields.get(pathKey(requirement.path));
      if (!oldField || !newField || oldField.bounds === null || newField.bounds === null) {
        push({ code: 'missing-observation', ...identity });
        continue;
      }
      for (const code of ['too-short', 'too-long'] as const) {
        if (!violation(newField.bounds, requirement, code)) continue;
        push({
          code,
          ...identity,
          state: violation(oldField.bounds, requirement, code)
            ? 'existing-mismatch'
            : 'newly-incompatible',
        });
      }
    }
  diagnostics.sort((a, b) => {
    if (!('consumerId' in a) || !('consumerId' in b)) return 0;
    return a.event < b.event
      ? -1
      : a.event > b.event
        ? 1
        : comparePath(a.path, b.path) ||
          (a.consumerId < b.consumerId
            ? -1
            : a.consumerId > b.consumerId
              ? 1
              : a.code < b.code
                ? -1
                : a.code > b.code
                  ? 1
                  : 0);
  });
  const status = diagnostics.some(
    (item) => item.code === 'incomplete-event' || item.code === 'missing-observation',
  )
    ? 'inconclusive'
    : 'complete';
  return {
    validatorVersion: LOG_CONSUMER_ARRAY_CARDINALITY_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status,
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
