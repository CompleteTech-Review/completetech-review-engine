/** Offline comparison of consumer requirements on properties of every object in a repeated log field. */
import { assertProvenance, NormalizationError, type TrustedToolProvenance } from './sarif.js';

export const LOG_CONSUMER_ARRAY_OBJECT_FIELDS_VERSION = '1.0.0';

export const ARRAY_ELEMENT_PATH_SEGMENT = '[]';

export type LogConsumerArrayObjectEvidenceLevel = 'static_tool' | 'model_inferred';

export type LogArrayObjectPrimitive = 'string' | 'number' | 'boolean' | 'null';

export type LogArrayObjectElementVariant =
  | {
      readonly id: string;
      readonly kind: 'object';
      readonly properties: readonly LogArrayObjectField[];
    }
  | {
      readonly id: string;
      readonly kind: 'array';
      readonly allowEmpty: boolean;
      readonly variants: readonly LogArrayObjectElementVariant[];
    }
  | {
      readonly id: string;
      readonly kind: 'primitive';
      readonly type: LogArrayObjectPrimitive;
    }
  | {
      readonly id: string;
      readonly kind: 'unavailable';
    };

export type LogArrayObjectField =
  | {
      readonly name: string;
      readonly kind: 'primitive';
      readonly type: LogArrayObjectPrimitive;
      readonly required: boolean;
    }
  | {
      readonly name: string;
      readonly kind: 'object';
      readonly required: boolean;
      readonly properties: readonly LogArrayObjectField[];
    }
  | {
      readonly name: string;
      readonly kind: 'array';
      readonly required: boolean;
      readonly allowEmpty: boolean;
      readonly variants: readonly LogArrayObjectElementVariant[];
    };

export interface LogArrayObjectEvent {
  readonly name: string;
  readonly version: string;
  readonly complete?: boolean;
  readonly fields: readonly LogArrayObjectField[];
}

export interface LogArrayObjectProducer {
  readonly id: string;
  readonly events: readonly LogArrayObjectEvent[];
}

export interface LogArrayObjectProducerInventory {
  readonly complete: boolean;
  readonly contract: {
    readonly version: string;
    readonly producers: readonly LogArrayObjectProducer[];
  };
}

export interface LogConsumerArrayObjectRequirement {
  /** Optional producer filter; when omitted, every producer emitting (event, eventVersion) is checked. */
  readonly producerId?: string;
  readonly event: string;
  readonly eventVersion: string;
  /** Explicit path segments using ARRAY_ELEMENT_PATH_SEGMENT ('[]') for each array step. */
  readonly elementPath: readonly string[];
}

export interface LogConsumerArrayObjectConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly requirements: readonly LogConsumerArrayObjectRequirement[];
}

export interface LogConsumerArrayObjectFieldsInput {
  readonly before: LogArrayObjectProducerInventory;
  readonly after: LogArrayObjectProducerInventory;
  readonly consumers: readonly LogConsumerArrayObjectConsumer[];
  readonly provenance?: TrustedToolProvenance;
}

export type LogConsumerArrayObjectFieldsDiagnostic =
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-inventory';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-event' | 'incomplete-element-types';
      readonly producerId: string;
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly eventVersion: string;
      readonly elementPath: readonly string[];
    }
  | {
      readonly code: 'leaf-became-optional' | 'leaf-removed';
      readonly producerId: string;
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly eventVersion: string;
      readonly elementPath: readonly string[];
      readonly variantPath: readonly string[];
      readonly evidenceLevel: LogConsumerArrayObjectEvidenceLevel;
    };

export interface LogConsumerArrayObjectFieldsResult {
  readonly validatorVersion: typeof LOG_CONSUMER_ARRAY_OBJECT_FIELDS_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly evidenceLevel: LogConsumerArrayObjectEvidenceLevel;
  readonly diagnostics: readonly LogConsumerArrayObjectFieldsDiagnostic[];
}

const MAX_PRODUCERS = 1_000;
const MAX_EVENTS = 1_000;
const MAX_NODES = 10_000;
const MAX_DEPTH = 8;
const MAX_CONSUMERS = 1_000;
const MAX_REQUIREMENTS = 10_000;
const MAX_TRAVERSAL_STEPS = 200_000;
const MAX_DIAGNOSTICS = 20_000;

const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const VERSION_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const PRIMITIVES = new Set<string>(['string', 'number', 'boolean', 'null']);

