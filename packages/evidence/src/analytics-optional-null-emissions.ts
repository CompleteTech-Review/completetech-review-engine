import type { AnalyticsEventInventory } from './analytics-event-delta.js';

/** Compares normalized analytics emissions for nullability regressions offline. */
export const ANALYTICS_OPTIONAL_NULL_EMISSIONS_VERSION = '1.0.0';

export interface AnalyticsOptionalNullEmissionObservation {
  readonly identity: string;
  readonly event: string;
  readonly property: string;
  readonly kind: 'null' | 'value' | 'dynamic' | 'absent';
  readonly path: string;
  readonly line: number;
}

export interface AnalyticsOptionalNullEmissionSnapshot {
  readonly complete: boolean;
  readonly emissions: readonly AnalyticsOptionalNullEmissionObservation[];
}

export interface AnalyticsOptionalNullEmissionsInput {
  readonly before: AnalyticsEventInventory;
  readonly after: AnalyticsEventInventory;
  readonly base: AnalyticsOptionalNullEmissionSnapshot;
  readonly head: AnalyticsOptionalNullEmissionSnapshot;
}

export interface AnalyticsOptionalNullEmissionFinding {
  readonly code: 'explicit-null-for-non-nullable-property';
  readonly identity: string;
  readonly event: string;
  readonly property: string;
  readonly path: string;
  readonly line: number;
  readonly evidenceLevel: 'model_inferred';
}

export interface AnalyticsOptionalNullEmissionUncertainty {
  readonly reason:
    'incomplete-inventory' | 'absent-observation' | 'dynamic-value' | 'unknown-nullability';
  readonly identity?: string;
  readonly event?: string;
  readonly property?: string;
  readonly path?: string;
  readonly line?: number;
  readonly evidenceLevel: 'model_inferred';
}

export interface AnalyticsOptionalNullEmissionsResult {
  readonly validatorVersion: typeof ANALYTICS_OPTIONAL_NULL_EMISSIONS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly AnalyticsOptionalNullEmissionFinding[];
  readonly uncertainties: readonly AnalyticsOptionalNullEmissionUncertainty[];
}

const LIMIT_EVENTS = 1_000;
const LIMIT_PROPERTIES = 10_000;
const LIMIT_OBSERVATIONS = 2_000;
const LIMIT_TEXT = 512;
const LIMIT_LINE = 1_000_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const SAFE_IDENTITY = /^[A-Za-z0-9_.:-]{1,128}$/;
const DRIVE_PREFIX = /^[A-Za-z]:/;

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validatePath(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length < 1 ||
    value.length > LIMIT_TEXT ||
    value.trim() !== value ||
    value.startsWith('/') ||
    value.includes('\\') ||
    DRIVE_PREFIX.test(value) ||
    value.split('/').some((part) => !part || part === '.' || part === '..')
  )
    throw new Error('invalid call-site path');
  for (const char of value)
    if (char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)
      throw new Error('invalid call-site path');
  return value;
}

function readInventory(value: AnalyticsEventInventory): Map<string, Map<string, string>> {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.events) ||
    value.events.length > LIMIT_EVENTS
  )
    throw new Error('invalid inventory');
  let count = 0;
  const events = new Map<string, Map<string, string>>();
  for (const event of value.events) {
    if (
      !event ||
      typeof event !== 'object' ||
      typeof event.name !== 'string' ||
      !IDENTIFIER.test(event.name) ||
      !Array.isArray(event.properties) ||
      events.has(event.name)
    )
      throw new Error('invalid event declaration');
    const properties = new Map<string, string>();
    for (const property of event.properties) {
      if (
        ++count > LIMIT_PROPERTIES ||
        !property ||
        typeof property !== 'object' ||
        typeof property.name !== 'string' ||
        !IDENTIFIER.test(property.name) ||
        typeof property.type !== 'string' ||
        property.type.length > 128 ||
        typeof property.required !== 'boolean' ||
        properties.has(property.name)
      )
        throw new Error('invalid property declaration');
      properties.set(property.name, property.type);
    }
    events.set(event.name, properties);
  }
  return events;
}

