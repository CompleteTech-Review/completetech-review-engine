/** Offline comparison of explicit consumer measurement units with versioned structured log producer fields. */
export const LOG_CONSUMER_UNIT_FIT_VERSION = '1.0.0';

export type LogUnitFieldType = 'string' | 'number' | 'boolean';

export interface LogUnitSourceLocation {
  readonly path: string;
  readonly line: number;
  readonly column: number;
}

export interface LogUnitProducerField {
  readonly path: readonly string[];
  readonly type: LogUnitFieldType;
  /** Explicit caller-normalized unit identity; never guessed from field names. */
  readonly unit?: string;
  readonly location: LogUnitSourceLocation;
}

export interface LogUnitProducerVariant {
  readonly id: string;
  readonly complete: boolean;
  readonly fields: readonly LogUnitProducerField[];
}

export interface LogUnitProducerEvent {
  readonly name: string;
  readonly complete: boolean;
  readonly variants: readonly LogUnitProducerVariant[];
}

export interface LogUnitInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly events: readonly LogUnitProducerEvent[];
}

export interface LogUnitConversion {
  readonly fromUnit: string;
  readonly toUnit: string;
  readonly location: LogUnitSourceLocation;
}

export interface LogUnitConsumerRequirement {
  readonly event: string;
  readonly path: readonly string[];
  /** Explicit caller-normalized unit expected by the consumer; omitted means unknown. */
  readonly expectedUnit?: string;
  /** Optional explicit converter metadata applied by the consumer or a coordinated migration. */
  readonly conversion?: LogUnitConversion;
  readonly location: LogUnitSourceLocation;
}

export interface LogUnitConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly requirements: readonly LogUnitConsumerRequirement[];
}

export interface LogConsumerUnitFitInput {
  readonly before: LogUnitInventory;
  readonly after: LogUnitInventory;
  readonly consumers: readonly LogUnitConsumer[];
}

export type LogConsumerUnitFitDiagnostic =
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-inventory' | 'incomplete-event' | 'incomplete-variant';
      readonly consumerId?: string;
      readonly schemaVersion?: string;
      readonly event?: string;
      readonly path?: readonly string[];
      readonly variantId?: string;
    }
  | {
      readonly code: 'missing-producer-unit' | 'missing-consumer-unit';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly path: readonly string[];
      readonly variantId: string;
      readonly consumerLocation: LogUnitSourceLocation;
      readonly producerLocation: LogUnitSourceLocation;
      readonly producerType: LogUnitFieldType;
      readonly producerUnit?: string;
      readonly expectedUnit?: string;
    }
  | {
      readonly code: 'unit-mismatch';
      readonly consumerId: string;
      readonly schemaVersion: string;
      readonly event: string;
      readonly path: readonly string[];
      readonly variantId: string;
      readonly state: 'existing-mismatch' | 'newly-incompatible';
      readonly producerType: LogUnitFieldType;
      readonly beforeProducerUnit?: string;
      readonly afterProducerUnit: string;
      readonly expectedUnit: string;
      readonly consumerLocation: LogUnitSourceLocation;
      readonly producerLocation: LogUnitSourceLocation;
      readonly conversion?: LogUnitConversion;
    };

export interface LogConsumerUnitFitResult {
  readonly validatorVersion: typeof LOG_CONSUMER_UNIT_FIT_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogConsumerUnitFitDiagnostic[];
}

const EVENT_LIMIT = 1_000;
const FIELD_LIMIT = 10_000;
const CONSUMER_LIMIT = 1_000;
const REQUIREMENT_LIMIT = 10_000;
const DIAGNOSTIC_LIMIT = 20_000;
const MAX_PATH_DEPTH = 8;
const MAX_SOURCE_PATH_LENGTH = 512;
const MAX_LINE = 1_000_000;
const MAX_COLUMN = 1_000_000;

const VERSION_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;
const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const UNIT_PATTERN = /^[A-Za-z%][A-Za-z0-9_./%-]{0,63}$/;
const DRIVE_PREFIX = /^[A-Za-z]:/;
const FIELD_TYPES = new Set<string>(['string', 'number', 'boolean']);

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

function comparePaths(a: readonly string[], b: readonly string[]): number {
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const compared = compareStrings(a[index]!, b[index]!);
    if (compared !== 0) return compared;
  }
  return a.length - b.length;
}

