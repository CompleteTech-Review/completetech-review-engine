import type { LogArrayMaximum } from './log-consumer-array-cardinality.js';

/** Offline check for retained structured-log consumer indices invalidated by reduced maxItems. */
export const LOG_CONSUMER_ARRAY_INDEX_FIT_VERSION = '1.0.0';

export interface LogArrayIndexFitProducerField {
  readonly path: readonly string[];
  readonly presence: 'required' | 'optional';
  /** null means no observation was supplied; 'unbounded' is an explicit maximum. */
  readonly bounds: { readonly minItems: number; readonly maxItems: LogArrayMaximum } | null;
}

export interface LogArrayIndexFitVariant {
  readonly id: string;
  readonly complete: boolean;
  readonly fields: readonly LogArrayIndexFitProducerField[];
}

export interface LogArrayIndexFitProducerEvent {
  readonly name: string;
  readonly version: string;
  readonly complete: boolean;
  readonly variants: readonly LogArrayIndexFitVariant[];
}

export interface LogArrayIndexFitProducer {
  readonly id: string;
  readonly events: readonly LogArrayIndexFitProducerEvent[];
}

export interface LogArrayIndexFitRequirement {
  readonly producerId: string;
  readonly event: string;
  readonly eventVersion: string;
  readonly variantId: string;
  readonly path: readonly string[];
  /** Zero-based element index accessed by the consumer. */
  readonly index: number;
  readonly required: boolean;
}

export interface LogArrayIndexFitConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly requirements: readonly LogArrayIndexFitRequirement[];
}

export interface LogArrayIndexFitSnapshot {
  readonly complete: boolean;
  readonly version: string;
  readonly producers: readonly LogArrayIndexFitProducer[];
  readonly consumers: readonly LogArrayIndexFitConsumer[];
}

export interface LogConsumerArrayIndexFitInput {
  readonly before: LogArrayIndexFitSnapshot;
  readonly after: LogArrayIndexFitSnapshot;
}

interface DiagnosticIdentity {
  readonly producerId: string;
  readonly event: string;
  readonly eventVersion: string;
  readonly variantId: string;
  readonly path: readonly string[];
  readonly consumerId: string;
  readonly beforeSchemaVersion: string;
  readonly afterSchemaVersion: string;
}

export type LogConsumerArrayIndexFitDiagnostic =
  | (DiagnosticIdentity & {
      readonly code: 'incomplete-scope' | 'missing-observation';
      readonly index: number;
    })
  | (DiagnosticIdentity & {
      readonly code: 'index-unreachable';
      readonly beforeIndex: number;
      readonly afterIndex: number;
      readonly beforeMaxItems: LogArrayMaximum;
      readonly afterMaxItems: number;
    })
  | (DiagnosticIdentity & {
      readonly code: 'optional-element-may-exist';
      readonly index: number;
      readonly required: boolean;
      readonly fieldPresence: 'required' | 'optional';
      readonly afterMinItems: number;
      readonly afterMaxItems: LogArrayMaximum;
    });

export interface LogConsumerArrayIndexFitResult {
  readonly validatorVersion: typeof LOG_CONSUMER_ARRAY_INDEX_FIT_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogConsumerArrayIndexFitDiagnostic[];
}

const MAX_PRODUCERS = 1_000;
const MAX_EVENTS = 1_000;
const MAX_VARIANTS = 2_000;
const MAX_FIELDS = 10_000;
const MAX_PATH_SEGMENTS = 8;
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
function compareString(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function comparePath(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    const cmp = compareString(a[i]!, b[i]!);
    if (cmp !== 0) return cmp;
  }
  return a.length - b.length;
}
function pathKey(path: readonly string[]): string {
  return JSON.stringify(path);
}
function eventKey(name: string, version: string): string {
  return `${name}\0${version}`;
}
function requirementKey(req: {
  readonly producerId: string;
  readonly event: string;
  readonly eventVersion: string;
  readonly variantId: string;
  readonly path: readonly string[];
}): string {
  return `${req.producerId}\0${req.event}\0${req.eventVersion}\0${req.variantId}\0${pathKey(req.path)}`;
}

interface ValidField {
  readonly presence: 'required' | 'optional';
  readonly bounds: LogArrayIndexFitProducerField['bounds'];
}
interface ValidVariant {
  readonly complete: boolean;
  readonly fields: Map<string, ValidField>;
}
interface ValidEvent {
  readonly complete: boolean;
  readonly variants: Map<string, ValidVariant>;
}
interface ValidRequirement {
  readonly producerId: string;
  readonly event: string;
  readonly eventVersion: string;
  readonly variantId: string;
  readonly path: readonly string[];
  readonly index: number;
  readonly required: boolean;
}
interface ValidConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly requirements: Map<string, ValidRequirement>;
}
interface ValidSnapshot {
  readonly complete: boolean;
  readonly version: string;
  readonly producers: Map<string, Map<string, ValidEvent>>;
  readonly consumers: Map<string, ValidConsumer>;
}

