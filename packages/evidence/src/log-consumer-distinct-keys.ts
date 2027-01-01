/**
 * Offline comparison of normalized structured-log event variant domains against explicit
 * consumer deduplication keys. Reports only static_tool contract overlap; does not ingest
 * real logs or claim observed event loss.
 */
export const LOG_CONSUMER_DISTINCT_KEYS_VERSION = '1.0.0';

export const LOG_CONSUMER_DISTINCT_KEYS_LIMITS = {
  maxEvents: 1_000,
  maxVariantsPerEvent: 256,
  maxVariants: 10_000,
  maxFields: 10_000,
  maxDomainValuesPerField: 1_000,
  maxTotalDomainValues: 50_000,
  maxCorrelatedGroups: 1_000,
  maxConsumers: 1_000,
  maxKeys: 10_000,
  maxKeyComponents: 64,
  maxTotalKeyComponents: 20_000,
  maxStringValueLength: 128,
  maxDiagnostics: 2_000,
} as const;

export type LogDistinctKeyScalarValue =
  | { readonly type: 'string'; readonly value: string }
  | { readonly type: 'integer'; readonly value: number }
  | { readonly type: 'boolean'; readonly value: boolean };

export type LogDistinctKeyFieldDomain =
  | { readonly kind: 'finite'; readonly values: readonly LogDistinctKeyScalarValue[] }
  | { readonly kind: 'unbounded' };

export interface LogDistinctKeyField {
  readonly name: string;
  readonly required: boolean;
  readonly nullable: boolean;
  readonly domain: LogDistinctKeyFieldDomain;
}

export interface LogDistinctKeyVariant {
  readonly id: string;
  readonly fields: readonly LogDistinctKeyField[];
  /**
   * Optional groups of fields whose joint values are correlated rather than an independent
   * Cartesian product. Any deduplication key touching a field in a group is reported as
   * unsupported and inconclusive.
   */
  readonly correlatedFieldGroups?: readonly (readonly string[])[];
}

export interface LogDistinctKeyEvent {
  readonly name: string;
  readonly variants: readonly LogDistinctKeyVariant[];
}

export interface LogDistinctKeyInventory {
  readonly complete: boolean;
  readonly contract: {
    readonly version: string;
    readonly events: readonly LogDistinctKeyEvent[];
  };
}

export interface LogConsumerDeduplicationKey {
  readonly id: string;
  readonly event: string;
  /** Ordered component field names forming the consumer's deduplication key tuple. */
  readonly fields: readonly string[];
}

export interface LogConsumerDistinctKeysConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly keys: readonly LogConsumerDeduplicationKey[];
}

export interface LogConsumerDistinctKeysInput {
  readonly before: LogDistinctKeyInventory;
  readonly after: LogDistinctKeyInventory;
  readonly consumers: readonly LogConsumerDistinctKeysConsumer[];
  readonly maxDiagnostics?: number;
}

export type LogDistinctKeyWitnessComponent =
  | { readonly field: string; readonly valueType: 'null'; readonly value: null }
  | { readonly field: string; readonly valueType: 'boolean'; readonly value: boolean }
  | { readonly field: string; readonly valueType: 'integer'; readonly value: number }
  | { readonly field: string; readonly valueType: 'string'; readonly value: string };

export type LogConsumerDistinctKeysDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'missing-event';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly keyId: string;
      readonly event: string;
      readonly revision: 'before' | 'after';
    }
  | {
      readonly code: 'missing-required-field';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly keyId: string;
      readonly event: string;
      readonly variantId: string;
      readonly field: string;
      readonly revision: 'before' | 'after';
      readonly reason: 'missing-field' | 'optional-field';
    }
  | {
      readonly code: 'unsupported-correlated-domain';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly keyId: string;
      readonly event: string;
      readonly variantId: string;
      readonly fields: readonly string[];
      readonly revision: 'before' | 'after';
    }
  | {
      readonly code: 'unsupported-non-finite-domain';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly keyId: string;
      readonly event: string;
      readonly variantId: string;
      readonly field: string;
      readonly revision: 'before' | 'after';
    }
  | {
      readonly code: 'key-overlap';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly keyId: string;
      readonly event: string;
      readonly keyFields: readonly string[];
      readonly variants: readonly [string, string];
      readonly witness: readonly LogDistinctKeyWitnessComponent[];
    };