function pathKey(path: readonly string[]): string {
  return JSON.stringify(path);
}

function copyLocation(location: LogUnitSourceLocation): LogUnitSourceLocation {
  return { path: location.path, line: location.line, column: location.column };
}

function copyConversion(conversion: LogUnitConversion): LogUnitConversion {
  return {
    fromUnit: conversion.fromUnit,
    toUnit: conversion.toUnit,
    location: copyLocation(conversion.location),
  };
}

function validateLocation(value: unknown): LogUnitSourceLocation {
  if (!isPlainObject(value)) fail();
  const path = value.path;
  const line = value.line;
  const column = value.column;
  if (
    typeof path !== 'string' ||
    path.length === 0 ||
    path.length > MAX_SOURCE_PATH_LENGTH ||
    path.trim().length === 0 ||
    path.startsWith('/') ||
    path.includes('\\') ||
    DRIVE_PREFIX.test(path)
  ) {
    fail();
  }
  for (let i = 0; i < path.length; i += 1) {
    const code = path.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) fail();
  }
  for (const segment of path.split('/')) {
    if (segment.length === 0 || segment === '.' || segment === '..') fail();
  }
  if (
    typeof line !== 'number' ||
    !Number.isSafeInteger(line) ||
    line < 1 ||
    line > MAX_LINE ||
    typeof column !== 'number' ||
    !Number.isSafeInteger(column) ||
    column < 1 ||
    column > MAX_COLUMN
  ) {
    fail();
  }
  return { path, line, column };
}

function validateFieldPath(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_PATH_DEPTH) fail();
  const copy: string[] = [];
  for (const segment of value) {
    if (typeof segment !== 'string' || !IDENTIFIER_PATTERN.test(segment)) fail();
    copy.push(segment);
  }
  return copy;
}

function validateUnit(value: unknown): string {
  if (typeof value !== 'string' || !UNIT_PATTERN.test(value)) fail();
  return value;
}

function validateConversion(value: unknown): LogUnitConversion {
  if (!isPlainObject(value)) fail();
  return {
    fromUnit: validateUnit(value.fromUnit),
    toUnit: validateUnit(value.toUnit),
    location: validateLocation(value.location),
  };
}

interface ValidField {
  readonly path: readonly string[];
  readonly type: LogUnitFieldType;
  readonly unit?: string;
  readonly location: LogUnitSourceLocation;
}

interface ValidVariant {
  readonly id: string;
  readonly complete: boolean;
  readonly fields: Map<string, ValidField>;
}

interface ValidEvent {
  readonly complete: boolean;
  readonly variants: Map<string, ValidVariant>;
}

interface ValidInventory {
  readonly complete: boolean;
  readonly version: string;
  readonly events: Map<string, ValidEvent>;
}

function validateInventory(value: unknown): ValidInventory {
  if (
    !isPlainObject(value) ||
    typeof value.complete !== 'boolean' ||
    typeof value.version !== 'string' ||
    !VERSION_PATTERN.test(value.version) ||
    !Array.isArray(value.events) ||
    value.events.length > EVENT_LIMIT
  ) {
    fail();
  }

  const events = new Map<string, ValidEvent>();
  let fieldCount = 0;

  for (const event of value.events) {
    if (
      !isPlainObject(event) ||
      typeof event.name !== 'string' ||
      !IDENTIFIER_PATTERN.test(event.name) ||
      events.has(event.name) ||
      typeof event.complete !== 'boolean' ||
      !Array.isArray(event.variants)
    ) {
      fail();
    }

    const variants = new Map<string, ValidVariant>();
    for (const variant of event.variants) {
      if (
        !isPlainObject(variant) ||
        typeof variant.id !== 'string' ||
        !IDENTIFIER_PATTERN.test(variant.id) ||
        variants.has(variant.id) ||
        typeof variant.complete !== 'boolean' ||
        !Array.isArray(variant.fields)
      ) {
        fail();
      }

      const fields = new Map<string, ValidField>();
      for (const field of variant.fields) {
        if (++fieldCount > FIELD_LIMIT) fail();
        if (
          !isPlainObject(field) ||
          typeof field.type !== 'string' ||
          !FIELD_TYPES.has(field.type)
        ) {
          fail();
        }
        const path = validateFieldPath(field.path);
        const key = pathKey(path);
        if (fields.has(key)) fail();
        const unit = field.unit !== undefined ? validateUnit(field.unit) : undefined;
        const location = validateLocation(field.location);
        fields.set(key, {
          path,
          type: field.type as LogUnitFieldType,
          ...(unit !== undefined ? { unit } : {}),
          location,
        });
      }

      variants.set(variant.id, {
        id: variant.id,
        complete: variant.complete,
        fields,
      });
    }

    events.set(event.name, {
      complete: event.complete,
      variants,
    });
  }

  return {
    complete: value.complete,
    version: value.version,
    events,
  };
}

