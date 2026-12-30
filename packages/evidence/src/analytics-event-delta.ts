/** Offline comparison of caller-normalized analytics event declarations. */
export const ANALYTICS_EVENT_DELTA_VERSION = '1.0.0';

export interface AnalyticsPropertyDeclaration {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
}
export interface AnalyticsEventDeclaration {
  readonly name: string;
  readonly properties: readonly AnalyticsPropertyDeclaration[];
}
export interface AnalyticsEventInventory {
  readonly complete: boolean;
  readonly events: readonly AnalyticsEventDeclaration[];
}
export interface AnalyticsEventDeltaInput {
  readonly before: AnalyticsEventInventory;
  readonly after: AnalyticsEventInventory;
}
export type AnalyticsEventDeltaDiagnostic =
  | {
      readonly code: 'removed-event';
      readonly event: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'removed-required-property';
      readonly event: string;
      readonly property: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'property-became-optional';
      readonly event: string;
      readonly property: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'new-required-property';
      readonly event: string;
      readonly property: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'changed-property-type';
      readonly event: string;
      readonly property: string;
      readonly beforeType: string;
      readonly afterType: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const LIMIT_EVENTS = 1_000;
const LIMIT_PROPERTIES = 10_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const TYPE = /^[A-Za-z_][A-Za-z0-9_.<>|&,[\] ]{0,127}$/;

function inventory(
  value: AnalyticsEventInventory,
): Map<string, Map<string, AnalyticsPropertyDeclaration>> {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.events)
  )
    throw new Error('invalid inventory');
  if (value.events.length > LIMIT_EVENTS) throw new Error('invalid or oversized input');
  const events = new Map<string, Map<string, AnalyticsPropertyDeclaration>>();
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
    const properties = new Map<string, AnalyticsPropertyDeclaration>();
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
      )
        throw new Error('invalid property declaration');
      if (properties.has(property.name)) throw new Error('duplicate property declaration');
      properties.set(property.name, {
        name: property.name,
        type: property.type,
        required: property.required,
      });
    }
    events.set(event.name, properties);
  }
  return events;
}

/** Compares declarations only; completeness and extraction provenance belong to the caller. */
export function compareAnalyticsEventSchemas(input: AnalyticsEventDeltaInput): {
  readonly validatorVersion: typeof ANALYTICS_EVENT_DELTA_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly AnalyticsEventDeltaDiagnostic[];
} {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  // Validate both sides even when one is incomplete, so malformed reports fail consistently.
  const before = inventory(input.before);
  const after = inventory(input.after);
  if (!input.before.complete || !input.after.complete) {
    return {
      validatorVersion: ANALYTICS_EVENT_DELTA_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }
  const diagnostics: AnalyticsEventDeltaDiagnostic[] = [];
  for (const [event, oldProperties] of [...before].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const newProperties = after.get(event);
    if (!newProperties) {
      diagnostics.push({ code: 'removed-event', event, evidenceLevel: 'model_inferred' });
      continue;
    }
    const propertyNames = new Set([...oldProperties.keys(), ...newProperties.keys()]);
    for (const name of [...propertyNames].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
      const previous = oldProperties.get(name);
      const current = newProperties.get(name);
      if (previous?.required && !current) {
        diagnostics.push({
          code: 'removed-required-property',
          event,
          property: name,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      if (previous?.required && current && !current.required) {
        diagnostics.push({
          code: 'property-became-optional',
          event,
          property: name,
          evidenceLevel: 'model_inferred',
        });
      }
      if (current && (!previous || (!previous.required && current.required)) && current.required) {
        diagnostics.push({
          code: 'new-required-property',
          event,
          property: name,
          evidenceLevel: 'model_inferred',
        });
      }
      if (previous && current && previous.type !== current.type) {
        diagnostics.push({
          code: 'changed-property-type',
          event,
          property: name,
          beforeType: previous.type,
          afterType: current.type,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  return {
    validatorVersion: ANALYTICS_EVENT_DELTA_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
