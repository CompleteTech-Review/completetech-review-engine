/**
 * Offline detection of composite key delimiter collisions across bounded
 * enumerated domains of structured log fields.
 */
export const LOG_CONSUMER_DELIMITER_CONFLICTS_VERSION = '1.0.0';
export const LOG_CONSUMER_DELIMITER_MAX_PRODUCT_SIZE = 4_096;

export type LogConsumerCompositeEncoding = 'unescaped-join' | 'escaped-join' | 'unknown';

export interface LogConsumerCompositeKeyField {
  /** Logical field identifier. */
  readonly id: string;
  /** Bounded enumerated domain of distinct allowed string values. */
  readonly values: readonly string[];
}

export interface LogConsumerCompositeKeyContract {
  readonly id: string;
  readonly schemaVersion: string;
  readonly encoding: LogConsumerCompositeEncoding;
  /** Non-empty literal separator used to join field values. */
  readonly separator: string;
  /** Explicitly ordered fields forming the composite key. */
  readonly fields: readonly LogConsumerCompositeKeyField[];
}

export interface LogConsumerDelimiterSnapshot {
  readonly complete: boolean;
  readonly version: string;
  readonly consumers: readonly LogConsumerCompositeKeyContract[];
}

export interface LogConsumerDelimiterConflictsInput {
  readonly before: LogConsumerDelimiterSnapshot;
  readonly after: LogConsumerDelimiterSnapshot;
}

export interface LogConsumerDelimiterWitnessEntry {
  readonly fieldIndex: number;
  readonly optionIndex: number;
}

export interface LogConsumerDelimiterWitnessTuple {
  readonly entries: readonly LogConsumerDelimiterWitnessEntry[];
}

export interface LogConsumerDelimiterCollisionWitness {
  readonly first: LogConsumerDelimiterWitnessTuple;
  readonly second: LogConsumerDelimiterWitnessTuple;
}

export type LogConsumerDelimiterInconclusiveReason =
  'unknown-encoding' | 'unknown-prior-encoding' | 'product-size-limit' | 'prior-product-size-limit';

export type LogConsumerDelimiterDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'inconclusive';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly reason: LogConsumerDelimiterInconclusiveReason;
    }
  | {
      readonly code: 'collision-introduced' | 'collision-existing';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly witness: LogConsumerDelimiterCollisionWitness;
    };

export interface LogConsumerDelimiterConflictsResult {
  readonly validatorVersion: typeof LOG_CONSUMER_DELIMITER_CONFLICTS_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogConsumerDelimiterDiagnostic[];
}

const MAX_CONSUMERS = 1_000;
const MAX_FIELDS = 32;
const MAX_DOMAIN_VALUES = 64;
const MAX_VALUE_LENGTH = 256;
const MAX_SEPARATOR_LENGTH = 16;
const MAX_DIAGNOSTICS = 20_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const VERSION = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const ENCODINGS = new Set<string>(['unescaped-join', 'escaped-join', 'unknown']);

function invalid(): never {
  throw new Error('invalid input');
}