const INPUT_KEYS = new Set(['before', 'after', 'consumers', 'provenance']);
const INVENTORY_KEYS = new Set(['complete', 'contract']);
const CONTRACT_KEYS = new Set(['version', 'producers']);
const PRODUCER_KEYS = new Set(['id', 'events']);
const EVENT_KEYS = new Set(['name', 'version', 'complete', 'fields']);
const PRIMITIVE_FIELD_KEYS = new Set(['name', 'kind', 'type', 'required']);
const OBJECT_FIELD_KEYS = new Set(['name', 'kind', 'required', 'properties']);
const ARRAY_FIELD_KEYS = new Set(['name', 'kind', 'required', 'allowEmpty', 'variants']);
const OBJECT_VARIANT_KEYS = new Set(['id', 'kind', 'properties']);
const ARRAY_VARIANT_KEYS = new Set(['id', 'kind', 'allowEmpty', 'variants']);
const PRIMITIVE_VARIANT_KEYS = new Set(['id', 'kind', 'type']);
const UNAVAILABLE_VARIANT_KEYS = new Set(['id', 'kind']);
const CONSUMER_KEYS = new Set(['id', 'schemaVersion', 'requirements']);
const REQUIREMENT_KEYS = new Set(['producerId', 'event', 'eventVersion', 'elementPath']);

type FieldMap = Map<string, ValidField>;

type ValidElementVariant =
  | { readonly id: string; readonly kind: 'object'; readonly properties: FieldMap }
  | {
      readonly id: string;
      readonly kind: 'array';
      readonly allowEmpty: boolean;
      readonly variants: readonly ValidElementVariant[];
    }
  | { readonly id: string; readonly kind: 'primitive'; readonly type: LogArrayObjectPrimitive }
  | { readonly id: string; readonly kind: 'unavailable' };

type ValidField =
  | {
      readonly kind: 'primitive';
      readonly type: LogArrayObjectPrimitive;
      readonly required: boolean;
    }
  | { readonly kind: 'object'; readonly required: boolean; readonly properties: FieldMap }
  | {
      readonly kind: 'array';
      readonly required: boolean;
      readonly allowEmpty: boolean;
      readonly variants: readonly ValidElementVariant[];
    };

interface ValidEvent {
  readonly complete: boolean;
  readonly fields: FieldMap;
}

interface ValidInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly producers: Map<string, Map<string, ValidEvent>>;
}

interface ValidRequirement {
  readonly producerId?: string;
  readonly event: string;
  readonly eventVersion: string;
  readonly elementPath: readonly string[];
}

interface ValidConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly requirements: readonly ValidRequirement[];
}

function invalid(): never {
  throw new Error('invalid input');
}

function plainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function assertOnlyKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) invalid();
  }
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

function eventKey(name: string, version: string): string {
  return `${name}\0${version}`;
}

function validateVariants(
  value: unknown,
  depth: number,
  counter: { nodes: number },
): readonly ValidElementVariant[] {
  if (!Array.isArray(value) || value.length === 0 || depth > MAX_DEPTH) invalid();
  const ids = new Set<string>();
  const variants: ValidElementVariant[] = [];
  for (const rawVariant of value) {
    if (++counter.nodes > MAX_NODES) invalid();
    if (
      !plainObject(rawVariant) ||
      typeof rawVariant.id !== 'string' ||
      !IDENTIFIER_PATTERN.test(rawVariant.id) ||
      ids.has(rawVariant.id) ||
      typeof rawVariant.kind !== 'string'
    ) {
      invalid();
    }
    ids.add(rawVariant.id);

    if (rawVariant.kind === 'object') {
      assertOnlyKeys(rawVariant, OBJECT_VARIANT_KEYS);
      if (!Object.hasOwn(rawVariant, 'properties')) invalid();
      variants.push({
        id: rawVariant.id,
        kind: 'object',
        properties: validateFields(rawVariant.properties, depth + 1, counter),
      });
    } else if (rawVariant.kind === 'array') {
      assertOnlyKeys(rawVariant, ARRAY_VARIANT_KEYS);
      if (typeof rawVariant.allowEmpty !== 'boolean' || !Object.hasOwn(rawVariant, 'variants')) {
        invalid();
      }
      variants.push({
        id: rawVariant.id,
        kind: 'array',
        allowEmpty: rawVariant.allowEmpty,
        variants: validateVariants(rawVariant.variants, depth + 1, counter),
      });
    } else if (rawVariant.kind === 'primitive') {
      assertOnlyKeys(rawVariant, PRIMITIVE_VARIANT_KEYS);
      if (typeof rawVariant.type !== 'string' || !PRIMITIVES.has(rawVariant.type)) invalid();
      variants.push({
        id: rawVariant.id,
        kind: 'primitive',
        type: rawVariant.type as LogArrayObjectPrimitive,
      });
    } else if (rawVariant.kind === 'unavailable') {
      assertOnlyKeys(rawVariant, UNAVAILABLE_VARIANT_KEYS);
      variants.push({ id: rawVariant.id, kind: 'unavailable' });
    } else {
      invalid();
    }
  }
  return variants;
}

