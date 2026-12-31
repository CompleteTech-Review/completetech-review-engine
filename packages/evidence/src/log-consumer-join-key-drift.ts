/** Offline comparison of declared cross-event exact equality join keys across two log contract inventories. */
export const LOG_CONSUMER_JOIN_KEY_DRIFT_VERSION = '1.0.0';

export type LogJoinScalarType = 'string' | 'number' | 'boolean';

export interface LogJoinFieldContract {
  readonly path: readonly string[];
  readonly type: LogJoinScalarType;
  readonly required: boolean;
  readonly nullable: boolean;
}

export interface LogJoinEventContract {
  readonly name: string;
  readonly fields: readonly LogJoinFieldContract[];
}

export interface LogJoinContractInventory {
  readonly complete: boolean;
  readonly contract: {
    readonly version: string;
    readonly events: readonly LogJoinEventContract[];
  };
}

export interface LogConsumerJoinEndpoint {
  readonly event: string;
  readonly path: readonly string[];
}

export interface LogConsumerJoinDeclaration {
  readonly left: LogConsumerJoinEndpoint;
  readonly right: LogConsumerJoinEndpoint;
}

export interface LogConsumerJoinKeyConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly joins: readonly LogConsumerJoinDeclaration[];
}

export interface LogConsumerJoinKeyDriftInput {
  readonly before: LogJoinContractInventory;
  readonly after: LogJoinContractInventory;
  readonly consumers: readonly LogConsumerJoinKeyConsumer[];
}

export type LogConsumerJoinKeyDriftReason =
  'type-mismatch' | 'endpoint-became-optional' | 'endpoint-became-nullable';

export interface LogJoinEndpointSnapshot {
  readonly event: string;
  readonly path: readonly string[];
  readonly beforeType: LogJoinScalarType;
  readonly afterType: LogJoinScalarType;
  readonly beforeRequired: boolean;
  readonly afterRequired: boolean;
  readonly beforeNullable: boolean;
  readonly afterNullable: boolean;
}

export type LogConsumerJoinKeyDriftDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'incompatible-join-key';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly left: LogJoinEndpointSnapshot;
      readonly right: LogJoinEndpointSnapshot;
      readonly reasons: readonly LogConsumerJoinKeyDriftReason[];
    };

export interface LogConsumerJoinKeyDriftResult {
  readonly validatorVersion: typeof LOG_CONSUMER_JOIN_KEY_DRIFT_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogConsumerJoinKeyDriftDiagnostic[];
}

const EVENT_LIMIT = 1_000;
const FIELD_LIMIT = 10_000;
const CONSUMER_LIMIT = 1_000;
const JOIN_LIMIT = 10_000;
const MAX_PATH_DEPTH = 8;
const DIAGNOSTIC_LIMIT = 20_000;
const VERSION_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const SCALAR_TYPES = new Set<string>(['string', 'number', 'boolean']);

interface ValidField {
  readonly path: readonly string[];
  readonly type: LogJoinScalarType;
  readonly required: boolean;
  readonly nullable: boolean;
}

interface ValidInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly events: Map<string, Map<string, ValidField>>;
}

interface CanonicalEndpoint {
  readonly event: string;
  readonly path: readonly string[];
  readonly pathKey: string;
}

interface CanonicalJoin {
  readonly left: CanonicalEndpoint;
  readonly right: CanonicalEndpoint;
}

interface ValidConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly joins: readonly CanonicalJoin[];
}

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

function compareEndpoints(a: CanonicalEndpoint, b: CanonicalEndpoint): number {
  return compareStrings(a.event, b.event) || compareStrings(a.pathKey, b.pathKey);
}

function validatePath(value: unknown): { readonly path: readonly string[]; readonly key: string } {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PATH_DEPTH) fail();
  const segments: string[] = [];
  for (const segment of value) {
    if (typeof segment !== 'string' || !IDENTIFIER_PATTERN.test(segment)) fail();
    segments.push(segment);
  }
  return { path: segments, key: segments.join('\0') };
}

function validateInventory(inventory: LogJoinContractInventory): ValidInventory {
  if (!isPlainObject(inventory) || typeof inventory.complete !== 'boolean') fail();
  const contract = inventory.contract;
  if (
    !isPlainObject(contract) ||
    typeof contract.version !== 'string' ||
    !VERSION_PATTERN.test(contract.version) ||
    !Array.isArray(contract.events) ||
    contract.events.length > EVENT_LIMIT
  ) {
    fail();
  }

  const events = new Map<string, Map<string, ValidField>>();
  let fieldCount = 0;

  for (const event of contract.events) {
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
      if (++fieldCount > FIELD_LIMIT || !isPlainObject(field)) fail();
      const { path, key } = validatePath(field.path);
      if (
        fields.has(key) ||
        typeof field.type !== 'string' ||
        !SCALAR_TYPES.has(field.type) ||
        typeof field.required !== 'boolean' ||
        typeof field.nullable !== 'boolean'
      ) {
        fail();
      }
      fields.set(key, {
        path,
        type: field.type as LogJoinScalarType,
        required: field.required,
        nullable: field.nullable,
      });
    }

    events.set(event.name, fields);
  }

  return {
    complete: inventory.complete,
    version: contract.version,
    events,
  };
}

