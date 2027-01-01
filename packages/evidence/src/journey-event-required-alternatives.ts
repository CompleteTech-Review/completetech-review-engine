import type { AnalyticsEventInventory } from './analytics-event-delta.js';
import {
  checkAnalyticsEventEmissions,
  type AnalyticsEventEmission,
} from './analytics-event-emissions.js';

/** Offline comparison of explicit exactly-one property constraints at event call sites. */
export const JOURNEY_EVENT_REQUIRED_ALTERNATIVES_VERSION = '1.0.0';

export interface JourneyEventRequiredAlternativeGroup {
  readonly event: string;
  readonly name: string;
  readonly properties: readonly string[];
}

export interface JourneyEventRequiredAlternativesSnapshot {
  readonly schemaRevision: string;
  readonly schema: AnalyticsEventInventory;
  readonly groups: readonly JourneyEventRequiredAlternativeGroup[];
  readonly emissions: readonly AnalyticsEventEmission[];
}

export interface JourneyEventRequiredAlternativesInput {
  readonly before: JourneyEventRequiredAlternativesSnapshot;
  readonly after: JourneyEventRequiredAlternativesSnapshot;
}

export type JourneyEventRequiredAlternativesDiagnostic =
  | {
      readonly code: 'none-present' | 'multiple-present';
      readonly event: string;
      readonly group: string;
      readonly properties: readonly string[];
      readonly path: string;
      readonly line: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-schema' | 'dynamic-properties';
      readonly event?: string;
      readonly group?: string;
      readonly path?: string;
      readonly line?: number;
      readonly evidenceLevel: 'model_inferred';
    };

export interface JourneyEventRequiredAlternativesResult {
  readonly validatorVersion: typeof JOURNEY_EVENT_REQUIRED_ALTERNATIVES_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly JourneyEventRequiredAlternativesDiagnostic[];
}

const LIMIT_ITEMS = 10_000;
const LIMIT_STRING = 512;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function validateSnapshot(value: JourneyEventRequiredAlternativesSnapshot): void {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.schemaRevision !== 'string' ||
    value.schemaRevision.length < 1 ||
    value.schemaRevision.length > LIMIT_STRING ||
    !Array.isArray(value.groups) ||
    !Array.isArray(value.emissions)
  )
    throw new Error('invalid snapshot');
  if (!value.schema || !Array.isArray(value.schema.events)) throw new Error('invalid inventory');
  if (value.groups.length > LIMIT_ITEMS) throw new Error('invalid or oversized input');
  if (value.groups.length * value.emissions.length > LIMIT_ITEMS)
    throw new Error('invalid or oversized input');
  const declarations = value.schema.events as AnalyticsEventInventory['events'];
  const events = new Map(
    declarations.map((event) => [
      event.name,
      new Set(event.properties.map((property) => property.name)),
    ]),
  );
  const groupKeys = new Set<string>();
  let total = 0;
  for (const group of value.groups) {
    if (
      !group ||
      typeof group !== 'object' ||
      typeof group.event !== 'string' ||
      !IDENTIFIER.test(group.event) ||
      typeof group.name !== 'string' ||
      !IDENTIFIER.test(group.name) ||
      !Array.isArray(group.properties) ||
      group.properties.length < 2
    )
      throw new Error('invalid alternative group');
    const key = `${group.event}\0${group.name}`;
    if (groupKeys.has(key)) throw new Error('duplicate alternative group');
    groupKeys.add(key);
    const members = new Set<string>();
    for (const property of group.properties) {
      if (++total > LIMIT_ITEMS) throw new Error('invalid or oversized input');
      if (typeof property !== 'string' || !IDENTIFIER.test(property))
        throw new Error('invalid alternative property');
      if (members.has(property)) throw new Error('duplicate alternative property');
      members.add(property);
      if (!events.get(group.event)?.has(property))
        throw new Error('alternative property is not declared');
    }
  }
}

/** Reports only newly definite violations of caller-declared exactly-one groups. */
export function compareJourneyEventRequiredAlternatives(
  input: JourneyEventRequiredAlternativesInput,
): JourneyEventRequiredAlternativesResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  validateSnapshot(input.before);
  validateSnapshot(input.after);
  // Reuse the established validation and normalization conventions for event inputs.
  // Each snapshot is validated by the existing helper, while its diagnostics are ignored.
  checkAnalyticsEventEmissions({ schema: input.before.schema, emissions: input.before.emissions });
  checkAnalyticsEventEmissions({ schema: input.after.schema, emissions: input.after.emissions });

  const diagnostics: JourneyEventRequiredAlternativesDiagnostic[] = [];
  let inconclusive = !input.before.schema.complete || !input.after.schema.complete;
  if (inconclusive)
    diagnostics.push({
      code: 'inconclusive',
      reason: 'incomplete-schema',
      evidenceLevel: 'model_inferred',
    });
  const beforeEmissions = new Map(
    input.before.emissions.map((emission) => [
      `${emission.event}\0${input.before.schemaRevision}\0${emission.path}\0${emission.line}`,
      emission,
    ]),
  );
  const beforeGroups = new Map(
    input.before.groups.map((group) => [`${group.event}\0${group.name}`, group]),
  );
  for (const group of input.after.groups) {
    const declared = new Set(group.properties);
    for (const emission of input.after.emissions) {
      if (emission.event !== group.event) continue;
      const identity = `${emission.event}\0${input.after.schemaRevision}\0${emission.path}\0${emission.line}`;
      const present = group.properties.filter((property) =>
        emission.properties.some((item) => item.name === property),
      );
      if (present.length === 1) continue;
      if (present.length === 0 && emission.hasDynamicProperties) {
        inconclusive = true;
        diagnostics.push({
          code: 'inconclusive',
          reason: 'dynamic-properties',
          event: group.event,
          group: group.name,
          path: emission.path,
          line: emission.line,
          evidenceLevel: 'model_inferred',
        });
        continue;
      }
      const priorKey = `${identity}\0${group.name}`;
      const priorEmission = beforeEmissions.get(identity);
      const priorGroup = beforeGroups.get(`${group.event}\0${group.name}`);
      if (!priorEmission || !priorGroup || priorKey.length === 0) continue;
      if (
        priorGroup.properties.length !== group.properties.length ||
        group.properties.some((property) => !priorGroup.properties.includes(property))
      )
        continue;
      const priorPresent = group.properties.filter((property) =>
        priorEmission.properties.some((item) => item.name === property),
      );
      if (priorPresent.length !== 1) continue;
      diagnostics.push({
        code: present.length === 0 ? 'none-present' : 'multiple-present',
        event: group.event,
        group: group.name,
        properties: present.length === 0 ? [...declared].sort(compare) : [...present].sort(compare),
        path: emission.path,
        line: emission.line,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  diagnostics.sort(
    (a, b) =>
      compare(a.code, b.code) ||
      compare(a.event ?? '', b.event ?? '') ||
      compare(a.group ?? '', b.group ?? '') ||
      compare(a.path ?? '', b.path ?? '') ||
      (a.line ?? 0) - (b.line ?? 0),
  );
  return {
    validatorVersion: JOURNEY_EVENT_REQUIRED_ALTERNATIVES_VERSION,
    status: inconclusive ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
