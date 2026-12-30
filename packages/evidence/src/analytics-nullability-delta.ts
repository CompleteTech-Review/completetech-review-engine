/** Offline comparison of caller-normalized analytics property nullability. */
export const ANALYTICS_NULLABILITY_DELTA_VERSION = '1.0.0';

export type AnalyticsNullability = 'nullable' | 'non-null' | 'unknown';

export interface AnalyticsNullabilityPropertyDeclaration {
  readonly name: string;
  /** Retained as metadata only; primitive type deltas belong to analytics-event-delta. */
  readonly type: string;
  readonly required: boolean;
  readonly nullability: AnalyticsNullability;
}

export interface AnalyticsNullabilityEventDeclaration {
  readonly name: string;
  readonly properties: readonly AnalyticsNullabilityPropertyDeclaration[];
}

export interface AnalyticsNullabilityInventory {
  readonly complete: boolean;
  readonly events: readonly AnalyticsNullabilityEventDeclaration[];
}

export interface AnalyticsNullabilityDeltaInput {
  readonly before: AnalyticsNullabilityInventory;
  readonly after: AnalyticsNullabilityInventory;
}

export type AnalyticsNullabilityObservation =
  | {
      readonly code: 'required-property-became-nullable';
      readonly event: string;
      readonly property: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-inventory' | 'unknown-nullability';
      readonly event?: string;
      readonly property?: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface AnalyticsNullabilityDeltaResult {
  readonly validatorVersion: typeof ANALYTICS_NULLABILITY_DELTA_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly observations: readonly AnalyticsNullabilityObservation[];
}

const LIMIT_EVENTS = 1_000;
const LIMIT_PROPERTIES = 10_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const TYPE = /^[A-Za-z_][A-Za-z0-9_.<>|&,[\] ]{0,127}$/;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateInventory(
  value: AnalyticsNullabilityInventory,
): Map<string, Map<string, AnalyticsNullabilityPropertyDeclaration>> {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.events)
  )
    throw new Error('invalid inventory');
  if (value.events.length > LIMIT_EVENTS) throw new Error('invalid or oversized input');

  const events = new Map<string, Map<string, AnalyticsNullabilityPropertyDeclaration>>();
  let propertyCount = 0;
  for (const event of value.events) {
    if (
      !event ||
      typeof event !== 'object' ||
      typeof event.name !== 'string' ||
      !IDENTIFIER.test(event.name) ||
      !Array.isArray(event.properties)
    )
      throw new Error('invalid event declaration');
    if (events.has(event.name)) throw new Error('duplicate event declaration');
    const properties = new Map<string, AnalyticsNullabilityPropertyDeclaration>();
    for (const property of event.properties) {
      if (++propertyCount > LIMIT_PROPERTIES) throw new Error('invalid or oversized input');
      if (
        !property ||
        typeof property !== 'object' ||
        typeof property.name !== 'string' ||
        !IDENTIFIER.test(property.name) ||
        typeof property.type !== 'string' ||
        !TYPE.test(property.type) ||
        typeof property.required !== 'boolean' ||
        !['nullable', 'non-null', 'unknown'].includes(property.nullability)
      )
        throw new Error('invalid property declaration');
      if (properties.has(property.name)) throw new Error('duplicate property declaration');
      properties.set(property.name, {
        name: property.name,
        type: property.type,
        required: property.required,
        nullability: property.nullability,
      });
    }
    events.set(event.name, properties);
  }
  return events;
}

/** Compares declarations only; extraction provenance and completeness belong to the caller. */
export function compareAnalyticsNullabilityDelta(
  input: AnalyticsNullabilityDeltaInput,
): AnalyticsNullabilityDeltaResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  // Validate both sides even when one inventory is partial.
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const observations: AnalyticsNullabilityObservation[] = [];

  if (!input.before.complete || !input.after.complete) {
    observations.push({
      code: 'inconclusive',
      reason: 'incomplete-inventory',
      evidenceLevel: 'model_inferred',
    });
  } else {
    for (const [eventName, oldProperties] of [...before].sort(([a], [b]) => compareStrings(a, b))) {
      const newProperties = after.get(eventName);
      if (!newProperties) continue;
      for (const propertyName of [...oldProperties.keys()].sort(compareStrings)) {
        const previous = oldProperties.get(propertyName)!;
        const current = newProperties.get(propertyName);
        // Added and removed properties are handled by analytics-event-delta.
        if (!current || !previous.required || !current.required) continue;
        if (previous.nullability === 'unknown' || current.nullability === 'unknown') {
          observations.push({
            code: 'inconclusive',
            reason: 'unknown-nullability',
            event: eventName,
            property: propertyName,
            evidenceLevel: 'model_inferred',
          });
        } else if (previous.nullability === 'non-null' && current.nullability === 'nullable') {
          observations.push({
            code: 'required-property-became-nullable',
            event: eventName,
            property: propertyName,
            evidenceLevel: 'model_inferred',
          });
        }
      }
    }
  }

  observations.sort((a, b) => {
    const byCode = compareStrings(a.code, b.code);
    if (byCode !== 0) return byCode;
    const byEvent = compareStrings(a.event ?? '', b.event ?? '');
    if (byEvent !== 0) return byEvent;
    const byProperty = compareStrings(a.property ?? '', b.property ?? '');
    if (byProperty !== 0) return byProperty;
    return compareStrings(
      a.code === 'inconclusive' ? a.reason : '',
      b.code === 'inconclusive' ? b.reason : '',
    );
  });
  return {
    validatorVersion: ANALYTICS_NULLABILITY_DELTA_VERSION,
    status: observations.some((item) => item.code === 'inconclusive') ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    observations,
  };
}
