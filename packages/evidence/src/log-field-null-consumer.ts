/** Offline comparison of nested log consumer guarantees; log values are never read. */
export const LOG_FIELD_NULL_CONSUMER_VERSION = '1.0.0';

export type LogFieldNullConsumerPrimitive = 'string' | 'number' | 'boolean';

export interface LogFieldNullConsumerField {
  readonly name: string;
  readonly type: LogFieldNullConsumerPrimitive | 'object';
  readonly required: boolean;
  readonly nullable: boolean;
  readonly properties?: readonly LogFieldNullConsumerField[];
}

export interface LogFieldNullConsumerInventory {
  readonly complete: boolean;
  readonly contract: {
    readonly version: string;
    readonly events: readonly {
      readonly name: string;
      readonly fields: readonly LogFieldNullConsumerField[];
    }[];
  };
}

export interface LogFieldNullConsumerRequirement {
  readonly event: string;
  /** Caller supplied segments preserve the distinction between dotted keys and nested paths. */
  readonly path: readonly string[];
  readonly requiresNonNull: boolean;
}

export interface LogFieldNullConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly requirements: readonly LogFieldNullConsumerRequirement[];
}

export interface LogFieldNullConsumerInput {
  readonly before: LogFieldNullConsumerInventory;
  readonly after: LogFieldNullConsumerInventory;
  readonly consumers: readonly LogFieldNullConsumer[];
}

export type LogFieldNullConsumerDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'missing-event' | 'missing-field' | 'not-guaranteed';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly path: readonly string[];
      readonly state: 'existing-mismatch' | 'newly-incompatible';
      readonly nullableAncestorPath?: readonly string[];
    };

export interface LogFieldNullConsumerResult {
  readonly validatorVersion: typeof LOG_FIELD_NULL_CONSUMER_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogFieldNullConsumerDiagnostic[];
}

const EVENT_LIMIT = 1_000;
const FIELD_LIMIT = 10_000;
const DEPTH_LIMIT = 8;
const CONSUMER_LIMIT = 1_000;
const REQUIREMENT_LIMIT = 10_000;
const DIAGNOSTIC_LIMIT = 20_000;
const VERSION = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const PRIMITIVES = new Set<string>(['string', 'number', 'boolean']);

type FieldMap = Map<string, ValidField>;
interface ValidField {
  readonly type: LogFieldNullConsumerField['type'];
  readonly required: boolean;
  readonly nullable: boolean;
  readonly properties?: FieldMap;
}
interface ValidInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly events: Map<string, FieldMap>;
}
type Problem = 'missing-event' | 'missing-field' | 'not-guaranteed';
interface Assessment {
  readonly problem?: Problem;
  readonly nullableAncestorPath?: readonly string[];
}

function invalid(): never {
  throw new Error('invalid input');
}

function plain(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateFields(value: unknown, depth: number, count: { value: number }): FieldMap {
  if (!Array.isArray(value) || depth > DEPTH_LIMIT) invalid();
  const fields: FieldMap = new Map();
  for (const field of value) {
    if (++count.value > FIELD_LIMIT) invalid();
    if (
      !plain(field) ||
      typeof field.name !== 'string' ||
      !IDENTIFIER.test(field.name) ||
      fields.has(field.name) ||
      typeof field.required !== 'boolean' ||
      typeof field.nullable !== 'boolean' ||
      typeof field.type !== 'string'
    )
      invalid();
    if (field.type === 'object') {
      if (!Object.hasOwn(field, 'properties')) invalid();
      fields.set(field.name, {
        type: 'object',
        required: field.required,
        nullable: field.nullable,
        properties: validateFields(field.properties, depth + 1, count),
      });
    } else {
      if (!PRIMITIVES.has(field.type) || Object.hasOwn(field, 'properties')) invalid();
      fields.set(field.name, {
        type: field.type as LogFieldNullConsumerPrimitive,
        required: field.required,
        nullable: field.nullable,
      });
    }
  }
  return fields;
}

function validateInventory(value: unknown): ValidInventory {
  if (!plain(value) || typeof value.complete !== 'boolean' || !plain(value.contract)) invalid();
  const contract = value.contract;
  if (
    typeof contract.version !== 'string' ||
    !VERSION.test(contract.version) ||
    !Array.isArray(contract.events) ||
    contract.events.length > EVENT_LIMIT
  )
    invalid();
  const events = new Map<string, FieldMap>();
  const count = { value: 0 };
  for (const event of contract.events) {
    if (
      !plain(event) ||
      typeof event.name !== 'string' ||
      !IDENTIFIER.test(event.name) ||
      events.has(event.name)
    )
      invalid();
    events.set(event.name, validateFields(event.fields, 1, count));
  }
  return { complete: value.complete, version: contract.version, events };
}

function validateConsumers(value: unknown): readonly LogFieldNullConsumer[] {
  if (!Array.isArray(value) || value.length > CONSUMER_LIMIT) invalid();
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
    const keys = new Set<string>();
    for (const requirement of consumer.requirements) {
      if (
        ++count > REQUIREMENT_LIMIT ||
        !plain(requirement) ||
        typeof requirement.event !== 'string' ||
        !IDENTIFIER.test(requirement.event) ||
        !Array.isArray(requirement.path) ||
        requirement.path.length === 0 ||
        requirement.path.length > DEPTH_LIMIT ||
        requirement.path.some((part) => typeof part !== 'string' || !IDENTIFIER.test(part)) ||
        typeof requirement.requiresNonNull !== 'boolean'
      )
        invalid();
      const key = `${requirement.event}\0${requirement.path.map((part) => `${part.length}:${part}`).join('')}`;
      if (keys.has(key)) invalid();
      keys.add(key);
    }
  }
  return value;
}