function nullability(type: string | undefined): 'nullable' | 'non-nullable' | 'unknown' {
  if (type === undefined) return 'unknown';
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < type.length; i += 1) {
    const char = type[i]!;
    if (char === '<' || char === '[' || char === '(') depth += 1;
    else if (char === '>' || char === ']' || char === ')') depth -= 1;
    else if (char === '|' && depth === 0) {
      parts.push(type.slice(start, i).trim());
      start = i + 1;
    }
    if (depth < 0) return 'unknown';
  }
  if (depth !== 0) return 'unknown';
  parts.push(type.slice(start).trim());
  if (parts.some((part) => !part)) return 'unknown';
  if (parts.includes('null')) return 'nullable';
  if (parts.some((part) => !/^[A-Za-z_$][A-Za-z0-9_$.]*$/.test(part))) return 'unknown';
  return 'non-nullable';
}

function readSnapshot(
  snapshot: AnalyticsOptionalNullEmissionSnapshot,
): Map<string, AnalyticsOptionalNullEmissionObservation> {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.emissions) ||
    snapshot.emissions.length > LIMIT_OBSERVATIONS
  )
    throw new Error('invalid observations');
  const result = new Map<string, AnalyticsOptionalNullEmissionObservation>();
  for (const raw of snapshot.emissions) {
    if (
      !raw ||
      typeof raw !== 'object' ||
      typeof raw.identity !== 'string' ||
      !SAFE_IDENTITY.test(raw.identity) ||
      typeof raw.event !== 'string' ||
      !IDENTIFIER.test(raw.event) ||
      typeof raw.property !== 'string' ||
      !IDENTIFIER.test(raw.property) ||
      !['null', 'value', 'dynamic', 'absent'].includes(raw.kind)
    )
      throw new Error('invalid emission observation');
    const path = validatePath(raw.path);
    if (!Number.isInteger(raw.line) || raw.line < 1 || raw.line > LIMIT_LINE)
      throw new Error('invalid call-site line');
    const item = { ...raw, path } as AnalyticsOptionalNullEmissionObservation;
    const key = `${item.event}\0${item.property}\0${item.identity}`;
    const old = result.get(key);
    if (old && (old.kind !== item.kind || old.path !== item.path || old.line !== item.line))
      throw new Error('conflicting emission identity');
    result.set(key, item);
  }
  return result;
}

/** Reports newly incompatible explicit nulls from complete normalized observations. */
export function compareAnalyticsOptionalNullEmissions(
  input: AnalyticsOptionalNullEmissionsInput,
): AnalyticsOptionalNullEmissionsResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const before = readInventory(input.before);
  const after = readInventory(input.after);
  const base = readSnapshot(input.base);
  const head = readSnapshot(input.head);
  const findings: AnalyticsOptionalNullEmissionFinding[] = [];
  const uncertainties: AnalyticsOptionalNullEmissionUncertainty[] = [];
  const allComplete =
    input.before.complete && input.after.complete && input.base.complete && input.head.complete;
  if (!allComplete)
    uncertainties.push({ reason: 'incomplete-inventory', evidenceLevel: 'model_inferred' });

  for (const [key, current] of [...head].sort(([a], [b]) => compare(a, b))) {
    const previous = base.get(key);
    const oldType = before.get(current.event)?.get(current.property);
    const newType = after.get(current.event)?.get(current.property);
    const oldNullability = nullability(oldType);
    const newNullability = nullability(newType);
    if (current.kind === 'dynamic') {
      uncertainties.push({
        reason: 'dynamic-value',
        identity: current.identity,
        event: current.event,
        property: current.property,
        path: current.path,
        line: current.line,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (current.kind === 'absent') continue;
    if (newNullability === 'unknown' || oldNullability === 'unknown') {
      uncertainties.push({
        reason: 'unknown-nullability',
        identity: current.identity,
        event: current.event,
        property: current.property,
        path: current.path,
        line: current.line,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (!allComplete || current.kind !== 'null' || newNullability !== 'non-nullable') continue;
    if (previous?.kind === 'null' && oldNullability === 'non-nullable') continue;
    findings.push({
      code: 'explicit-null-for-non-nullable-property',
      identity: current.identity,
      event: current.event,
      property: current.property,
      path: current.path,
      line: current.line,
      evidenceLevel: 'model_inferred',
    });
  }
  findings.sort(
    (a, b) =>
      compare(a.event, b.event) ||
      compare(a.property, b.property) ||
      compare(a.identity, b.identity),
  );
  uncertainties.sort(
    (a, b) =>
      compare(a.reason, b.reason) ||
      compare(a.event ?? '', b.event ?? '') ||
      compare(a.property ?? '', b.property ?? '') ||
      compare(a.identity ?? '', b.identity ?? ''),
  );
  return {
    validatorVersion: ANALYTICS_OPTIONAL_NULL_EMISSIONS_VERSION,
    status: uncertainties.length ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    findings,
    uncertainties,
  };
}