function validatePath(value: unknown): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.length < 1 ||
    value.length > MAX_PATH_SEGMENTS ||
    value.some((part) => typeof part !== 'string' || !IDENTIFIER.test(part))
  )
    invalid();
  return [...(value as string[])];
}

function validateSnapshot(value: unknown): ValidSnapshot {
  if (!plain(value) || typeof value.complete !== 'boolean') invalid();
  if (typeof value.version !== 'string' || !VERSION.test(value.version)) invalid();
  if (!Array.isArray(value.producers) || value.producers.length > MAX_PRODUCERS) invalid();
  if (!Array.isArray(value.consumers) || value.consumers.length > MAX_CONSUMERS) invalid();

  const producers = new Map<string, Map<string, ValidEvent>>();
  let eventCount = 0;
  let variantCount = 0;
  let fieldCount = 0;

  for (const rawProducer of value.producers) {
    if (
      !plain(rawProducer) ||
      typeof rawProducer.id !== 'string' ||
      !IDENTIFIER.test(rawProducer.id) ||
      producers.has(rawProducer.id) ||
      !Array.isArray(rawProducer.events)
    )
      invalid();
    const events = new Map<string, ValidEvent>();
    for (const rawEvent of rawProducer.events) {
      if (
        ++eventCount > MAX_EVENTS ||
        !plain(rawEvent) ||
        typeof rawEvent.name !== 'string' ||
        !IDENTIFIER.test(rawEvent.name) ||
        typeof rawEvent.version !== 'string' ||
        !VERSION.test(rawEvent.version) ||
        typeof rawEvent.complete !== 'boolean' ||
        !Array.isArray(rawEvent.variants)
      )
        invalid();
      const eKey = eventKey(rawEvent.name, rawEvent.version);
      if (events.has(eKey)) invalid();

      const variants = new Map<string, ValidVariant>();
      for (const rawVariant of rawEvent.variants) {
        if (
          ++variantCount > MAX_VARIANTS ||
          !plain(rawVariant) ||
          typeof rawVariant.id !== 'string' ||
          !IDENTIFIER.test(rawVariant.id) ||
          variants.has(rawVariant.id) ||
          typeof rawVariant.complete !== 'boolean' ||
          !Array.isArray(rawVariant.fields)
        )
          invalid();

        const fields = new Map<string, ValidField>();
        for (const rawField of rawVariant.fields) {
          if (
            ++fieldCount > MAX_FIELDS ||
            !plain(rawField) ||
            (rawField.presence !== 'required' && rawField.presence !== 'optional')
          )
            invalid();
          const path = validatePath(rawField.path);
          const fKey = pathKey(path);
          if (fields.has(fKey)) invalid();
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
          fields.set(fKey, { presence: rawField.presence, bounds });
        }
        variants.set(rawVariant.id, { complete: rawVariant.complete, fields });
      }
      events.set(eKey, { complete: rawEvent.complete, variants });
    }
    producers.set(rawProducer.id, events);
  }

  const consumers = new Map<string, ValidConsumer>();
  let requirementCount = 0;

  for (const rawConsumer of value.consumers) {
    if (
      !plain(rawConsumer) ||
      typeof rawConsumer.id !== 'string' ||
      !IDENTIFIER.test(rawConsumer.id) ||
      consumers.has(rawConsumer.id) ||
      typeof rawConsumer.schemaVersion !== 'string' ||
      !VERSION.test(rawConsumer.schemaVersion) ||
      !Array.isArray(rawConsumer.requirements)
    )
      invalid();
    const requirements = new Map<string, ValidRequirement>();
    for (const rawReq of rawConsumer.requirements) {
      if (
        ++requirementCount > MAX_REQUIREMENTS ||
        !plain(rawReq) ||
        typeof rawReq.producerId !== 'string' ||
        !IDENTIFIER.test(rawReq.producerId) ||
        typeof rawReq.event !== 'string' ||
        !IDENTIFIER.test(rawReq.event) ||
        typeof rawReq.eventVersion !== 'string' ||
        !VERSION.test(rawReq.eventVersion) ||
        typeof rawReq.variantId !== 'string' ||
        !IDENTIFIER.test(rawReq.variantId) ||
        !safeCount(rawReq.index) ||
        typeof rawReq.required !== 'boolean'
      )
        invalid();
      const path = validatePath(rawReq.path);
      const req: ValidRequirement = {
        producerId: rawReq.producerId,
        event: rawReq.event,
        eventVersion: rawReq.eventVersion,
        variantId: rawReq.variantId,
        path,
        index: rawReq.index,
        required: rawReq.required,
      };
      const rKey = requirementKey(req);
      if (requirements.has(rKey)) invalid();
      requirements.set(rKey, req);
    }
    consumers.set(rawConsumer.id, {
      id: rawConsumer.id,
      schemaVersion: rawConsumer.schemaVersion,
      requirements,
    });
  }

  return { complete: value.complete, version: value.version, producers, consumers };
}