function assess(
  inventory: ValidInventory,
  requirement: LogFieldNullConsumerRequirement,
): Assessment {
  if (!requirement.requiresNonNull) return {};
  const fields = inventory.events.get(requirement.event);
  if (!fields) return { problem: 'missing-event' };
  let current = fields;
  let nullableAncestorPath: string[] | undefined;
  for (let index = 0; index < requirement.path.length; index += 1) {
    const name = requirement.path[index]!;
    const field = current.get(name);
    if (!field)
      return {
        problem: 'missing-field',
        ...(nullableAncestorPath ? { nullableAncestorPath } : {}),
      };
    const fieldPath = requirement.path.slice(0, index + 1);
    if (index < requirement.path.length - 1) {
      if (field.type !== 'object') return { problem: 'missing-field' };
      if (field.nullable && !nullableAncestorPath) nullableAncestorPath = [...fieldPath];
      current = field.properties!;
    } else {
      if (!field.required || field.nullable) {
        return {
          problem: 'not-guaranteed',
          ...(nullableAncestorPath ? { nullableAncestorPath } : {}),
        };
      }
    }
  }
  return nullableAncestorPath ? { problem: 'not-guaranteed', nullableAncestorPath } : {};
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    if (a[index]! < b[index]!) return -1;
    if (a[index]! > b[index]!) return 1;
  }
  return a.length - b.length;
}

/** Compares explicit reader expectations against bounded declarations without inspecting values. */
export function compareLogFieldNullConsumers(
  input: LogFieldNullConsumerInput,
): LogFieldNullConsumerResult {
  if (!plain(input)) invalid();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const consumers = validateConsumers(input.consumers);
  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOG_FIELD_NULL_CONSUMER_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }
  const diagnostics: Extract<LogFieldNullConsumerDiagnostic, { consumerId: string }>[] = [];
  for (const consumer of consumers) {
    for (const requirement of consumer.requirements) {
      const oldResult = assess(before, requirement);
      const newResult = assess(after, requirement);
      if (!newResult.problem) continue;
      if (diagnostics.length >= DIAGNOSTIC_LIMIT) invalid();
      diagnostics.push({
        code: newResult.problem,
        consumerId: consumer.id,
        schemaVersion: consumer.schemaVersion,
        event: requirement.event,
        path: [...requirement.path],
        state: oldResult.problem ? 'existing-mismatch' : 'newly-incompatible',
        ...(newResult.nullableAncestorPath
          ? { nullableAncestorPath: [...newResult.nullableAncestorPath] }
          : {}),
      });
    }
  }
  diagnostics.sort(
    (a, b) =>
      (a.consumerId < b.consumerId ? -1 : a.consumerId > b.consumerId ? 1 : 0) ||
      (a.event < b.event ? -1 : a.event > b.event ? 1 : 0) ||
      comparePath(a.path, b.path) ||
      (a.code < b.code ? -1 : a.code > b.code ? 1 : 0),
  );
  return {
    validatorVersion: LOG_FIELD_NULL_CONSUMER_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
