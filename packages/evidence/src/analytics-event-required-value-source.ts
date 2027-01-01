/** Offline comparison of declared journey emission bindings and UI state fields. */
export const ANALYTICS_EVENT_REQUIRED_VALUE_SOURCE_VERSION = '1.0.0';

export interface AnalyticsRequiredSourceProperty {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
}

export type AnalyticsValueBinding =
  | { readonly kind: 'field'; readonly field: string; readonly type: string }
  | {
      readonly kind: 'constant';
      readonly type: string;
      readonly value: string | number | boolean | null;
    }
  | { readonly kind: 'unknown' };

export interface AnalyticsRequiredSourceBinding {
  readonly property: string;
  readonly value: AnalyticsValueBinding;
}

export interface AnalyticsRequiredSourceEmission {
  readonly eventVersion: string;
  readonly event: string;
  readonly bindings: readonly AnalyticsRequiredSourceBinding[];
}

export interface AnalyticsRequiredSourceTransition {
  readonly name: string;
  readonly route: string;
  readonly availableUiFields: readonly string[];
  readonly emissions: readonly AnalyticsRequiredSourceEmission[];
}

export interface AnalyticsRequiredSourceInventory {
  readonly complete: boolean;
  readonly events: readonly {
    readonly version: string;
    readonly name: string;
    readonly properties: readonly AnalyticsRequiredSourceProperty[];
  }[];
  readonly transitions: readonly AnalyticsRequiredSourceTransition[];
}

export interface AnalyticsEventRequiredValueSourceInput {
  readonly before: AnalyticsRequiredSourceInventory;
  readonly after: AnalyticsRequiredSourceInventory;
}

export type AnalyticsEventRequiredValueSourceDiagnostic =
  | {
      readonly code: 'required-binding-source-missing';
      readonly eventVersion: string;
      readonly event: string;
      readonly transition: string;
      readonly route: string;
      readonly property: string;
      readonly field: string;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'partial-inventory' | 'unknown-expression';
      readonly eventVersion?: string;
      readonly event?: string;
      readonly transition?: string;
      readonly property?: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface AnalyticsEventRequiredValueSourceResult {
  readonly validatorVersion: typeof ANALYTICS_EVENT_REQUIRED_VALUE_SOURCE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly AnalyticsEventRequiredValueSourceDiagnostic[];
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const ROUTE = /^\/?[A-Za-z0-9_./-]{1,255}$/;
const TYPE = /^[A-Za-z_][A-Za-z0-9_.<>|&,[\] ]{0,127}$/;
const LIMIT_EVENTS = 1_000;
const LIMIT_TRANSITIONS = 1_000;
const LIMIT_PROPERTIES = 10_000;

function key(...parts: string[]): string {
  return parts.join('\0');
}

function validateInventory(value: AnalyticsRequiredSourceInventory): void {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.events) ||
    !Array.isArray(value.transitions)
  )
    throw new Error('invalid inventory');
  if (value.events.length > LIMIT_EVENTS || value.transitions.length > LIMIT_TRANSITIONS)
    throw new Error('invalid or oversized input');
  const events = new Set<string>();
  let properties = 0;
  for (const event of value.events) {
    if (
      !event ||
      typeof event.version !== 'string' ||
      !IDENTIFIER.test(event.version) ||
      typeof event.name !== 'string' ||
      !IDENTIFIER.test(event.name) ||
      !Array.isArray(event.properties)
    )
      throw new Error('invalid event declaration');
    const eventKey = key(event.version, event.name);
    if (events.has(eventKey)) throw new Error('duplicate event declaration');
    events.add(eventKey);
    const names = new Set<string>();
    for (const property of event.properties) {
      if (++properties > LIMIT_PROPERTIES) throw new Error('invalid or oversized input');
      if (
        !property ||
        typeof property.name !== 'string' ||
        !IDENTIFIER.test(property.name) ||
        typeof property.type !== 'string' ||
        !TYPE.test(property.type) ||
        typeof property.required !== 'boolean'
      )
        throw new Error('invalid property declaration');
      if (names.has(property.name)) throw new Error('duplicate property declaration');
      names.add(property.name);
    }
  }
  const transitionKeys = new Set<string>();
  for (const transition of value.transitions) {
    if (
      !transition ||
      typeof transition.name !== 'string' ||
      !IDENTIFIER.test(transition.name) ||
      typeof transition.route !== 'string' ||
      !ROUTE.test(transition.route) ||
      transition.route.split('/').some((segment: string) => segment === '..' || segment === '.') ||
      !Array.isArray(transition.availableUiFields) ||
      !Array.isArray(transition.emissions)
    )
      throw new Error('invalid transition');
    const transitionKey = key(transition.route, transition.name);
    if (transitionKeys.has(transitionKey)) throw new Error('duplicate transition');
    transitionKeys.add(transitionKey);
    const fields = new Set<string>();
    for (const field of transition.availableUiFields) {
      if (typeof field !== 'string' || !IDENTIFIER.test(field)) throw new Error('invalid UI field');
      if (fields.has(field)) throw new Error('duplicate UI field');
      fields.add(field);
    }
    const emissionKeys = new Set<string>();
    for (const emission of transition.emissions) {
      if (
        !emission ||
        typeof emission.eventVersion !== 'string' ||
        !IDENTIFIER.test(emission.eventVersion) ||
        typeof emission.event !== 'string' ||
        !IDENTIFIER.test(emission.event) ||
        !Array.isArray(emission.bindings)
      )
        throw new Error('invalid emission');
      if (emissionKeys.has(key(emission.eventVersion, emission.event)))
        throw new Error('duplicate emission');
      emissionKeys.add(key(emission.eventVersion, emission.event));
      const bindingNames = new Set<string>();
      for (const binding of emission.bindings) {
        if (
          !binding ||
          typeof binding.property !== 'string' ||
          !IDENTIFIER.test(binding.property) ||
          !binding.value ||
          typeof binding.value !== 'object'
        )
          throw new Error('invalid binding');
        if (bindingNames.has(binding.property)) throw new Error('duplicate binding');
        bindingNames.add(binding.property);
        const value = binding.value;
        if (value.kind === 'field') {
          if (
            typeof value.field !== 'string' ||
            !IDENTIFIER.test(value.field) ||
            typeof value.type !== 'string' ||
            !TYPE.test(value.type)
          )
            throw new Error('invalid field reference');
        } else if (value.kind === 'constant') {
          if (
            typeof value.type !== 'string' ||
            !TYPE.test(value.type) ||
            !(
              value.value === null ||
              typeof value.value === 'string' ||
              typeof value.value === 'number' ||
              typeof value.value === 'boolean'
            ) ||
            (typeof value.value === 'number' && !Number.isFinite(value.value))
          )
            throw new Error('invalid constant');
        } else if (value.kind !== 'unknown') throw new Error('invalid binding expression');
      }
    }
  }
}

