/** Offline comparison of declared log field type sets per event variant. */
import { assertProvenance, type TrustedToolProvenance } from './sarif.js';

export const LOG_FIELD_TYPE_VARIANT_LOSS_VERSION = '1.0.0';

export type LogFieldValueType = 'string' | 'number' | 'boolean' | 'null' | 'object';
export type LogFieldWitnessType = LogFieldValueType | 'missing';
export type LogFieldTypeEvidenceLevel = 'static_tool' | 'model_inferred';

export interface LogVariantField {
  readonly name: string;
  readonly types: readonly LogFieldValueType[];
  readonly required: boolean;
  readonly properties?: readonly LogVariantField[];
}

export interface LogFieldTypeVariant {
  readonly discriminatorValue: string;
  readonly fields: readonly LogVariantField[];
}

export interface LogFieldTypeVariantEvent {
  readonly name: string;
  readonly variants: readonly LogFieldTypeVariant[];
}

export interface LogFieldTypeVariantContract {
  readonly version: string;
  readonly events: readonly LogFieldTypeVariantEvent[];
}

export interface LogFieldTypeVariantInventory {
  readonly complete: boolean;
  readonly contract: LogFieldTypeVariantContract;
}

export interface LogFieldTypeVariantRevision {
  readonly producer: LogFieldTypeVariantInventory;
  readonly consumer: LogFieldTypeVariantInventory;
}

export interface LogFieldTypeVariantLossInput {
  readonly before: LogFieldTypeVariantRevision;
  readonly after: LogFieldTypeVariantRevision;
  readonly provenance?: TrustedToolProvenance;
}

export type LogFieldTypeVariantLossDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'lost-accepted-type' | 'producer-stopped-type';
      readonly event: string;
      readonly discriminatorValue: string;
      readonly path: readonly string[];
      readonly witnessType: LogFieldWitnessType;
      readonly evidenceLevel: LogFieldTypeEvidenceLevel;
    };

export interface LogFieldTypeVariantLossResult {
  readonly validatorVersion: typeof LOG_FIELD_TYPE_VARIANT_LOSS_VERSION;
  readonly beforeProducerVersion: string;
  readonly afterProducerVersion: string;
  readonly beforeConsumerVersion: string;
  readonly afterConsumerVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: LogFieldTypeEvidenceLevel;
  readonly diagnostics: readonly LogFieldTypeVariantLossDiagnostic[];
}

const MAX_EVENTS = 1_000;
const MAX_VARIANTS = 10_000;
const MAX_FIELDS = 10_000;
const MAX_DEPTH = 8;
const MAX_DIAGNOSTICS = 20_000;
const VERSION_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const DISCRIMINATOR_VALUE_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const VALUE_TYPES = new Set<string>(['string', 'number', 'boolean', 'null', 'object']);

type FieldMap = Map<string, ValidField>;
interface ValidField {
  readonly effectiveTypes: ReadonlySet<LogFieldWitnessType>;
  readonly properties?: FieldMap;
}
type VariantMap = Map<string, FieldMap>;
interface ValidInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly events: Map<string, VariantMap>;
}

function invalid(): never {
  throw new Error('invalid input');
}

function plainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    const order = compareStrings(a[i]!, b[i]!);
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

function validateFields(value: unknown, depth: number, counter: { count: number }): FieldMap {
  if (!Array.isArray(value) || depth > MAX_DEPTH) invalid();
  const fields: FieldMap = new Map();
  for (const field of value) {
    if (++counter.count > MAX_FIELDS) invalid();
    if (
      !plainObject(field) ||
      typeof field.name !== 'string' ||
      !IDENTIFIER_PATTERN.test(field.name) ||
      fields.has(field.name) ||
      typeof field.required !== 'boolean' ||
      !Array.isArray(field.types) ||
      field.types.length === 0
    ) {
      invalid();
    }

    const effectiveTypes = new Set<LogFieldWitnessType>();
    for (const entry of field.types) {
      if (
        typeof entry !== 'string' ||
        !VALUE_TYPES.has(entry) ||
        effectiveTypes.has(entry as LogFieldValueType)
      ) {
        invalid();
      }
      effectiveTypes.add(entry as LogFieldValueType);
    }
    if (!field.required) {
      effectiveTypes.add('missing');
    }

    if (effectiveTypes.has('object')) {
      if (!Object.hasOwn(field, 'properties')) invalid();
      fields.set(field.name, {
        effectiveTypes,
        properties: validateFields(field.properties, depth + 1, counter),
      });
    } else {
      if (Object.hasOwn(field, 'properties')) invalid();
      fields.set(field.name, { effectiveTypes });
    }
  }
  return fields;
}

function validateInventory(value: unknown): ValidInventory {
  if (!plainObject(value) || typeof value.complete !== 'boolean' || !plainObject(value.contract)) {
    invalid();
  }
  const contract = value.contract;
  if (
    typeof contract.version !== 'string' ||
    !VERSION_PATTERN.test(contract.version) ||
    !Array.isArray(contract.events) ||
    contract.events.length > MAX_EVENTS
  ) {
    invalid();
  }

  const events = new Map<string, VariantMap>();
  const counter = { count: 0 };
  let variantCount = 0;

  for (const event of contract.events) {
    if (
      !plainObject(event) ||
      typeof event.name !== 'string' ||
      !IDENTIFIER_PATTERN.test(event.name) ||
      events.has(event.name) ||
      !Array.isArray(event.variants) ||
      event.variants.length === 0
    ) {
      invalid();
    }

    const variants: VariantMap = new Map();
    for (const variant of event.variants) {
      if (
        ++variantCount > MAX_VARIANTS ||
        !plainObject(variant) ||
        typeof variant.discriminatorValue !== 'string' ||
        !DISCRIMINATOR_VALUE_PATTERN.test(variant.discriminatorValue) ||
        variants.has(variant.discriminatorValue)
      ) {
        invalid();
      }
      variants.set(variant.discriminatorValue, validateFields(variant.fields, 1, counter));
    }

    events.set(event.name, variants);
  }

  return { complete: value.complete, version: contract.version, events };
}