export interface LogConsumerDistinctKeysResult {
  readonly validatorVersion: typeof LOG_CONSUMER_DISTINCT_KEYS_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly truncated: boolean;
  readonly diagnostics: readonly LogConsumerDistinctKeysDiagnostic[];
}

const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const VERSION_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

type DomainElement =
  | { readonly valueType: 'null'; readonly value: null }
  | { readonly valueType: 'boolean'; readonly value: boolean }
  | { readonly valueType: 'integer'; readonly value: number }
  | { readonly valueType: 'string'; readonly value: string };

interface ValidField {
  readonly required: boolean;
  readonly effectiveDomain: Map<string, DomainElement> | undefined;
}

interface ValidVariant {
  readonly id: string;
  readonly fields: Map<string, ValidField>;
  readonly correlatedFields: Set<string>;
}

interface ValidInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly events: Map<string, Map<string, ValidVariant>>;
}

interface ValidKey {
  readonly id: string;
  readonly event: string;
  readonly fields: readonly string[];
}

interface ValidConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly keys: readonly ValidKey[];
}

function fail(): never {
  throw new Error('invalid input');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function assertKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): void {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail();
  }
  for (const key of required) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) fail();
  }
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function valueTypeRank(type: DomainElement['valueType']): number {
  switch (type) {
    case 'null':
      return 0;
    case 'boolean':
      return 1;
    case 'integer':
      return 2;
    case 'string':
      return 3;
  }
}

function compareDomainElements(a: DomainElement, b: DomainElement): number {
  const rankDiff = valueTypeRank(a.valueType) - valueTypeRank(b.valueType);
  if (rankDiff !== 0) return rankDiff;
  if (a.valueType === 'null') return 0;
  if (a.valueType === 'boolean' && b.valueType === 'boolean') {
    return Number(a.value) - Number(b.value);
  }
  if (a.valueType === 'integer' && b.valueType === 'integer') {
    return a.value < b.value ? -1 : a.value > b.value ? 1 : 0;
  }
  if (a.valueType === 'string' && b.valueType === 'string') {
    return compareStrings(a.value, b.value);
  }
  return 0;
}

function parseScalarValue(raw: unknown): { readonly key: string; readonly element: DomainElement } {
  if (!isPlainObject(raw)) fail();
  assertKeys(raw, ['type', 'value']);
  if (raw.type === 'string') {
    if (
      typeof raw.value !== 'string' ||
      raw.value.length > LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxStringValueLength ||
      CONTROL_CHARS.test(raw.value)
    )
      fail();
    return { key: `s:${raw.value}`, element: { valueType: 'string', value: raw.value } };
  }
  if (raw.type === 'integer') {
    if (typeof raw.value !== 'number' || !Number.isSafeInteger(raw.value)) fail();
    const normalized = raw.value === 0 ? 0 : raw.value;
    return {
      key: `i:${String(normalized)}`,
      element: { valueType: 'integer', value: normalized },
    };
  }
  if (raw.type === 'boolean') {
    if (typeof raw.value !== 'boolean') fail();
    return {
      key: raw.value ? 'b:1' : 'b:0',
      element: { valueType: 'boolean', value: raw.value },
    };
  }
  fail();
}