interface ValidRequirement {
  readonly event: string;
  readonly path: readonly string[];
  readonly key: string;
  readonly expectedUnit?: string;
  readonly conversion?: LogUnitConversion;
  readonly location: LogUnitSourceLocation;
}

interface ValidConsumer {
  readonly id: string;
  readonly schemaVersion: string;
  readonly requirements: readonly ValidRequirement[];
}

function validateConsumers(value: unknown): readonly ValidConsumer[] {
  if (!Array.isArray(value) || value.length > CONSUMER_LIMIT) fail();
  const ids = new Set<string>();
  const consumers: ValidConsumer[] = [];
  let requirementCount = 0;

  for (const consumer of value) {
    if (
      !isPlainObject(consumer) ||
      typeof consumer.id !== 'string' ||
      !IDENTIFIER_PATTERN.test(consumer.id) ||
      ids.has(consumer.id) ||
      typeof consumer.schemaVersion !== 'string' ||
      !VERSION_PATTERN.test(consumer.schemaVersion) ||
      !Array.isArray(consumer.requirements)
    ) {
      fail();
    }
    ids.add(consumer.id);

    const seen = new Set<string>();
    const requirements: ValidRequirement[] = [];
    for (const requirement of consumer.requirements) {
      if (++requirementCount > REQUIREMENT_LIMIT) fail();
      if (
        !isPlainObject(requirement) ||
        typeof requirement.event !== 'string' ||
        !IDENTIFIER_PATTERN.test(requirement.event)
      ) {
        fail();
      }
      const path = validateFieldPath(requirement.path);
      const key = pathKey(path);
      const dedupeKey = `${requirement.event}\0${key}`;
      if (seen.has(dedupeKey)) fail();
      seen.add(dedupeKey);
      const expectedUnit =
        requirement.expectedUnit !== undefined ? validateUnit(requirement.expectedUnit) : undefined;
      const conversion =
        requirement.conversion !== undefined
          ? validateConversion(requirement.conversion)
          : undefined;
      const location = validateLocation(requirement.location);
      requirements.push({
        event: requirement.event,
        path,
        key,
        ...(expectedUnit !== undefined ? { expectedUnit } : {}),
        ...(conversion !== undefined ? { conversion } : {}),
        location,
      });
    }

    consumers.push({
      id: consumer.id,
      schemaVersion: consumer.schemaVersion,
      requirements,
    });
  }

  return consumers;
}

function matchesUnit(
  producerUnit: string,
  expectedUnit: string,
  conversion: LogUnitConversion | undefined,
): boolean {
  if (producerUnit === expectedUnit) return true;
  if (
    conversion !== undefined &&
    conversion.fromUnit === producerUnit &&
    conversion.toUnit === expectedUnit
  ) {
    return true;
  }
  return false;
}

function compareDiagnostics(
  a: LogConsumerUnitFitDiagnostic,
  b: LogConsumerUnitFitDiagnostic,
): number {
  return (
    compareStrings(a.consumerId ?? '', b.consumerId ?? '') ||
    compareStrings(a.event ?? '', b.event ?? '') ||
    comparePaths(a.path ?? [], b.path ?? []) ||
    compareStrings(a.variantId ?? '', b.variantId ?? '') ||
    compareStrings(a.code, b.code) ||
    compareStrings(
      a.code === 'inconclusive' ? a.reason : '',
      b.code === 'inconclusive' ? b.reason : '',
    )
  );
}

/**
 * Checks only caller-supplied consumer unit expectations, conversion metadata, and
 * versioned producer field declarations. Never guesses units from field names or reads logs.
 */