function validateFields(value: unknown, depth: number, counter: { nodes: number }): FieldMap {
  if (!Array.isArray(value) || depth > MAX_DEPTH) invalid();
  const fields: FieldMap = new Map();
  for (const rawField of value) {
    if (++counter.nodes > MAX_NODES) invalid();
    if (
      !plainObject(rawField) ||
      typeof rawField.name !== 'string' ||
      !IDENTIFIER_PATTERN.test(rawField.name) ||
      fields.has(rawField.name) ||
      typeof rawField.required !== 'boolean' ||
      typeof rawField.kind !== 'string'
    ) {
      invalid();
    }

    if (rawField.kind === 'primitive') {
      assertOnlyKeys(rawField, PRIMITIVE_FIELD_KEYS);
      if (typeof rawField.type !== 'string' || !PRIMITIVES.has(rawField.type)) invalid();
      fields.set(rawField.name, {
        kind: 'primitive',
        type: rawField.type as LogArrayObjectPrimitive,
        required: rawField.required,
      });
    } else if (rawField.kind === 'object') {
      assertOnlyKeys(rawField, OBJECT_FIELD_KEYS);
      if (!Object.hasOwn(rawField, 'properties')) invalid();
      fields.set(rawField.name, {
        kind: 'object',
        required: rawField.required,
        properties: validateFields(rawField.properties, depth + 1, counter),
      });
    } else if (rawField.kind === 'array') {
      assertOnlyKeys(rawField, ARRAY_FIELD_KEYS);
      if (typeof rawField.allowEmpty !== 'boolean' || !Object.hasOwn(rawField, 'variants')) {
        invalid();
      }
      fields.set(rawField.name, {
        kind: 'array',
        required: rawField.required,
        allowEmpty: rawField.allowEmpty,
        variants: validateVariants(rawField.variants, depth + 1, counter),
      });
    } else {
      invalid();
    }
  }
  return fields;
}

function validateInventory(value: unknown): ValidInventory {
  if (!plainObject(value)) invalid();
  assertOnlyKeys(value, INVENTORY_KEYS);
  if (typeof value.complete !== 'boolean' || !plainObject(value.contract)) invalid();

  const contract = value.contract;
  assertOnlyKeys(contract, CONTRACT_KEYS);
  if (
    typeof contract.version !== 'string' ||
    !VERSION_PATTERN.test(contract.version) ||
    !Array.isArray(contract.producers) ||
    contract.producers.length > MAX_PRODUCERS
  ) {
    invalid();
  }

  const producers = new Map<string, Map<string, ValidEvent>>();
  let eventCount = 0;
  const counter = { nodes: 0 };

  for (const rawProducer of contract.producers) {
    if (!plainObject(rawProducer)) invalid();
    assertOnlyKeys(rawProducer, PRODUCER_KEYS);
    if (
      typeof rawProducer.id !== 'string' ||
      !IDENTIFIER_PATTERN.test(rawProducer.id) ||
      producers.has(rawProducer.id) ||
      !Array.isArray(rawProducer.events)
    ) {
      invalid();
    }

    const events = new Map<string, ValidEvent>();
    for (const rawEvent of rawProducer.events) {
      if (++eventCount > MAX_EVENTS || !plainObject(rawEvent)) invalid();
      assertOnlyKeys(rawEvent, EVENT_KEYS);
      if (
        typeof rawEvent.name !== 'string' ||
        !IDENTIFIER_PATTERN.test(rawEvent.name) ||
        typeof rawEvent.version !== 'string' ||
        !VERSION_PATTERN.test(rawEvent.version) ||
        (rawEvent.complete !== undefined && typeof rawEvent.complete !== 'boolean')
      ) {
        invalid();
      }
      const key = eventKey(rawEvent.name, rawEvent.version);
      if (events.has(key)) invalid();
      events.set(key, {
        complete: rawEvent.complete ?? true,
        fields: validateFields(rawEvent.fields, 1, counter),
      });
    }
    producers.set(rawProducer.id, events);
  }

  return { complete: value.complete, version: contract.version, producers };
}