function plain(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

interface ValidField {
  readonly id: string;
  readonly values: readonly string[];
}

interface ValidContract {
  readonly id: string;
  readonly schemaVersion: string;
  readonly encoding: LogConsumerCompositeEncoding;
  readonly separator: string;
  readonly fields: readonly ValidField[];
}

interface ValidSnapshot {
  readonly complete: boolean;
  readonly version: string;
  readonly consumers: Map<string, ValidContract>;
}

function validateSnapshot(value: unknown): ValidSnapshot {
  if (!plain(value) || typeof value.complete !== 'boolean') invalid();
  if (
    typeof value.version !== 'string' ||
    !VERSION.test(value.version) ||
    !Array.isArray(value.consumers) ||
    value.consumers.length > MAX_CONSUMERS
  ) {
    invalid();
  }

  const consumers = new Map<string, ValidContract>();
  for (const rawConsumer of value.consumers) {
    if (
      !plain(rawConsumer) ||
      typeof rawConsumer.id !== 'string' ||
      !IDENTIFIER.test(rawConsumer.id) ||
      consumers.has(rawConsumer.id) ||
      typeof rawConsumer.schemaVersion !== 'string' ||
      !VERSION.test(rawConsumer.schemaVersion) ||
      typeof rawConsumer.encoding !== 'string' ||
      !ENCODINGS.has(rawConsumer.encoding) ||
      typeof rawConsumer.separator !== 'string' ||
      rawConsumer.separator.length === 0 ||
      rawConsumer.separator.length > MAX_SEPARATOR_LENGTH ||
      !Array.isArray(rawConsumer.fields) ||
      rawConsumer.fields.length === 0 ||
      rawConsumer.fields.length > MAX_FIELDS
    ) {
      invalid();
    }

    const fieldIds = new Set<string>();
    const fields: ValidField[] = [];
    for (const rawField of rawConsumer.fields) {
      if (
        !plain(rawField) ||
        typeof rawField.id !== 'string' ||
        !IDENTIFIER.test(rawField.id) ||
        fieldIds.has(rawField.id) ||
        !Array.isArray(rawField.values) ||
        rawField.values.length === 0 ||
        rawField.values.length > MAX_DOMAIN_VALUES
      ) {
        invalid();
      }
      fieldIds.add(rawField.id);

      const seenValues = new Set<string>();
      const values: string[] = [];
      for (const rawValue of rawField.values) {
        if (
          typeof rawValue !== 'string' ||
          rawValue.length > MAX_VALUE_LENGTH ||
          seenValues.has(rawValue)
        ) {
          invalid();
        }
        seenValues.add(rawValue);
        values.push(rawValue);
      }
      fields.push({ id: rawField.id, values });
    }

    consumers.set(rawConsumer.id, {
      id: rawConsumer.id,
      schemaVersion: rawConsumer.schemaVersion,
      encoding: rawConsumer.encoding as LogConsumerCompositeEncoding,
      separator: rawConsumer.separator,
      fields,
    });
  }

  return { complete: value.complete, version: value.version, consumers };
}

function computeBoundedProduct(fields: readonly ValidField[]): number | undefined {
  let product = 1;
  for (const field of fields) {
    if (product > Math.floor(LOG_CONSUMER_DELIMITER_MAX_PRODUCT_SIZE / field.values.length)) {
      return undefined;
    }
    product *= field.values.length;
  }
  return product;
}

function toWitnessTuple(indices: readonly number[]): LogConsumerDelimiterWitnessTuple {
  return {
    entries: indices.map((optionIndex, fieldIndex) => ({ fieldIndex, optionIndex })),
  };
}

function findUnescapedJoinCollision(
  contract: ValidContract,
): LogConsumerDelimiterCollisionWitness | undefined {
  const fields = contract.fields;
  const separator = contract.separator;
  const seenKeys = new Map<string, number[]>();
  const current = new Array<number>(fields.length).fill(0);
  const parts = new Array<string>(fields.length).fill('');

  const search = (fieldIndex: number): LogConsumerDelimiterCollisionWitness | undefined => {
    const field = fields[fieldIndex]!;
    for (let optionIndex = 0; optionIndex < field.values.length; optionIndex += 1) {
      current[fieldIndex] = optionIndex;
      parts[fieldIndex] = field.values[optionIndex]!;
      if (fieldIndex === fields.length - 1) {
        const key = parts.join(separator);
        const existing = seenKeys.get(key);
        if (existing !== undefined) {
          return {
            first: toWitnessTuple(existing),
            second: toWitnessTuple(current),
          };
        }
        seenKeys.set(key, current.slice());
      } else {
        const found = search(fieldIndex + 1);
        if (found !== undefined) return found;
      }
    }
    return undefined;
  };

  return search(0);
}

/**
 * Compares prior and current composite key contracts to detect newly introduced
 * or pre-existing unescaped delimiter collisions. Witnesses contain only field
 * and option indices; field values and joined keys are never returned.
 */
export function compareLogConsumerDelimiterConflicts(
  input: LogConsumerDelimiterConflictsInput,
): LogConsumerDelimiterConflictsResult {
  if (!plain(input)) invalid();
  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);

  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOG_CONSUMER_DELIMITER_CONFLICTS_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: LogConsumerDelimiterDiagnostic[] = [];
  let hasInconclusive = false;
  const afterContracts = [...after.consumers.values()].sort((a, b) => compareStrings(a.id, b.id));

  for (const current of afterContracts) {
    if (current.encoding === 'escaped-join') continue;
    if (diagnostics.length >= MAX_DIAGNOSTICS) invalid();

    if (current.encoding === 'unknown') {
      hasInconclusive = true;
      diagnostics.push({
        code: 'inconclusive',
        consumerId: current.id,
        schemaVersion: current.schemaVersion,
        reason: 'unknown-encoding',
      });
      continue;
    }

    if (computeBoundedProduct(current.fields) === undefined) {
      hasInconclusive = true;
      diagnostics.push({
        code: 'inconclusive',
        consumerId: current.id,
        schemaVersion: current.schemaVersion,
        reason: 'product-size-limit',
      });
      continue;
    }

    const afterWitness = findUnescapedJoinCollision(current);
    if (afterWitness === undefined) continue;

    const prior = before.consumers.get(current.id);
    if (prior === undefined || prior.encoding === 'escaped-join') {
      diagnostics.push({
        code: 'collision-introduced',
        consumerId: current.id,
        schemaVersion: current.schemaVersion,
        witness: afterWitness,
      });
      continue;
    }

    if (prior.encoding === 'unknown') {
      hasInconclusive = true;
      diagnostics.push({
        code: 'inconclusive',
        consumerId: current.id,
        schemaVersion: current.schemaVersion,
        reason: 'unknown-prior-encoding',
      });
      continue;
    }

    if (computeBoundedProduct(prior.fields) === undefined) {
      hasInconclusive = true;
      diagnostics.push({
        code: 'inconclusive',
        consumerId: current.id,
        schemaVersion: current.schemaVersion,
        reason: 'prior-product-size-limit',
      });
      continue;
    }

    const beforeWitness = findUnescapedJoinCollision(prior);
    diagnostics.push({
      code: beforeWitness !== undefined ? 'collision-existing' : 'collision-introduced',
      consumerId: current.id,
      schemaVersion: current.schemaVersion,
      witness: afterWitness,
    });
  }

  return {
    validatorVersion: LOG_CONSUMER_DELIMITER_CONFLICTS_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: hasInconclusive ? 'inconclusive' : 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
