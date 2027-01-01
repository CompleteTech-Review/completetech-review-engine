/** Offline comparison of explicit two-field log combinations for retained consumers. */

export const LOG_CONSUMER_ENUM_COMBINATIONS_VERSION = '1.0.0';

export interface LogEnumPair {
  readonly first: string;
  readonly second: string;
}

export interface LogEnumCombinationObservation {
  readonly scope: string;
  readonly event: string;
  readonly firstField: string;
  readonly secondField: string;
  readonly allowedPairs: readonly LogEnumPair[];
}

export interface LogEnumProducerInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly observations: readonly LogEnumCombinationObservation[];
}

export interface LogEnumCombinationConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly scope: string;
  readonly event: string;
  readonly firstField: string;
  readonly secondField: string;
  readonly allowedPairs: readonly LogEnumPair[];
}

export interface LogConsumerEnumCombinationsInput {
  readonly before: LogEnumProducerInventory;
  readonly after: LogEnumProducerInventory;
  readonly consumers: readonly LogEnumCombinationConsumer[];
}

export type LogConsumerEnumCombinationsDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'rejected-pair';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly scope: string;
      readonly event: string;
      readonly firstField: string;
      readonly secondField: string;
      readonly firstValue: string;
      readonly secondValue: string;
      readonly state: 'existing-mismatch' | 'newly-incompatible';
    };

export interface LogConsumerEnumCombinationsResult {
  readonly validatorVersion: typeof LOG_CONSUMER_ENUM_COMBINATIONS_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogConsumerEnumCombinationsDiagnostic[];
}

const OBSERVATION_LIMIT = 10_000;
const CONSUMER_LIMIT = 1_000;
const PAIR_LIMIT = 100_000;
const DIAGNOSTIC_LIMIT = 20_000;
const VERSION = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const VALUE_LIMIT = 256;

function fail(): never {
  throw new Error('invalid input');
}

function isObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function tuple(...parts: string[]): string {
  return JSON.stringify(parts);
}

function normalizeFields(first: string, second: string, pairs: readonly LogEnumPair[]) {
  if (cmp(first, second) < 0) return { firstField: first, secondField: second, pairs };
  return {
    firstField: second,
    secondField: first,
    pairs: pairs.map(({ first: a, second: b }) => ({ first: b, second: a })),
  };
}

interface ValidObservation {
  readonly scope: string;
  readonly event: string;
  readonly firstField: string;
  readonly secondField: string;
  readonly allowedPairs: readonly LogEnumPair[];
  readonly pairKeys: ReadonlySet<string>;
}

interface ValidInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly observations: ReadonlyMap<string, ValidObservation>;
}

function validatePairs(
  value: unknown,
  counter: { count: number },
): {
  pairs: readonly LogEnumPair[];
  keys: ReadonlySet<string>;
} {
  if (!Array.isArray(value) || value.length > PAIR_LIMIT) fail();
  const pairs: LogEnumPair[] = [];
  const keys = new Set<string>();
  for (const pair of value) {
    if (
      ++counter.count > PAIR_LIMIT ||
      !isObject(pair) ||
      typeof pair.first !== 'string' ||
      pair.first.length > VALUE_LIMIT ||
      typeof pair.second !== 'string' ||
      pair.second.length > VALUE_LIMIT
    )
      fail();
    const key = tuple(pair.first, pair.second);
    if (keys.has(key)) fail();
    keys.add(key);
    pairs.push({ first: pair.first, second: pair.second });
  }
  return { pairs, keys };
}

function validateInventory(input: LogEnumProducerInventory): ValidInventory {
  if (
    !isObject(input) ||
    typeof input.complete !== 'boolean' ||
    typeof input.version !== 'string' ||
    !VERSION.test(input.version) ||
    !Array.isArray(input.observations) ||
    input.observations.length > OBSERVATION_LIMIT
  )
    fail();
  const observations = new Map<string, ValidObservation>();
  const count = { count: 0 };
  for (const item of input.observations) {
    if (
      !isObject(item) ||
      typeof item.scope !== 'string' ||
      !IDENTIFIER.test(item.scope) ||
      typeof item.event !== 'string' ||
      !IDENTIFIER.test(item.event) ||
      typeof item.firstField !== 'string' ||
      !IDENTIFIER.test(item.firstField) ||
      typeof item.secondField !== 'string' ||
      !IDENTIFIER.test(item.secondField) ||
      item.firstField === item.secondField
    )
      fail();
    const validated = validatePairs(item.allowedPairs, count);
    const normalized = normalizeFields(item.firstField, item.secondField, validated.pairs);
    const pairKeys = new Set(normalized.pairs.map((pair) => tuple(pair.first, pair.second)));
    const key = tuple(item.scope, item.event, normalized.firstField, normalized.secondField);
    if (observations.has(key)) fail();
    observations.set(key, {
      scope: item.scope,
      event: item.event,
      firstField: normalized.firstField,
      secondField: normalized.secondField,
      allowedPairs: normalized.pairs,
      pairKeys,
    });
  }
  return { complete: input.complete, version: input.version, observations };
}