function validateElementPath(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length < 3 || value.length > MAX_DEPTH) invalid();
  let sawArrayStep = false;
  const normalized: string[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const segment = value[i];
    if (typeof segment !== 'string') invalid();
    if (segment === ARRAY_ELEMENT_PATH_SEGMENT) {
      if (i === 0 || i === value.length - 1) invalid();
      sawArrayStep = true;
    } else if (!IDENTIFIER_PATTERN.test(segment)) {
      invalid();
    }
    normalized.push(segment);
  }
  if (!sawArrayStep) invalid();
  return normalized;
}

function validateConsumers(value: unknown): readonly ValidConsumer[] {
  if (!Array.isArray(value) || value.length > MAX_CONSUMERS) invalid();
  const ids = new Set<string>();
  let requirementCount = 0;
  const consumers: ValidConsumer[] = [];

  for (const rawConsumer of value) {
    if (!plainObject(rawConsumer)) invalid();
    assertOnlyKeys(rawConsumer, CONSUMER_KEYS);
    if (
      typeof rawConsumer.id !== 'string' ||
      !IDENTIFIER_PATTERN.test(rawConsumer.id) ||
      ids.has(rawConsumer.id) ||
      typeof rawConsumer.schemaVersion !== 'string' ||
      !VERSION_PATTERN.test(rawConsumer.schemaVersion) ||
      !Array.isArray(rawConsumer.requirements)
    ) {
      invalid();
    }
    ids.add(rawConsumer.id);

    const seenRequirements = new Set<string>();
    const requirements: ValidRequirement[] = [];
    for (const rawRequirement of rawConsumer.requirements) {
      if (++requirementCount > MAX_REQUIREMENTS || !plainObject(rawRequirement)) invalid();
      assertOnlyKeys(rawRequirement, REQUIREMENT_KEYS);
      if (
        (rawRequirement.producerId !== undefined &&
          (typeof rawRequirement.producerId !== 'string' ||
            !IDENTIFIER_PATTERN.test(rawRequirement.producerId))) ||
        typeof rawRequirement.event !== 'string' ||
        !IDENTIFIER_PATTERN.test(rawRequirement.event) ||
        typeof rawRequirement.eventVersion !== 'string' ||
        !VERSION_PATTERN.test(rawRequirement.eventVersion)
      ) {
        invalid();
      }
      const elementPath = validateElementPath(rawRequirement.elementPath);
      const dedupeKey = `${rawRequirement.producerId ?? ''}\0${rawRequirement.event}\0${rawRequirement.eventVersion}\0${JSON.stringify(elementPath)}`;
      if (seenRequirements.has(dedupeKey)) invalid();
      seenRequirements.add(dedupeKey);
      requirements.push({
        ...(rawRequirement.producerId === undefined
          ? {}
          : { producerId: rawRequirement.producerId }),
        event: rawRequirement.event,
        eventVersion: rawRequirement.eventVersion,
        elementPath,
      });
    }
    consumers.push({
      id: rawConsumer.id,
      schemaVersion: rawConsumer.schemaVersion,
      requirements,
    });
  }

  return consumers;
}

function resolveEvidenceLevel(provenance: unknown): LogConsumerArrayObjectEvidenceLevel {
  if (provenance === undefined) return 'model_inferred';
  if (!plainObject(provenance)) throw new NormalizationError('invalid_provenance');
  assertProvenance(provenance as unknown as TrustedToolProvenance);
  return 'static_tool';
}

interface TargetVariant {
  readonly variant: ValidElementVariant;
  readonly variantPath: readonly string[];
}

interface TargetCollection {
  readonly targets: readonly TargetVariant[];
  readonly sawUnavailable: boolean;
}

type TraversalState =
  | { readonly kind: 'object'; readonly fields: FieldMap; readonly variantPath: readonly string[] }
  | {
      readonly kind: 'array';
      readonly variants: readonly ValidElementVariant[];
      readonly variantPath: readonly string[];
    };