function indexReachable(index: number, maxItems: LogArrayMaximum): boolean {
  return maxItems === 'unbounded' || index < maxItems;
}

function maxItemsReduced(beforeMax: LogArrayMaximum, afterMax: LogArrayMaximum): boolean {
  if (afterMax === 'unbounded') return false;
  return beforeMax === 'unbounded' || afterMax < beforeMax;
}

function diagnosticIndex(diagnostic: LogConsumerArrayIndexFitDiagnostic): number {
  return diagnostic.code === 'index-unreachable' ? diagnostic.afterIndex : diagnostic.index;
}

/** Compares only declared bounds and consumer index metadata; no log events are accepted or returned. */
export function compareLogConsumerArrayIndexFit(
  input: LogConsumerArrayIndexFitInput,
): LogConsumerArrayIndexFitResult {
  if (!plain(input)) invalid();
  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);

  const diagnostics: LogConsumerArrayIndexFitDiagnostic[] = [];
  const push = (diagnostic: LogConsumerArrayIndexFitDiagnostic) => {
    if (diagnostics.length >= MAX_DIAGNOSTICS) invalid();
    diagnostics.push(diagnostic);
  };

  for (const [consumerId, afterConsumer] of after.consumers) {
    const beforeConsumer = before.consumers.get(consumerId);
    if (!beforeConsumer) continue;

    for (const [rKey, afterReq] of afterConsumer.requirements) {
      const beforeReq = beforeConsumer.requirements.get(rKey);
      if (!beforeReq) continue;

      const identity: DiagnosticIdentity = {
        producerId: afterReq.producerId,
        event: afterReq.event,
        eventVersion: afterReq.eventVersion,
        variantId: afterReq.variantId,
        path: [...afterReq.path],
        consumerId,
        beforeSchemaVersion: beforeConsumer.schemaVersion,
        afterSchemaVersion: afterConsumer.schemaVersion,
      };

      const eKey = eventKey(afterReq.event, afterReq.eventVersion);
      const beforeEvent = before.producers.get(afterReq.producerId)?.get(eKey);
      const afterEvent = after.producers.get(afterReq.producerId)?.get(eKey);
      const beforeVariant = beforeEvent?.variants.get(afterReq.variantId);
      const afterVariant = afterEvent?.variants.get(afterReq.variantId);

      const incomplete =
        !before.complete ||
        !after.complete ||
        (beforeEvent && !beforeEvent.complete) ||
        (afterEvent && !afterEvent.complete) ||
        (beforeVariant && !beforeVariant.complete) ||
        (afterVariant && !afterVariant.complete);

      if (incomplete) {
        push({ code: 'incomplete-scope', ...identity, index: afterReq.index });
        continue;
      }

      const fKey = pathKey(afterReq.path);
      const beforeField = beforeVariant?.fields.get(fKey);
      const afterField = afterVariant?.fields.get(fKey);

      if (
        !beforeField ||
        !afterField ||
        beforeField.bounds === null ||
        afterField.bounds === null
      ) {
        push({ code: 'missing-observation', ...identity, index: afterReq.index });
        continue;
      }

      const afterReachable = indexReachable(afterReq.index, afterField.bounds.maxItems);
      if (!afterReachable) {
        if (
          afterReq.required &&
          afterField.bounds.maxItems !== 'unbounded' &&
          indexReachable(beforeReq.index, beforeField.bounds.maxItems) &&
          maxItemsReduced(beforeField.bounds.maxItems, afterField.bounds.maxItems)
        ) {
          push({
            code: 'index-unreachable',
            ...identity,
            beforeIndex: beforeReq.index,
            afterIndex: afterReq.index,
            beforeMaxItems: beforeField.bounds.maxItems,
            afterMaxItems: afterField.bounds.maxItems,
          });
        }
        continue;
      }

      const isOptionalElement =
        !afterReq.required ||
        afterField.presence === 'optional' ||
        afterReq.index >= afterField.bounds.minItems;

      if (isOptionalElement) {
        push({
          code: 'optional-element-may-exist',
          ...identity,
          index: afterReq.index,
          required: afterReq.required,
          fieldPresence: afterField.presence,
          afterMinItems: afterField.bounds.minItems,
          afterMaxItems: afterField.bounds.maxItems,
        });
      }
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareString(a.producerId, b.producerId) ||
      compareString(a.event, b.event) ||
      compareString(a.eventVersion, b.eventVersion) ||
      compareString(a.variantId, b.variantId) ||
      comparePath(a.path, b.path) ||
      compareString(a.consumerId, b.consumerId) ||
      compareString(a.code, b.code) ||
      diagnosticIndex(a) - diagnosticIndex(b),
  );

  const status = diagnostics.some(
    (item) => item.code === 'incomplete-scope' || item.code === 'missing-observation',
  )
    ? 'inconclusive'
    : 'complete';

  return {
    validatorVersion: LOG_CONSUMER_ARRAY_INDEX_FIT_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status,
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