function resolveEvidenceLevel(input: LogFieldTypeVariantLossInput): LogFieldTypeEvidenceLevel {
  if (input.provenance === undefined) return 'model_inferred';
  assertProvenance(input.provenance);
  return 'static_tool';
}

/**
 * Compares bounded caller-normalized log field type sets per event variant.
 * Never reads log payloads, executes external tools, or retains log values.
 */
export function compareLogFieldTypeVariantLoss(
  input: LogFieldTypeVariantLossInput,
): LogFieldTypeVariantLossResult {
  if (!plainObject(input) || !plainObject(input.before) || !plainObject(input.after)) invalid();

  const evidenceLevel = resolveEvidenceLevel(input);
  const beforeProducer = validateInventory(input.before.producer);
  const beforeConsumer = validateInventory(input.before.consumer);
  const afterProducer = validateInventory(input.after.producer);
  const afterConsumer = validateInventory(input.after.consumer);

  if (
    !beforeProducer.complete ||
    !beforeConsumer.complete ||
    !afterProducer.complete ||
    !afterConsumer.complete
  ) {
    return {
      validatorVersion: LOG_FIELD_TYPE_VARIANT_LOSS_VERSION,
      beforeProducerVersion: beforeProducer.version,
      afterProducerVersion: afterProducer.version,
      beforeConsumerVersion: beforeConsumer.version,
      afterConsumerVersion: afterConsumer.version,
      status: 'inconclusive',
      evidenceLevel,
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: LogFieldTypeVariantLossDiagnostic[] = [];
  const push = (diagnostic: LogFieldTypeVariantLossDiagnostic) => {
    if (diagnostics.length >= MAX_DIAGNOSTICS) invalid();
    diagnostics.push(diagnostic);
  };

  const compareFields = (
    event: string,
    discriminatorValue: string,
    bpFields: FieldMap,
    apFields: FieldMap,
    bcFields: FieldMap,
    acFields: FieldMap,
    prefix: readonly string[],
  ) => {
    for (const [name, bpField] of bpFields) {
      const apField = apFields.get(name);
      const bcField = bcFields.get(name);
      const acField = acFields.get(name);
      if (!apField || !bcField || !acField) continue;

      const path = [...prefix, name];
      let lostObject = false;

      for (const witnessType of bcField.effectiveTypes) {
        if (acField.effectiveTypes.has(witnessType)) continue;
        if (!bpField.effectiveTypes.has(witnessType)) continue;

        if (apField.effectiveTypes.has(witnessType)) {
          if (witnessType === 'object') lostObject = true;
          push({
            code: 'lost-accepted-type',
            event,
            discriminatorValue,
            path,
            witnessType,
            evidenceLevel,
          });
        } else {
          push({
            code: 'producer-stopped-type',
            event,
            discriminatorValue,
            path,
            witnessType,
            evidenceLevel,
          });
        }
      }

      if (
        !lostObject &&
        bpField.properties &&
        apField.properties &&
        bcField.properties &&
        acField.properties
      ) {
        compareFields(
          event,
          discriminatorValue,
          bpField.properties,
          apField.properties,
          bcField.properties,
          acField.properties,
          path,
        );
      }
    }
  };

  for (const [event, bpVariants] of beforeProducer.events) {
    const apVariants = afterProducer.events.get(event);
    const bcVariants = beforeConsumer.events.get(event);
    const acVariants = afterConsumer.events.get(event);
    if (!apVariants || !bcVariants || !acVariants) continue;

    for (const [discriminatorValue, bpFields] of bpVariants) {
      const apFields = apVariants.get(discriminatorValue);
      const bcFields = bcVariants.get(discriminatorValue);
      const acFields = acVariants.get(discriminatorValue);
      if (!apFields || !bcFields || !acFields) continue;

      compareFields(event, discriminatorValue, bpFields, apFields, bcFields, acFields, []);
    }
  }

  diagnostics.sort((a, b) => {
    const eventOrder = compareStrings('event' in a ? a.event : '', 'event' in b ? b.event : '');
    const variantOrder = compareStrings(
      'discriminatorValue' in a ? a.discriminatorValue : '',
      'discriminatorValue' in b ? b.discriminatorValue : '',
    );
    const pathOrder = 'path' in a && 'path' in b ? comparePath(a.path, b.path) : 0;
    const codeOrder = compareStrings(a.code, b.code);
    const typeOrder = compareStrings(
      'witnessType' in a ? a.witnessType : '',
      'witnessType' in b ? b.witnessType : '',
    );
    return eventOrder || variantOrder || pathOrder || codeOrder || typeOrder;
  });

  return {
    validatorVersion: LOG_FIELD_TYPE_VARIANT_LOSS_VERSION,
    beforeProducerVersion: beforeProducer.version,
    afterProducerVersion: afterProducer.version,
    beforeConsumerVersion: beforeConsumer.version,
    afterConsumerVersion: afterConsumer.version,
    status: 'complete',
    evidenceLevel,
    diagnostics,
  };
}
