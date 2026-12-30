/** Offline comparison of caller-normalized JourneyWise analytics declarations. */
export const JOURNEY_EVENT_ENUM_LOSS_VERSION = '1.0.0';

export interface JourneyEventEnumProperty {
  readonly name: string;
  readonly type: string;
  /** Complete finite string domain. Omit only when the domain is unknown. */
  readonly choices?: readonly string[];
}

export interface JourneyEventEnumDeclaration {
  readonly event: string;
  readonly complete: boolean;
  readonly properties: readonly JourneyEventEnumProperty[];
}

export type JourneyEventEnumLossDiagnostic =
  | {
      readonly code: 'removed-string-choices';
      readonly event: string;
      readonly property: string;
      readonly removedChoiceCount: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'changed-primitive-type';
      readonly event: string;
      readonly property: string;
      readonly beforeType: string;
      readonly afterType: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

export interface JourneyEventEnumLossResult {
  readonly validatorVersion: typeof JOURNEY_EVENT_ENUM_LOSS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly removedChoiceCount: number;
  readonly changedPrimitiveTypeCount: number;
  readonly diagnostics: readonly JourneyEventEnumLossDiagnostic[];
}

const MAX_ITEMS = 10_000;
const MAX_STRING = 512;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/;
const TYPES = new Set(['string', 'number', 'integer', 'boolean', 'null']);
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function inconclusive(): JourneyEventEnumLossResult {
  return {
    validatorVersion: JOURNEY_EVENT_ENUM_LOSS_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    removedChoiceCount: 0,
    changedPrimitiveTypeCount: 0,
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  };
}

function normalize(input: unknown): Map<string, JourneyEventEnumDeclaration> | null {
  if (!Array.isArray(input) || input.length > MAX_ITEMS) return null;
  const events = new Map<string, JourneyEventEnumDeclaration>();
  let total = input.length;
  for (const event of input) {
    if (
      event === null ||
      typeof event !== 'object' ||
      Array.isArray(event) ||
      Object.getPrototypeOf(event) !== Object.prototype ||
      Object.keys(event).some((key) => !['event', 'complete', 'properties'].includes(key)) ||
      typeof event.event !== 'string' ||
      !IDENTIFIER.test(event.event) ||
      event.complete !== true ||
      !Array.isArray(event.properties)
    )
      return null;
    if (events.has(event.event)) return null;
    const properties = new Map<string, JourneyEventEnumProperty>();
    for (const property of event.properties) {
      if (
        ++total > MAX_ITEMS ||
        property === null ||
        typeof property !== 'object' ||
        Array.isArray(property) ||
        Object.getPrototypeOf(property) !== Object.prototype ||
        Object.keys(property).some((key) => !['name', 'type', 'choices'].includes(key)) ||
        typeof property.name !== 'string' ||
        !IDENTIFIER.test(property.name) ||
        typeof property.type !== 'string' ||
        !TYPES.has(property.type) ||
        properties.has(property.name)
      )
        return null;
      if (
        property.choices !== undefined &&
        (!Array.isArray(property.choices) ||
          property.choices.length === 0 ||
          property.choices.some(
            (choice: unknown) => typeof choice !== 'string' || choice.length > MAX_STRING,
          ))
      )
        return null;
      total += property.choices?.length ?? 0;
      if (total > MAX_ITEMS) return null;
      properties.set(property.name, property as JourneyEventEnumProperty);
    }
    events.set(event.event, {
      event: event.event,
      complete: true,
      properties: [...properties.values()],
    });
  }
  return events;
}

/** Compares complete retained declarations. Diagnostics never contain choice strings. */
export function compareJourneyEventEnumLoss(
  before: unknown,
  after: unknown,
): JourneyEventEnumLossResult {
  const oldEvents = normalize(before);
  const newEvents = normalize(after);
  if (!oldEvents || !newEvents) return inconclusive();
  const diagnostics: JourneyEventEnumLossDiagnostic[] = [];
  let removedChoiceCount = 0;
  for (const eventName of [...oldEvents.keys()].sort(compare)) {
    const oldEvent = oldEvents.get(eventName)!;
    const newEvent = newEvents.get(eventName);
    if (!newEvent) continue;
    const oldProperties = new Map(oldEvent.properties.map((property) => [property.name, property]));
    const newProperties = new Map(newEvent.properties.map((property) => [property.name, property]));
    for (const propertyName of [...oldProperties.keys()].sort(compare)) {
      const oldProperty = oldProperties.get(propertyName)!;
      const newProperty = newProperties.get(propertyName);
      if (!newProperty) continue;
      if (oldProperty.type !== newProperty.type) {
        diagnostics.push({
          code: 'changed-primitive-type',
          event: eventName,
          property: propertyName,
          beforeType: oldProperty.type,
          afterType: newProperty.type,
          evidenceLevel: 'model_inferred',
        });
      }
      if (oldProperty.type !== 'string' || newProperty.type !== 'string') continue;
      if (oldProperty.choices === undefined || newProperty.choices === undefined)
        return inconclusive();
      const accepted = new Set(newProperty.choices);
      const removed = new Set(oldProperty.choices.filter((choice) => !accepted.has(choice)));
      if (removed.size > 0) {
        removedChoiceCount += removed.size;
        diagnostics.push({
          code: 'removed-string-choices',
          event: eventName,
          property: propertyName,
          removedChoiceCount: removed.size,
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  diagnostics.sort((a, b) => {
    if (a.code === 'inconclusive' || b.code === 'inconclusive') return compare(a.code, b.code);
    return compare(a.event, b.event) || compare(a.property, b.property) || compare(a.code, b.code);
  });
  return {
    validatorVersion: JOURNEY_EVENT_ENUM_LOSS_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    removedChoiceCount,
    changedPrimitiveTypeCount: diagnostics.filter((item) => item.code === 'changed-primitive-type')
      .length,
    diagnostics,
  };
}