function typeMatches(expected: string, actual: string): boolean {
  const choices = expected.replace(/\s+/g, '').split('|');
  return choices.includes(actual.replace(/\s+/g, ''));
}

/** Compares declarations only; it never evaluates expressions or handles customer values. */
export function compareAnalyticsEventRequiredValueSources(
  input: AnalyticsEventRequiredValueSourceInput,
): AnalyticsEventRequiredValueSourceResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  validateInventory(input.before);
  validateInventory(input.after);
  const base = {
    validatorVersion:
      ANALYTICS_EVENT_REQUIRED_VALUE_SOURCE_VERSION as typeof ANALYTICS_EVENT_REQUIRED_VALUE_SOURCE_VERSION,
    evidenceLevel: 'model_inferred' as const,
  };
  if (!input.before.complete || !input.after.complete)
    return {
      ...base,
      status: 'inconclusive',
      diagnostics: [
        { code: 'inconclusive', reason: 'partial-inventory', evidenceLevel: 'model_inferred' },
      ],
    };

  const afterEvents = new Map(
    input.after.events.map((event) => [key(event.version, event.name), event]),
  );
  const afterTransitions = new Map(
    input.after.transitions.map((transition) => [
      key(transition.route, transition.name),
      transition,
    ]),
  );
  const diagnostics: AnalyticsEventRequiredValueSourceDiagnostic[] = [];
  for (const oldTransition of input.before.transitions) {
    const newTransition = afterTransitions.get(key(oldTransition.route, oldTransition.name));
    if (!newTransition) continue;
    const newEmissions = new Map(
      newTransition.emissions.map((emission) => [
        key(emission.eventVersion, emission.event),
        emission,
      ]),
    );
    for (const oldEmission of oldTransition.emissions) {
      const identity = key(oldEmission.eventVersion, oldEmission.event);
      const priorEvent = input.before.events.find(
        (event) => key(event.version, event.name) === identity,
      );
      const currentEvent = afterEvents.get(identity);
      const currentEmission = newEmissions.get(identity);
      if (!priorEvent || !currentEvent || !currentEmission) continue;
      for (const priorProperty of priorEvent.properties) {
        if (
          !priorProperty.required ||
          !currentEvent.properties.some(
            (property) =>
              property.name === priorProperty.name &&
              property.required &&
              property.type === priorProperty.type,
          )
        )
          continue;
        const oldBinding = oldEmission.bindings.find(
          (binding) => binding.property === priorProperty.name,
        );
        const newBinding = currentEmission.bindings.find(
          (binding) => binding.property === priorProperty.name,
        );
        if (oldBinding?.value.kind === 'unknown' || newBinding?.value.kind === 'unknown') {
          diagnostics.push({
            code: 'inconclusive',
            reason: 'unknown-expression',
            eventVersion: oldEmission.eventVersion,
            event: oldEmission.event,
            transition: oldTransition.name,
            property: priorProperty.name,
            evidenceLevel: 'model_inferred',
          });
          continue;
        }
        if (oldBinding?.value.kind !== 'field' || newBinding?.value.kind !== 'field') continue;
        const oldField = oldBinding.value;
        const newField = newBinding.value;
        if (
          !oldTransition.availableUiFields.includes(oldField.field) ||
          !typeMatches(priorProperty.type, oldField.type)
        )
          continue;
        if (!newTransition.availableUiFields.includes(newField.field))
          diagnostics.push({
            code: 'required-binding-source-missing',
            eventVersion: oldEmission.eventVersion,
            event: oldEmission.event,
            transition: oldTransition.name,
            route: oldTransition.route,
            property: priorProperty.name,
            field: newField.field,
            evidenceLevel: 'model_inferred',
          });
      }
    }
  }
  diagnostics.sort((a, b) => {
    const left = key(
      a.code,
      a.eventVersion ?? '',
      a.event ?? '',
      a.transition ?? '',
      a.property ?? '',
    );
    const right = key(
      b.code,
      b.eventVersion ?? '',
      b.event ?? '',
      b.transition ?? '',
      b.property ?? '',
    );
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return {
    ...base,
    status: diagnostics.some((item) => item.code === 'inconclusive') ? 'inconclusive' : 'complete',
    diagnostics,
  };
}