function collectTargetElementVariants(
  rootFields: FieldMap,
  containerSteps: readonly string[],
  budget: { steps: number },
): TargetCollection {
  const targets: TargetVariant[] = [];
  let sawUnavailable = false;

  const walk = (state: TraversalState, stepIndex: number): void => {
    if (++budget.steps > MAX_TRAVERSAL_STEPS) invalid();
    const step = containerSteps[stepIndex]!;

    if (step !== ARRAY_ELEMENT_PATH_SEGMENT) {
      if (state.kind !== 'object') return;
      const field = state.fields.get(step);
      if (!field) return;
      if (field.kind === 'object') {
        walk(
          { kind: 'object', fields: field.properties, variantPath: state.variantPath },
          stepIndex + 1,
        );
      } else if (field.kind === 'array') {
        walk(
          { kind: 'array', variants: field.variants, variantPath: state.variantPath },
          stepIndex + 1,
        );
      }
      return;
    }

    if (state.kind !== 'array') return;
    const isFinalStep = stepIndex === containerSteps.length - 1;
    for (const variant of state.variants) {
      const nextVariantPath = [...state.variantPath, variant.id];
      if (isFinalStep) {
        if (++budget.steps > MAX_TRAVERSAL_STEPS) invalid();
        targets.push({ variant, variantPath: nextVariantPath });
        continue;
      }
      if (variant.kind === 'unavailable') {
        sawUnavailable = true;
      } else if (variant.kind === 'object') {
        walk(
          { kind: 'object', fields: variant.properties, variantPath: nextVariantPath },
          stepIndex + 1,
        );
      } else if (variant.kind === 'array') {
        walk(
          { kind: 'array', variants: variant.variants, variantPath: nextVariantPath },
          stepIndex + 1,
        );
      }
    }
  };

  walk({ kind: 'object', fields: rootFields, variantPath: [] }, 0);
  return { targets, sawUnavailable };
}

type LeafOutcome = 'guaranteed' | 'optional' | 'removed' | 'unavailable';

function evaluateLeafInVariant(
  variant: ValidElementVariant,
  leafSteps: readonly string[],
): LeafOutcome {
  if (variant.kind === 'unavailable') return 'unavailable';
  if (variant.kind !== 'object') return 'removed';

  let fields = variant.properties;
  let sawOptional = false;
  for (let i = 0; i < leafSteps.length; i += 1) {
    const field = fields.get(leafSteps[i]!);
    if (!field) return 'removed';
    if (!field.required) sawOptional = true;
    if (i === leafSteps.length - 1) {
      return sawOptional ? 'optional' : 'guaranteed';
    }
    if (field.kind !== 'object') return 'removed';
    fields = field.properties;
  }
  return 'removed';
}

function matchingProducerIds(
  before: ValidInventory,
  after: ValidInventory,
  requirement: ValidRequirement,
): readonly string[] {
  if (requirement.producerId !== undefined) return [requirement.producerId];
  const key = eventKey(requirement.event, requirement.eventVersion);
  const ids = new Set<string>();
  for (const [id, events] of before.producers) {
    if (events.has(key)) ids.add(id);
  }
  for (const [id, events] of after.producers) {
    if (events.has(key)) ids.add(id);
  }
  return [...ids].sort(compareStrings);
}

/**
 * Compares bounded caller-normalized producer schemas against explicit consumer
 * array-element property paths. Never inspects log payloads or executes tools.
 */
