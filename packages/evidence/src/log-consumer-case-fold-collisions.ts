/** Offline check for newly ambiguous nested log keys under ASCII case-insensitive matching. */
import type {
  StructuredLogNestedField,
  StructuredLogNestedInventory,
} from './structured-log-nested-fields.js';

export const LOG_CONSUMER_CASE_FOLD_COLLISIONS_VERSION = '1.0.0';

export type LogConsumerCaseFoldKeyMatching = 'exact' | 'ascii-case-insensitive';

export interface LogConsumerCaseFoldSubscription {
  readonly event: string;
  readonly path: readonly string[];
}

export interface LogConsumerCaseFoldConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly keyMatching: LogConsumerCaseFoldKeyMatching;
  readonly subscriptions: readonly LogConsumerCaseFoldSubscription[];
}

export interface LogConsumerCaseFoldCollisionsInput {
  readonly before: StructuredLogNestedInventory;
  readonly after: StructuredLogNestedInventory;
  readonly consumers: readonly LogConsumerCaseFoldConsumer[];
}

export type LogConsumerCaseFoldCollisionsDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'newly-ambiguous-field';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly path: readonly string[];
      readonly collisionPath: readonly string[];
      readonly spellings: readonly string[];
    };

export interface LogConsumerCaseFoldCollisionsResult {
  readonly validatorVersion: typeof LOG_CONSUMER_CASE_FOLD_COLLISIONS_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogConsumerCaseFoldCollisionsDiagnostic[];
}

const MAX_EVENTS = 1_000;
const MAX_FIELDS = 10_000;
const MAX_DEPTH = 8;
const MAX_CONSUMERS = 1_000;
const MAX_SUBSCRIPTIONS = 10_000;
const MAX_DIAGNOSTICS = 20_000;
const VERSION_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const PRIMITIVES = new Set<string>(['string', 'number', 'boolean']);
const KEY_MATCHING = new Set<string>(['exact', 'ascii-case-insensitive']);

interface ValidField {
  readonly name: string;
  readonly type: StructuredLogNestedField['type'];
  readonly required: boolean;
  readonly properties?: ValidFieldMap;
}

interface ValidFieldMap {
  readonly exact: Map<string, ValidField>;
  readonly folded: Map<string, ValidField[]>;
}

interface ValidInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly events: Map<string, ValidFieldMap>;
}

interface ValidConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly keyMatching: LogConsumerCaseFoldKeyMatching;
  readonly subscriptions: readonly LogConsumerCaseFoldSubscription[];
}

function invalid(): never {
  throw new Error('invalid input');
}

function plainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function asciiLower(value: string): string {
  let result = '';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    result += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : value[index]!;
  }
  return result;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePaths(a: readonly string[], b: readonly string[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const compared = compareStrings(a[index]!, b[index]!);
    if (compared) return compared;
  }
  return a.length - b.length;
}

function validateFields(value: unknown, depth: number, counter: { count: number }): ValidFieldMap {
  if (!Array.isArray(value) || depth > MAX_DEPTH) invalid();
  const exact = new Map<string, ValidField>();
  const folded = new Map<string, ValidField[]>();
  for (const field of value) {
    if (++counter.count > MAX_FIELDS) invalid();
    if (
      !plainObject(field) ||
      typeof field.name !== 'string' ||
      !IDENTIFIER_PATTERN.test(field.name) ||
      exact.has(field.name) ||
      typeof field.required !== 'boolean' ||
      typeof field.type !== 'string'
    )
      invalid();

    let validated: ValidField;
    if (field.type === 'object') {
      if (!Object.hasOwn(field, 'properties')) invalid();
      validated = {
        name: field.name,
        type: 'object',
        required: field.required,
        properties: validateFields(field.properties, depth + 1, counter),
      };
    } else {
      if (!PRIMITIVES.has(field.type) || Object.hasOwn(field, 'properties')) invalid();
      validated = {
        name: field.name,
        type: field.type as StructuredLogNestedField['type'],
        required: field.required,
      };
    }
    exact.set(validated.name, validated);
    const key = asciiLower(validated.name);
    const group = folded.get(key);
    if (group) group.push(validated);
    else folded.set(key, [validated]);
  }
  return { exact, folded };
}

function validateInventory(value: unknown): ValidInventory {
  if (!plainObject(value) || typeof value.complete !== 'boolean' || !plainObject(value.contract))
    invalid();
  const contract = value.contract;
  if (
    typeof contract.version !== 'string' ||
    !VERSION_PATTERN.test(contract.version) ||
    !Array.isArray(contract.events) ||
    contract.events.length > MAX_EVENTS
  )
    invalid();

  const events = new Map<string, ValidFieldMap>();
  const counter = { count: 0 };
  for (const event of contract.events) {
    if (
      !plainObject(event) ||
      typeof event.name !== 'string' ||
      !IDENTIFIER_PATTERN.test(event.name) ||
      events.has(event.name)
    )
      invalid();
    events.set(event.name, validateFields(event.fields, 1, counter));
  }
  return { complete: value.complete, version: contract.version, events };
}