export function compareLogConsumerUnitFit(
  input: LogConsumerUnitFitInput,
): LogConsumerUnitFitResult {
  if (!isPlainObject(input)) fail();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const consumers = validateConsumers(input.consumers);

  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOG_CONSUMER_UNIT_FIT_VERSION,
      beforeVersion: before.version,
      afterVersion: after.version,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive', reason: 'incomplete-inventory' }],
    };
  }

  const diagnostics: LogConsumerUnitFitDiagnostic[] = [];
  let inconclusive = false;

  const pushDiagnostic = (diagnostic: LogConsumerUnitFitDiagnostic): void => {
    if (diagnostics.length >= DIAGNOSTIC_LIMIT) fail();
    diagnostics.push(diagnostic);
  };

  for (const consumer of consumers) {
    for (const requirement of consumer.requirements) {
      const afterEvent = after.events.get(requirement.event);
      if (!afterEvent) continue;

      if (!afterEvent.complete) {
        inconclusive = true;
        pushDiagnostic({
          code: 'inconclusive',
          reason: 'incomplete-event',
          consumerId: consumer.id,
          schemaVersion: consumer.schemaVersion,
          event: requirement.event,
          path: [...requirement.path],
        });
      }

      const beforeEvent = before.events.get(requirement.event);
      for (const [variantId, afterVariant] of afterEvent.variants) {
        if (!afterVariant.complete) {
          inconclusive = true;
          pushDiagnostic({
            code: 'inconclusive',
            reason: 'incomplete-variant',
            consumerId: consumer.id,
            schemaVersion: consumer.schemaVersion,
            event: requirement.event,
            path: [...requirement.path],
            variantId,
          });
        }

        const afterField = afterVariant.fields.get(requirement.key);
        if (!afterField || afterField.type !== 'number') continue;

        if (requirement.expectedUnit === undefined) {
          inconclusive = true;
          pushDiagnostic({
            code: 'missing-consumer-unit',
            consumerId: consumer.id,
            schemaVersion: consumer.schemaVersion,
            event: requirement.event,
            path: [...requirement.path],
            variantId,
            consumerLocation: copyLocation(requirement.location),
            producerLocation: copyLocation(afterField.location),
            producerType: afterField.type,
            ...(afterField.unit !== undefined ? { producerUnit: afterField.unit } : {}),
          });
          continue;
        }

        if (afterField.unit === undefined) {
          inconclusive = true;
          pushDiagnostic({
            code: 'missing-producer-unit',
            consumerId: consumer.id,
            schemaVersion: consumer.schemaVersion,
            event: requirement.event,
            path: [...requirement.path],
            variantId,
            consumerLocation: copyLocation(requirement.location),
            producerLocation: copyLocation(afterField.location),
            producerType: afterField.type,
            expectedUnit: requirement.expectedUnit,
          });
          continue;
        }

        if (matchesUnit(afterField.unit, requirement.expectedUnit, requirement.conversion)) {
          continue;
        }

        const beforeField = beforeEvent?.variants.get(variantId)?.fields.get(requirement.key);
        const state: 'existing-mismatch' | 'newly-incompatible' =
          beforeField?.unit !== undefined &&
          !matchesUnit(beforeField.unit, requirement.expectedUnit, requirement.conversion)
            ? 'existing-mismatch'
            : 'newly-incompatible';

        pushDiagnostic({
          code: 'unit-mismatch',
          consumerId: consumer.id,
          schemaVersion: consumer.schemaVersion,
          event: requirement.event,
          path: [...requirement.path],
          variantId,
          state,
          producerType: afterField.type,
          ...(beforeField?.unit !== undefined ? { beforeProducerUnit: beforeField.unit } : {}),
          afterProducerUnit: afterField.unit,
          expectedUnit: requirement.expectedUnit,
          consumerLocation: copyLocation(requirement.location),
          producerLocation: copyLocation(afterField.location),
          ...(requirement.conversion !== undefined
            ? { conversion: copyConversion(requirement.conversion) }
            : {}),
        });
      }
    }
  }

  diagnostics.sort(compareDiagnostics);
  return {
    validatorVersion: LOG_CONSUMER_UNIT_FIT_VERSION,
    beforeVersion: before.version,
    afterVersion: after.version,
    status: inconclusive ? 'inconclusive' : 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