export function compareLogConsumerArrayObjectFields(
  input: LogConsumerArrayObjectFieldsInput,
): LogConsumerArrayObjectFieldsResult {
  if (!plainObject(input)) invalid();
  assertOnlyKeys(input, INPUT_KEYS);

  const evidenceLevel = resolveEvidenceLevel(input.provenance);
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const consumers = validateConsumers(input.consumers);

  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOG_CONSUMER_ARRAY_OBJECT_FIELDS_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      evidenceLevel,
      diagnostics: [{ code: 'inconclusive', reason: 'incomplete-inventory' }],
    };
  }

  let status: 'complete' | 'inconclusive' = 'complete';
  const diagnostics: LogConsumerArrayObjectFieldsDiagnostic[] = [];
  const push = (diagnostic: LogConsumerArrayObjectFieldsDiagnostic): void => {
    if (diagnostics.length >= MAX_DIAGNOSTICS) invalid();
    if (diagnostic.code === 'inconclusive') status = 'inconclusive';
    diagnostics.push(diagnostic);
  };

  const budget = { steps: 0 };

  for (const consumer of consumers) {
    for (const requirement of consumer.requirements) {
      const key = eventKey(requirement.event, requirement.eventVersion);
      const lastArrayIndex = requirement.elementPath.lastIndexOf(ARRAY_ELEMENT_PATH_SEGMENT);
      const containerSteps = requirement.elementPath.slice(0, lastArrayIndex + 1);
      const leafSteps = requirement.elementPath.slice(lastArrayIndex + 1);

      for (const producerId of matchingProducerIds(before, after, requirement)) {
        const beforeEvent = before.producers.get(producerId)?.get(key);
        const afterEvent = after.producers.get(producerId)?.get(key);
        if (!beforeEvent || !afterEvent) continue;

        const baseIdentity = {
          producerId,
          consumerId: consumer.id,
          schemaVersion: consumer.schemaVersion,
          event: requirement.event,
          eventVersion: requirement.eventVersion,
          elementPath: [...requirement.elementPath],
        };

        if (!beforeEvent.complete || !afterEvent.complete) {
          push({ code: 'inconclusive', reason: 'incomplete-event', ...baseIdentity });
          continue;
        }

        const beforeTargets = collectTargetElementVariants(
          beforeEvent.fields,
          containerSteps,
          budget,
        );
        const beforeHasUnavailable =
          beforeTargets.sawUnavailable ||
          beforeTargets.targets.some(
            (target) => evaluateLeafInVariant(target.variant, leafSteps) === 'unavailable',
          );
        if (beforeHasUnavailable) {
          push({ code: 'inconclusive', reason: 'incomplete-element-types', ...baseIdentity });
          continue;
        }

        if (beforeTargets.targets.length === 0) continue;
        const formerlyGuaranteed = beforeTargets.targets.every(
          (target) => evaluateLeafInVariant(target.variant, leafSteps) === 'guaranteed',
        );
        if (!formerlyGuaranteed) continue;

        const afterTargets = collectTargetElementVariants(
          afterEvent.fields,
          containerSteps,
          budget,
        );
        let afterHasUnavailable = afterTargets.sawUnavailable;

        for (const target of afterTargets.targets) {
          const outcome = evaluateLeafInVariant(target.variant, leafSteps);
          if (outcome === 'guaranteed') continue;
          if (outcome === 'unavailable') {
            afterHasUnavailable = true;
            continue;
          }
          push({
            code: outcome === 'optional' ? 'leaf-became-optional' : 'leaf-removed',
            ...baseIdentity,
            variantPath: [...target.variantPath],
            evidenceLevel,
          });
        }

        if (afterHasUnavailable) {
          push({ code: 'inconclusive', reason: 'incomplete-element-types', ...baseIdentity });
        }
      }
    }
  }

  diagnostics.sort((a, b) => {
    const producerOrder = compareStrings(
      'producerId' in a ? a.producerId : '',
      'producerId' in b ? b.producerId : '',
    );
    const consumerOrder = compareStrings(
      'consumerId' in a ? a.consumerId : '',
      'consumerId' in b ? b.consumerId : '',
    );
    const eventOrder = compareStrings('event' in a ? a.event : '', 'event' in b ? b.event : '');
    const versionOrder = compareStrings(
      'eventVersion' in a ? a.eventVersion : '',
      'eventVersion' in b ? b.eventVersion : '',
    );
    const pathOrder = comparePath(
      'elementPath' in a ? a.elementPath : [],
      'elementPath' in b ? b.elementPath : [],
    );
    const variantOrder = comparePath(
      'variantPath' in a ? a.variantPath : [],
      'variantPath' in b ? b.variantPath : [],
    );
    const codeOrder = compareStrings(a.code, b.code);
    const reasonOrder = compareStrings(
      'reason' in a ? a.reason : '',
      'reason' in b ? b.reason : '',
    );
    return (
      producerOrder ||
      consumerOrder ||
      eventOrder ||
      versionOrder ||
      pathOrder ||
      variantOrder ||
      codeOrder ||
      reasonOrder
    );
  });

  return {
    validatorVersion: LOG_CONSUMER_ARRAY_OBJECT_FIELDS_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status,
    evidenceCeiling: 'static_tool',
    evidenceLevel,
    diagnostics,
  };
}