function validateInventory(raw: unknown): ValidInventory {
  if (!isPlainObject(raw)) fail();
  assertKeys(raw, ['complete', 'contract']);
  if (typeof raw.complete !== 'boolean' || !isPlainObject(raw.contract)) fail();

  const contract = raw.contract;
  assertKeys(contract, ['version', 'events']);
  if (
    typeof contract.version !== 'string' ||
    !VERSION_PATTERN.test(contract.version) ||
    !Array.isArray(contract.events) ||
    contract.events.length > LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxEvents
  )
    fail();

  const events = new Map<string, Map<string, ValidVariant>>();
  let variantCount = 0;
  let fieldCount = 0;
  let totalDomainValues = 0;
  let correlatedGroupCount = 0;

  for (const event of contract.events) {
    if (!isPlainObject(event)) fail();
    assertKeys(event, ['name', 'variants']);
    if (
      typeof event.name !== 'string' ||
      !IDENTIFIER_PATTERN.test(event.name) ||
      events.has(event.name) ||
      !Array.isArray(event.variants) ||
      event.variants.length === 0 ||
      event.variants.length > LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxVariantsPerEvent
    )
      fail();

    const variants = new Map<string, ValidVariant>();
    for (const variant of event.variants) {
      if (++variantCount > LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxVariants || !isPlainObject(variant))
        fail();
      assertKeys(variant, ['id', 'fields'], ['correlatedFieldGroups']);
      if (
        typeof variant.id !== 'string' ||
        !IDENTIFIER_PATTERN.test(variant.id) ||
        variants.has(variant.id) ||
        !Array.isArray(variant.fields)
      )
        fail();

      const fields = new Map<string, ValidField>();
      for (const field of variant.fields) {
        if (++fieldCount > LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxFields || !isPlainObject(field))
          fail();
        assertKeys(field, ['name', 'required', 'nullable', 'domain']);
        if (
          typeof field.name !== 'string' ||
          !IDENTIFIER_PATTERN.test(field.name) ||
          fields.has(field.name) ||
          typeof field.required !== 'boolean' ||
          typeof field.nullable !== 'boolean' ||
          !isPlainObject(field.domain)
        )
          fail();

        const domain = field.domain;
        let effectiveDomain: Map<string, DomainElement> | undefined;
        if (domain.kind === 'unbounded') {
          assertKeys(domain, ['kind']);
          effectiveDomain = undefined;
        } else if (domain.kind === 'finite') {
          assertKeys(domain, ['kind', 'values']);
          if (
            !Array.isArray(domain.values) ||
            domain.values.length > LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxDomainValuesPerField
          )
            fail();
          effectiveDomain = new Map<string, DomainElement>();
          for (const rawValue of domain.values) {
            if (++totalDomainValues > LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxTotalDomainValues)
              fail();
            const parsed = parseScalarValue(rawValue);
            if (effectiveDomain.has(parsed.key)) fail();
            effectiveDomain.set(parsed.key, parsed.element);
          }
          if (field.nullable) {
            effectiveDomain.set('n', { valueType: 'null', value: null });
          }
          if (effectiveDomain.size === 0) fail();
        } else {
          fail();
        }
        fields.set(field.name, { required: field.required, effectiveDomain });
      }

      const correlatedFields = new Set<string>();
      if (variant.correlatedFieldGroups !== undefined) {
        if (!Array.isArray(variant.correlatedFieldGroups)) fail();
        const seenGroups = new Set<string>();
        for (const group of variant.correlatedFieldGroups) {
          if (
            ++correlatedGroupCount > LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxCorrelatedGroups ||
            !Array.isArray(group) ||
            group.length < 2 ||
            group.length > LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxKeyComponents
          )
            fail();
          const groupFields = new Set<string>();
          for (const name of group) {
            if (
              typeof name !== 'string' ||
              !IDENTIFIER_PATTERN.test(name) ||
              groupFields.has(name) ||
              !fields.has(name)
            )
              fail();
            groupFields.add(name);
            correlatedFields.add(name);
          }
          const canonicalGroup = [...groupFields].sort(compareStrings).join('\0');
          if (seenGroups.has(canonicalGroup)) fail();
          seenGroups.add(canonicalGroup);
        }
      }

      variants.set(variant.id, { id: variant.id, fields, correlatedFields });
    }
    events.set(event.name, variants);
  }

  return { complete: raw.complete, version: contract.version, events };
}

function validateConsumers(raw: unknown): readonly ValidConsumer[] {
  if (!Array.isArray(raw) || raw.length > LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxConsumers) fail();
  const consumerIds = new Set<string>();
  const consumers: ValidConsumer[] = [];
  let keyCount = 0;
  let componentCount = 0;

  for (const consumer of raw) {
    if (!isPlainObject(consumer)) fail();
    assertKeys(consumer, ['id', 'schemaVersion', 'keys']);
    if (
      typeof consumer.id !== 'string' ||
      !IDENTIFIER_PATTERN.test(consumer.id) ||
      consumerIds.has(consumer.id) ||
      typeof consumer.schemaVersion !== 'string' ||
      !VERSION_PATTERN.test(consumer.schemaVersion) ||
      !Array.isArray(consumer.keys)
    )
      fail();
    consumerIds.add(consumer.id);

    const keyIds = new Set<string>();
    const keys: ValidKey[] = [];
    for (const key of consumer.keys) {
      if (++keyCount > LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxKeys || !isPlainObject(key)) fail();
      assertKeys(key, ['id', 'event', 'fields']);
      if (
        typeof key.id !== 'string' ||
        !IDENTIFIER_PATTERN.test(key.id) ||
        keyIds.has(key.id) ||
        typeof key.event !== 'string' ||
        !IDENTIFIER_PATTERN.test(key.event) ||
        !Array.isArray(key.fields) ||
        key.fields.length === 0 ||
        key.fields.length > LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxKeyComponents
      )
        fail();
      keyIds.add(key.id);

      const fieldSet = new Set<string>();
      const fieldNames: string[] = [];
      for (const fieldName of key.fields) {
        if (
          ++componentCount > LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxTotalKeyComponents ||
          typeof fieldName !== 'string' ||
          !IDENTIFIER_PATTERN.test(fieldName) ||
          fieldSet.has(fieldName)
        )
          fail();
        fieldSet.add(fieldName);
        fieldNames.push(fieldName);
      }
      keys.push({ id: key.id, event: key.event, fields: fieldNames });
    }
    keys.sort((a, b) => compareStrings(a.id, b.id));
    consumers.push({ id: consumer.id, schemaVersion: consumer.schemaVersion, keys });
  }
  consumers.sort((a, b) => compareStrings(a.id, b.id));
  return consumers;
}