function validateEndpoint(value: unknown): CanonicalEndpoint {
  if (
    !isPlainObject(value) ||
    typeof value.event !== 'string' ||
    !IDENTIFIER_PATTERN.test(value.event)
  ) {
    fail();
  }
  const { path, key } = validatePath(value.path);
  return {
    event: value.event,
    path,
    pathKey: key,
  };
}

function validateConsumers(
  consumers: readonly LogConsumerJoinKeyConsumer[],
): readonly ValidConsumer[] {
  if (!Array.isArray(consumers) || consumers.length > CONSUMER_LIMIT) fail();
  const seenConsumers = new Set<string>();
  const validated: ValidConsumer[] = [];
  let joinCount = 0;

  for (const consumer of consumers) {
    if (
      !isPlainObject(consumer) ||
      typeof consumer.id !== 'string' ||
      !IDENTIFIER_PATTERN.test(consumer.id) ||
      seenConsumers.has(consumer.id) ||
      typeof consumer.schemaVersion !== 'string' ||
      !VERSION_PATTERN.test(consumer.schemaVersion) ||
      !Array.isArray(consumer.joins)
    ) {
      fail();
    }
    seenConsumers.add(consumer.id);

    const seenJoins = new Set<string>();
    const joins: CanonicalJoin[] = [];

    for (const join of consumer.joins) {
      if (++joinCount > JOIN_LIMIT || !isPlainObject(join)) fail();
      const first = validateEndpoint(join.left);
      const second = validateEndpoint(join.right);

      if (first.event === second.event) fail();

      const [left, right] =
        compareEndpoints(first, second) <= 0 ? [first, second] : [second, first];
      const pairKey = `${left.event}\0${left.pathKey}\0\0${right.event}\0${right.pathKey}`;
      if (seenJoins.has(pairKey)) fail();
      seenJoins.add(pairKey);

      joins.push({ left, right });
    }

    validated.push({
      id: consumer.id,
      schemaVersion: consumer.schemaVersion,
      joins,
    });
  }

  return validated;
}

function isComparable(left: ValidField, right: ValidField): boolean {
  return (
    left.required && !left.nullable && right.required && !right.nullable && left.type === right.type
  );
}

function lookupField(
  inventory: ValidInventory,
  endpoint: CanonicalEndpoint,
): ValidField | undefined {
  return inventory.events.get(endpoint.event)?.get(endpoint.pathKey);
}

function snapshot(
  endpoint: CanonicalEndpoint,
  beforeField: ValidField,
  afterField: ValidField,
): LogJoinEndpointSnapshot {
  return {
    event: endpoint.event,
    path: [...endpoint.path],
    beforeType: beforeField.type,
    afterType: afterField.type,
    beforeRequired: beforeField.required,
    afterRequired: afterField.required,
    beforeNullable: beforeField.nullable,
    afterNullable: afterField.nullable,
  };
}

/**
 * Checks declared exact equality joins across two distinct event types using static schema
 * inventories only. Does not read sample logs, execute tools, or infer undocumented joins.
 */
export function compareLogConsumerJoinKeyDrift(
  input: LogConsumerJoinKeyDriftInput,
): LogConsumerJoinKeyDriftResult {
  if (!isPlainObject(input)) fail();

  // Validate both inventories and consumers before completeness checks so malformed inputs always fail.
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const consumers = validateConsumers(input.consumers);

  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOG_CONSUMER_JOIN_KEY_DRIFT_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: Extract<LogConsumerJoinKeyDriftDiagnostic, { consumerId: string }>[] = [];

  for (const consumer of consumers) {
    for (const join of consumer.joins) {
      const beforeLeft = lookupField(before, join.left);
      const beforeRight = lookupField(before, join.right);
      const afterLeft = lookupField(after, join.left);
      const afterRight = lookupField(after, join.right);

      if (!beforeLeft || !beforeRight || !afterLeft || !afterRight) continue;
      if (!isComparable(beforeLeft, beforeRight)) continue;

      const reasons: LogConsumerJoinKeyDriftReason[] = [];
      if (afterLeft.type !== afterRight.type) reasons.push('type-mismatch');
      if (!afterLeft.required || !afterRight.required) reasons.push('endpoint-became-optional');
      if (afterLeft.nullable || afterRight.nullable) reasons.push('endpoint-became-nullable');

      if (reasons.length === 0) continue;
      reasons.sort(compareStrings);

      if (diagnostics.length >= DIAGNOSTIC_LIMIT) fail();
      diagnostics.push({
        code: 'incompatible-join-key',
        consumerId: consumer.id,
        schemaVersion: consumer.schemaVersion,
        left: snapshot(join.left, beforeLeft, afterLeft),
        right: snapshot(join.right, beforeRight, afterRight),
        reasons,
      });
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareStrings(a.consumerId, b.consumerId) ||
      compareStrings(a.left.event, b.left.event) ||
      compareStrings(a.left.path.join('\0'), b.left.path.join('\0')) ||
      compareStrings(a.right.event, b.right.event) ||
      compareStrings(a.right.path.join('\0'), b.right.path.join('\0')) ||
      compareStrings(a.code, b.code),
  );

  return {
    validatorVersion: LOG_CONSUMER_JOIN_KEY_DRIFT_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