function validateConsumers(input: readonly LogEnumCombinationConsumer[]): readonly (Omit<
  LogEnumCombinationConsumer,
  'firstField' | 'secondField' | 'allowedPairs'
> & {
  readonly firstField: string;
  readonly secondField: string;
  readonly allowedPairs: readonly LogEnumPair[];
  readonly pairKeys: ReadonlySet<string>;
})[] {
  if (!Array.isArray(input) || input.length > CONSUMER_LIMIT) fail();
  const ids = new Set<string>();
  const count = { count: 0 };
  return input.map((consumer) => {
    if (
      !isObject(consumer) ||
      typeof consumer.id !== 'string' ||
      !IDENTIFIER.test(consumer.id) ||
      ids.has(consumer.id) ||
      typeof consumer.schemaVersion !== 'string' ||
      !VERSION.test(consumer.schemaVersion) ||
      typeof consumer.scope !== 'string' ||
      !IDENTIFIER.test(consumer.scope) ||
      typeof consumer.event !== 'string' ||
      !IDENTIFIER.test(consumer.event) ||
      typeof consumer.firstField !== 'string' ||
      !IDENTIFIER.test(consumer.firstField) ||
      typeof consumer.secondField !== 'string' ||
      !IDENTIFIER.test(consumer.secondField) ||
      consumer.firstField === consumer.secondField
    )
      fail();
    ids.add(consumer.id);
    const validated = validatePairs(consumer.allowedPairs, count);
    const normalized = normalizeFields(consumer.firstField, consumer.secondField, validated.pairs);
    return {
      id: consumer.id,
      schemaVersion: consumer.schemaVersion,
      scope: consumer.scope,
      event: consumer.event,
      firstField: normalized.firstField,
      secondField: normalized.secondField,
      allowedPairs: normalized.pairs,
      pairKeys: new Set(normalized.pairs.map((pair) => tuple(pair.first, pair.second))),
    };
  });
}

/** Compares explicit pair observations without inspecting logs or deriving combinations. */
export function compareLogConsumerEnumCombinations(
  input: LogConsumerEnumCombinationsInput,
): LogConsumerEnumCombinationsResult {
  if (!isObject(input)) fail();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const consumers = validateConsumers(input.consumers);
  const base: Pick<
    LogConsumerEnumCombinationsResult,
    'validatorVersion' | 'beforeVersion' | 'afterVersion' | 'evidenceCeiling'
  > = {
    validatorVersion: LOG_CONSUMER_ENUM_COMBINATIONS_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    evidenceCeiling: 'static_tool' as const,
  };
  if (!before.complete || !after.complete) {
    return { ...base, status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] };
  }

  if (
    consumers.some((consumer) => {
      const key = tuple(consumer.scope, consumer.event, consumer.firstField, consumer.secondField);
      return !before.observations.has(key) || !after.observations.has(key);
    })
  ) {
    return { ...base, status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] };
  }

  const diagnostics: Extract<LogConsumerEnumCombinationsDiagnostic, { consumerId: string }>[] = [];
  for (const consumer of consumers) {
    const key = tuple(consumer.scope, consumer.event, consumer.firstField, consumer.secondField);
    const oldObservation = before.observations.get(key);
    const newObservation = after.observations.get(key);
    // Presence was validated above; retain the guard for safe narrowing.
    if (!oldObservation || !newObservation) fail();
    for (const pair of newObservation.allowedPairs) {
      const pairKey = tuple(pair.first, pair.second);
      if (consumer.pairKeys.has(pairKey)) continue;
      if (diagnostics.length >= DIAGNOSTIC_LIMIT) fail();
      diagnostics.push({
        code: 'rejected-pair',
        consumerId: consumer.id,
        schemaVersion: consumer.schemaVersion,
        scope: consumer.scope,
        event: consumer.event,
        firstField: consumer.firstField,
        secondField: consumer.secondField,
        firstValue: pair.first,
        secondValue: pair.second,
        state: oldObservation.pairKeys.has(pairKey) ? 'existing-mismatch' : 'newly-incompatible',
      });
    }
  }
  diagnostics.sort(
    (a, b) =>
      cmp(a.consumerId, b.consumerId) ||
      cmp(a.scope, b.scope) ||
      cmp(a.event, b.event) ||
      cmp(a.firstField, b.firstField) ||
      cmp(a.secondField, b.secondField) ||
      cmp(a.firstValue, b.firstValue) ||
      cmp(a.secondValue, b.secondValue),
  );
  return { ...base, status: 'complete', diagnostics };
}