function intersectComponent(
  left: Map<string, DomainElement>,
  right: Map<string, DomainElement>,
): DomainElement | undefined {
  const [smaller, larger] = left.size <= right.size ? [left, right] : [right, left];
  let best: DomainElement | undefined;
  for (const [key, element] of smaller) {
    if (!larger.has(key)) continue;
    if (best === undefined || compareDomainElements(element, best) < 0) {
      best = element;
    }
  }
  return best;
}

function toWitnessComponent(field: string, element: DomainElement): LogDistinctKeyWitnessComponent {
  switch (element.valueType) {
    case 'null':
      return { field, valueType: 'null', value: null };
    case 'boolean':
      return { field, valueType: 'boolean', value: element.value };
    case 'integer':
      return { field, valueType: 'integer', value: element.value };
    case 'string':
      return { field, valueType: 'string', value: element.value };
  }
}

function intersectKey(
  left: ValidVariant,
  right: ValidVariant,
  keyFields: readonly string[],
): readonly LogDistinctKeyWitnessComponent[] | undefined {
  const witness: LogDistinctKeyWitnessComponent[] = [];
  for (const fieldName of keyFields) {
    const leftDomain = left.fields.get(fieldName)?.effectiveDomain;
    const rightDomain = right.fields.get(fieldName)?.effectiveDomain;
    if (!leftDomain || !rightDomain) return undefined;
    const common = intersectComponent(leftDomain, rightDomain);
    if (!common) return undefined;
    witness.push(toWitnessComponent(fieldName, common));
  }
  return witness;
}

type VariantBlocker = Extract<
  LogConsumerDistinctKeysDiagnostic,
  {
    code:
      'missing-required-field' | 'unsupported-correlated-domain' | 'unsupported-non-finite-domain';
  }
>;

function inspectVariant(
  consumer: ValidConsumer,
  key: ValidKey,
  variant: ValidVariant,
  revision: 'before' | 'after',
): VariantBlocker[] {
  const blockers: VariantBlocker[] = [];
  const correlatedKeyFields: string[] = [];
  for (const fieldName of key.fields) {
    const field = variant.fields.get(fieldName);
    if (!field) {
      blockers.push({
        code: 'missing-required-field',
        consumerId: consumer.id,
        schemaVersion: consumer.schemaVersion,
        keyId: key.id,
        event: key.event,
        variantId: variant.id,
        field: fieldName,
        revision,
        reason: 'missing-field',
      });
      continue;
    }
    if (!field.required) {
      blockers.push({
        code: 'missing-required-field',
        consumerId: consumer.id,
        schemaVersion: consumer.schemaVersion,
        keyId: key.id,
        event: key.event,
        variantId: variant.id,
        field: fieldName,
        revision,
        reason: 'optional-field',
      });
      continue;
    }
    if (field.effectiveDomain === undefined) {
      blockers.push({
        code: 'unsupported-non-finite-domain',
        consumerId: consumer.id,
        schemaVersion: consumer.schemaVersion,
        keyId: key.id,
        event: key.event,
        variantId: variant.id,
        field: fieldName,
        revision,
      });
    }
    if (variant.correlatedFields.has(fieldName)) {
      correlatedKeyFields.push(fieldName);
    }
  }
  if (correlatedKeyFields.length > 0) {
    blockers.push({
      code: 'unsupported-correlated-domain',
      consumerId: consumer.id,
      schemaVersion: consumer.schemaVersion,
      keyId: key.id,
      event: key.event,
      variantId: variant.id,
      fields: correlatedKeyFields,
      revision,
    });
  }
  return blockers;
}