function validateConsumers(value: unknown): readonly ValidConsumer[] {
  if (!Array.isArray(value) || value.length > MAX_CONSUMERS) invalid();
  const ids = new Set<string>();
  let subscriptionCount = 0;
  const consumers: ValidConsumer[] = [];
  for (const consumer of value) {
    if (
      !plainObject(consumer) ||
      typeof consumer.id !== 'string' ||
      !IDENTIFIER_PATTERN.test(consumer.id) ||
      ids.has(consumer.id) ||
      typeof consumer.schemaVersion !== 'string' ||
      !VERSION_PATTERN.test(consumer.schemaVersion) ||
      typeof consumer.keyMatching !== 'string' ||
      !KEY_MATCHING.has(consumer.keyMatching) ||
      !Array.isArray(consumer.subscriptions)
    )
      invalid();
    ids.add(consumer.id);
    const seen = new Set<string>();
    const subscriptions: LogConsumerCaseFoldSubscription[] = [];
    for (const subscription of consumer.subscriptions) {
      if (
        ++subscriptionCount > MAX_SUBSCRIPTIONS ||
        !plainObject(subscription) ||
        typeof subscription.event !== 'string' ||
        !IDENTIFIER_PATTERN.test(subscription.event) ||
        !Array.isArray(subscription.path) ||
        subscription.path.length < 1 ||
        subscription.path.length > MAX_DEPTH ||
        subscription.path.some((part) => typeof part !== 'string' || !IDENTIFIER_PATTERN.test(part))
      )
        invalid();
      const key = `${subscription.event}\0${JSON.stringify(subscription.path)}`;
      if (seen.has(key)) invalid();
      seen.add(key);
      subscriptions.push({ event: subscription.event, path: [...(subscription.path as string[])] });
    }
    consumers.push({
      id: consumer.id,
      schemaVersion: consumer.schemaVersion,
      keyMatching: consumer.keyMatching as LogConsumerCaseFoldKeyMatching,
      subscriptions,
    });
  }
  return consumers;
}

/**
 * Compares nested structured log declarations for consumers that explicitly opt in
 * to ASCII case-insensitive key matching. Never reads log payloads or runs tools.
 */
export function compareLogConsumerCaseFoldCollisions(
  input: LogConsumerCaseFoldCollisionsInput,
): LogConsumerCaseFoldCollisionsResult {
  if (!plainObject(input)) invalid();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const consumers = validateConsumers(input.consumers);

  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOG_CONSUMER_CASE_FOLD_COLLISIONS_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: LogConsumerCaseFoldCollisionsDiagnostic[] = [];
  const push = (diagnostic: LogConsumerCaseFoldCollisionsDiagnostic) => {
    if (diagnostics.length >= MAX_DIAGNOSTICS) invalid();
    diagnostics.push(diagnostic);
  };

  for (const consumer of consumers) {
    if (consumer.keyMatching !== 'ascii-case-insensitive') continue;
    for (const subscription of consumer.subscriptions) {
      let afterScope: ValidFieldMap | undefined = after.events.get(subscription.event);
      if (!afterScope) continue;
      let beforeScope: ValidFieldMap | undefined = before.events.get(subscription.event);

      for (let depth = 0; depth < subscription.path.length; depth += 1) {
        const folded = asciiLower(subscription.path[depth]!);
        const afterMatches: readonly ValidField[] | undefined = afterScope.folded.get(folded);
        if (!afterMatches || afterMatches.length === 0) break;

        const beforeMatches: readonly ValidField[] | undefined = beforeScope?.folded.get(folded);
        if (afterMatches.length > 1) {
          if (!beforeMatches || beforeMatches.length < 2) {
            push({
              code: 'newly-ambiguous-field',
              consumerId: consumer.id,
              schemaVersion: consumer.schemaVersion,
              event: subscription.event,
              path: [...subscription.path],
              collisionPath: subscription.path.slice(0, depth + 1),
              spellings: afterMatches.map((field) => field.name).sort(compareStrings),
            });
          }
          break;
        }

        const nextAfter: ValidField = afterMatches[0]!;
        if (depth === subscription.path.length - 1 || nextAfter.type !== 'object') break;
        afterScope = nextAfter.properties;
        if (!afterScope) break;

        if (beforeMatches && beforeMatches.length === 1 && beforeMatches[0]!.type === 'object') {
          beforeScope = beforeMatches[0]!.properties;
        } else {
          beforeScope = undefined;
        }
      }
    }
  }

  diagnostics.sort((a, b) => {
    if (a.code === 'inconclusive' || b.code === 'inconclusive') {
      return compareStrings(a.code, b.code);
    }
    return (
      compareStrings(a.event, b.event) ||
      comparePaths(a.path, b.path) ||
      compareStrings(a.consumerId, b.consumerId) ||
      comparePaths(a.collisionPath, b.collisionPath) ||
      comparePaths(a.spellings, b.spellings)
    );
  });

  return {
    validatorVersion: LOG_CONSUMER_CASE_FOLD_COLLISIONS_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
