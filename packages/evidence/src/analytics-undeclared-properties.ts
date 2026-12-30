import type { AnalyticsEventEmission } from './analytics-event-emissions.js';
import type { AnalyticsEventInventory } from './analytics-event-delta.js';

/** Offline observation of explicit emitted property names outside a supplied schema. */
export const ANALYTICS_UNDECLARED_PROPERTIES_VERSION = '1.0.0';

export interface AnalyticsUndeclaredPropertiesInput {
  readonly schema: AnalyticsEventInventory;
  readonly emissions: readonly AnalyticsEventEmission[];
}

export type AnalyticsUndeclaredPropertyObservation =
  | {
      readonly code: 'undeclared-property';
      readonly event: string;
      readonly property: string;
      readonly path: string;
      readonly line: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-schema';
      readonly event: string;
      readonly property: string;
      readonly path: string;
      readonly line: number;
      readonly evidenceLevel: 'model_inferred';
    };

export interface AnalyticsUndeclaredPropertiesResult {
  readonly validatorVersion: typeof ANALYTICS_UNDECLARED_PROPERTIES_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly observations: readonly AnalyticsUndeclaredPropertyObservation[];
}

const LIMIT_EVENTS = 1_000;
const LIMIT_EMISSIONS = 1_000;
const LIMIT_PROPERTIES = 10_000;
const LIMIT_PATH_LENGTH = 512;
const LIMIT_LINE = 1_000_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const TYPE = /^[A-Za-z_][A-Za-z0-9_.<>|&,[\] ]{0,127}$/;
const DRIVE_PREFIX = /^[A-Za-z]:/;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validatePath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > LIMIT_PATH_LENGTH) {
    throw new Error('invalid call-site path');
  }
  if (
    value.trim().length === 0 ||
    value.startsWith('/') ||
    value.includes('\\') ||
    DRIVE_PREFIX.test(value)
  ) {
    throw new Error('invalid call-site path');
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) throw new Error('invalid call-site path');
  }
  if (
    value.split('/').some((segment) => segment.length === 0 || segment === '.' || segment === '..')
  ) {
    throw new Error('invalid call-site path');
  }
  return value;
}

function validateInput(input: AnalyticsUndeclaredPropertiesInput): Map<string, Set<string>> {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const { schema, emissions } = input;
  if (
    !schema ||
    typeof schema !== 'object' ||
    typeof schema.complete !== 'boolean' ||
    !Array.isArray(schema.events)
  ) {
    throw new Error('invalid inventory');
  }
  if (
    schema.events.length > LIMIT_EVENTS ||
    !Array.isArray(emissions) ||
    emissions.length > LIMIT_EMISSIONS
  ) {
    throw new Error('invalid or oversized input');
  }

  const events = new Map<string, Set<string>>();
  let propertyCount = 0;
  for (const event of schema.events) {
    if (
      !event ||
      typeof event !== 'object' ||
      typeof event.name !== 'string' ||
      !IDENTIFIER.test(event.name) ||
      !Array.isArray(event.properties)
    ) {
      throw new Error('invalid event declaration');
    }
    if (events.has(event.name)) throw new Error('duplicate event declaration');
    const properties = new Set<string>();
    for (const property of event.properties) {
      if (++propertyCount > LIMIT_PROPERTIES) throw new Error('invalid or oversized input');
      if (
        !property ||
        typeof property !== 'object' ||
        typeof property.name !== 'string' ||
        !IDENTIFIER.test(property.name) ||
        typeof property.type !== 'string' ||
        !TYPE.test(property.type) ||
        typeof property.required !== 'boolean'
      ) {
        throw new Error('invalid property declaration');
      }
      if (properties.has(property.name)) throw new Error('duplicate property declaration');
      properties.add(property.name);
    }
    events.set(event.name, properties);
  }

  const callSites = new Set<string>();
  propertyCount = 0;
  for (const emission of emissions) {
    if (
      !emission ||
      typeof emission !== 'object' ||
      typeof emission.event !== 'string' ||
      !IDENTIFIER.test(emission.event) ||
      typeof emission.hasDynamicProperties !== 'boolean' ||
      !Array.isArray(emission.properties)
    ) {
      throw new Error('invalid event emission');
    }
    const path = validatePath(emission.path);
    if (!Number.isInteger(emission.line) || emission.line < 1 || emission.line > LIMIT_LINE)
      throw new Error('invalid call-site line');
    const key = `${emission.event}\0${path}\0${emission.line}`;
    if (callSites.has(key)) throw new Error('duplicate event emission');
    callSites.add(key);
    const names = new Set<string>();
    for (const property of emission.properties) {
      if (++propertyCount > LIMIT_PROPERTIES) throw new Error('invalid or oversized input');
      if (
        !property ||
        typeof property !== 'object' ||
        typeof property.name !== 'string' ||
        !IDENTIFIER.test(property.name) ||
        typeof property.type !== 'string' ||
        !TYPE.test(property.type)
      ) {
        throw new Error('invalid emitted property');
      }
      if (names.has(property.name)) throw new Error('duplicate emitted property');
      names.add(property.name);
    }
  }
  return events;
}

/** Reports only explicit property names on known events; dynamic contents are never inferred. */
export function observeAnalyticsUndeclaredProperties(
  input: AnalyticsUndeclaredPropertiesInput,
): AnalyticsUndeclaredPropertiesResult {
  const events = validateInput(input);
  const observations: AnalyticsUndeclaredPropertyObservation[] = [];
  for (const emission of input.emissions) {
    const declared = events.get(emission.event);
    // Unknown events remain the emission validator's responsibility.
    if (!declared) continue;
    for (const { name } of emission.properties) {
      if (declared.has(name)) continue;
      if (input.schema.complete) {
        observations.push({
          code: 'undeclared-property',
          event: emission.event,
          property: name,
          path: emission.path,
          line: emission.line,
          evidenceLevel: 'model_inferred',
        });
      } else {
        observations.push({
          code: 'inconclusive',
          reason: 'incomplete-schema',
          event: emission.event,
          property: name,
          path: emission.path,
          line: emission.line,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  observations.sort(
    (a, b) =>
      compareStrings(a.code, b.code) ||
      compareStrings(a.event, b.event) ||
      compareStrings(a.property, b.property) ||
      compareStrings(a.path, b.path) ||
      a.line - b.line,
  );
  return {
    validatorVersion: ANALYTICS_UNDECLARED_PROPERTIES_VERSION,
    status: input.schema.complete ? 'complete' : 'inconclusive',
    evidenceLevel: 'model_inferred',
    observations,
  };
}