/**
 * Compares two caller-normalized structured-log contract inventories against explicit
 * consumer deduplication keys. Intersects finite component domains by type and value
 * without enumerating the Cartesian product.
 */
export function compareLogConsumerDistinctKeys(
  input: LogConsumerDistinctKeysInput,
): LogConsumerDistinctKeysResult {
  if (!isPlainObject(input)) fail();
  assertKeys(input, ['before', 'after', 'consumers'], ['maxDiagnostics']);

  let maxDiagnostics: number = LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxDiagnostics;
  if (input.maxDiagnostics !== undefined) {
    if (
      typeof input.maxDiagnostics !== 'number' ||
      !Number.isSafeInteger(input.maxDiagnostics) ||
      input.maxDiagnostics < 1 ||
      input.maxDiagnostics > LOG_CONSUMER_DISTINCT_KEYS_LIMITS.maxDiagnostics
    )
      fail();
    maxDiagnostics = input.maxDiagnostics;
  }

  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const consumers = validateConsumers(input.consumers);

  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOG_CONSUMER_DISTINCT_KEYS_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      truncated: false,
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: LogConsumerDistinctKeysDiagnostic[] = [];
  let hasInconclusive = false;
  let truncated = false;

  const emit = (diagnostic: LogConsumerDistinctKeysDiagnostic): boolean => {
    if (diagnostics.length >= maxDiagnostics) {
      truncated = true;
      hasInconclusive = true;
      return false;
    }
    diagnostics.push(diagnostic);
    return true;
  };

  for (const consumer of consumers) {
    for (const key of consumer.keys) {
      const beforeEvent = before.events.get(key.event);
      const afterEvent = after.events.get(key.event);
      if (!beforeEvent || !afterEvent) {
        hasInconclusive = true;
        if (!beforeEvent) {
          if (
            !emit({
              code: 'missing-event',
              consumerId: consumer.id,
              schemaVersion: consumer.schemaVersion,
              keyId: key.id,
              event: key.event,
              revision: 'before',
            })
          )
            break;
        }
        if (!afterEvent) {
          if (
            !emit({
              code: 'missing-event',
              consumerId: consumer.id,
              schemaVersion: consumer.schemaVersion,
              keyId: key.id,
              event: key.event,
              revision: 'after',
            })
          )
            break;
        }
        continue;
      }

      const afterVariantIds = [...afterEvent.keys()].sort(compareStrings);
      const evaluableSharedIds: string[] = [];
      const blockers: VariantBlocker[] = [];

      for (const variantId of afterVariantIds) {
        const afterVariant = afterEvent.get(variantId)!;
        const beforeVariant = beforeEvent.get(variantId);
        const beforeBlockers = beforeVariant
          ? inspectVariant(consumer, key, beforeVariant, 'before')
          : [];
        const afterBlockers = inspectVariant(consumer, key, afterVariant, 'after');

        if (beforeBlockers.length > 0 || afterBlockers.length > 0) {
          hasInconclusive = true;
          blockers.push(...beforeBlockers, ...afterBlockers);
        } else if (beforeVariant) {
          evaluableSharedIds.push(variantId);
        }
      }

      for (let i = 0; i < evaluableSharedIds.length && !truncated; i++) {
        const leftId = evaluableSharedIds[i]!;
        const beforeLeft = beforeEvent.get(leftId)!;
        const afterLeft = afterEvent.get(leftId)!;
        for (let j = i + 1; j < evaluableSharedIds.length && !truncated; j++) {
          const rightId = evaluableSharedIds[j]!;
          const beforeRight = beforeEvent.get(rightId)!;
          if (intersectKey(beforeLeft, beforeRight, key.fields) !== undefined) continue;
          const afterRight = afterEvent.get(rightId)!;
          const witness = intersectKey(afterLeft, afterRight, key.fields);
          if (witness === undefined) continue;
          emit({
            code: 'key-overlap',
            consumerId: consumer.id,
            schemaVersion: consumer.schemaVersion,
            keyId: key.id,
            event: key.event,
            keyFields: [...key.fields],
            variants: [leftId, rightId],
            witness,
          });
        }
      }

      for (const blocker of blockers) {
        if (!emit(blocker)) break;
      }
      if (truncated) break;
    }
    if (truncated) break;
  }

  return {
    validatorVersion: LOG_CONSUMER_DISTINCT_KEYS_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: hasInconclusive || truncated ? 'inconclusive' : 'complete',
    evidenceCeiling: 'static_tool',
    truncated,
    diagnostics,
  };
}
