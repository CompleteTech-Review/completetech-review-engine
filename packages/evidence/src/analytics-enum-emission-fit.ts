import type { AnalyticsEventInventory } from './analytics-event-delta.js';

/** Compares normalized JourneyWise literal emissions across two schema revisions. */
export const ANALYTICS_ENUM_EMISSION_FIT_VERSION = '1.0.0';

export interface AnalyticsEnumEmissionObservation {
  readonly identity: string;
  readonly event: string;
  readonly property: string;
  readonly kind: 'literal' | 'dynamic' | 'absent';
  readonly value?: string;
  readonly path: string;
  readonly line: number;
}

export interface AnalyticsEnumEmissionSnapshot {
  readonly complete: boolean;
  readonly emissions: readonly AnalyticsEnumEmissionObservation[];
}

export interface AnalyticsEnumEmissionFitInput {
  readonly before: AnalyticsEventInventory;
  readonly after: AnalyticsEventInventory;
  readonly base: AnalyticsEnumEmissionSnapshot;
  readonly head: AnalyticsEnumEmissionSnapshot;
}

export interface AnalyticsEnumEmissionFinding {
  readonly code: 'incompatible-literal';
  readonly event: string;
  readonly property: string;
  readonly identity: string;
  readonly value: string;
  readonly path: string;
  readonly line: number;
  readonly allowedValues: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface AnalyticsEnumEmissionUncertainty {
  readonly reason: 'incomplete-inventory' | 'absent-observation' | 'dynamic-value';
  readonly event?: string;
  readonly property?: string;
  readonly identity?: string;
  readonly path?: string;
  readonly line?: number;
  readonly evidenceLevel: 'model_inferred';
}

export interface AnalyticsEnumEmissionFitResult {
  readonly validatorVersion: typeof ANALYTICS_ENUM_EMISSION_FIT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly AnalyticsEnumEmissionFinding[];
  readonly uncertainties: readonly AnalyticsEnumEmissionUncertainty[];
}

const LIMIT_EVENTS = 1_000;
const LIMIT_PROPERTIES = 10_000;
const LIMIT_OBSERVATIONS = 2_000;
const LIMIT_TEXT = 512;
const LIMIT_LINE = 1_000_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const SAFE_IDENTITY = /^[A-Za-z0-9_.:-]{1,128}$/;
const DRIVE_PREFIX = /^[A-Za-z]:/;

function hasControlCharacters(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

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
    DRIVE_PREFIX.test(value)
  )
    throw new Error('invalid call-site path');
  if (value.split('/').some((part) => !part || part === '.' || part === '..'))
    throw new Error('invalid call-site path');
  for (const char of value)
    if (char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)
      throw new Error('invalid call-site path');
  return value;
}

function readInventory(value: AnalyticsEventInventory): Map<string, Map<string, string[] | null>> {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.events) ||
    value.events.length > LIMIT_EVENTS
  )
    throw new Error('invalid inventory');
  let count = 0;
  const events = new Map<string, Map<string, string[] | null>>();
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
    const properties = new Map<string, string[] | null>();
    for (const property of event.properties) {
      if (
        ++count > LIMIT_PROPERTIES ||
        !property ||
        typeof property !== 'object' ||
        typeof property.name !== 'string' ||
        !IDENTIFIER.test(property.name) ||
        typeof property.type !== 'string' ||
        property.type.length > 128 ||
        hasControlCharacters(property.type) ||
        typeof property.required !== 'boolean' ||
        properties.has(property.name)
      )
        throw new Error('invalid property declaration');
      properties.set(property.name, parseClosedStrings(property.type));
    }
    events.set(event.name, properties);
  }
  return events;
}

function parseClosedStrings(type: string): string[] | null {
  const values: string[] = [];
  let i = 0;
  while (i < type.length) {
    while (type[i] === ' ') i += 1;
    if (type[i] !== '"') return null;
    const start = i++;
    let escaped = false;
    while (i < type.length) {
      const ch = type[i++]!;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') break;
    }
    if (type[i - 1] !== '"') return null;
    const token = type.slice(start, i);
    let parsed: unknown;
    try {
      parsed = JSON.parse(token);
    } catch {
      return null;
    }
    if (typeof parsed !== 'string') return null;
    values.push(parsed);
    while (type[i] === ' ') i += 1;
    if (i === type.length) break;
    if (type[i] !== '|') return null;
    i += 1;
  }
  return values.length ? [...new Set(values)].sort(compare) : null;
}

function readSnapshot(
  snapshot: AnalyticsEnumEmissionSnapshot,
): Map<string, AnalyticsEnumEmissionObservation> {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.emissions) ||
    snapshot.emissions.length > LIMIT_OBSERVATIONS
  )
    throw new Error('invalid observations');
  const result = new Map<string, AnalyticsEnumEmissionObservation>();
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
      !['literal', 'dynamic', 'absent'].includes(raw.kind)
    )
      throw new Error('invalid emission observation');
    const path = validatePath(raw.path);
    if (!Number.isInteger(raw.line) || raw.line < 1 || raw.line > LIMIT_LINE)
      throw new Error('invalid call-site line');
    if (
      raw.kind === 'literal'
        ? typeof raw.value !== 'string' || raw.value.length > LIMIT_TEXT
        : raw.value !== undefined
    )
      throw new Error('invalid literal observation');
    const key = `${raw.event}\0${raw.property}\0${raw.identity}`;
    const item = {
      identity: raw.identity,
      event: raw.event,
      property: raw.property,
      kind: raw.kind,
      ...(raw.kind === 'literal' ? { value: raw.value } : {}),
      path,
      line: raw.line,
    } as AnalyticsEnumEmissionObservation;
    const old = result.get(key);
    if (
      old &&
      (old.kind !== item.kind ||
        old.value !== item.value ||
        old.path !== item.path ||
        old.line !== item.line)
    )
      throw new Error('conflicting emission identity');
    result.set(key, item);
  }
  return result;
}

/** Reports newly incompatible literals from complete normalized observations only. */
export function compareAnalyticsEnumEmissionFit(
  input: AnalyticsEnumEmissionFitInput,
): AnalyticsEnumEmissionFitResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const before = readInventory(input.before);
  const after = readInventory(input.after);
  const base = readSnapshot(input.base);
  const head = readSnapshot(input.head);
  const findings: AnalyticsEnumEmissionFinding[] = [];
  const uncertainties: AnalyticsEnumEmissionUncertainty[] = [];
  if (
    !input.before.complete ||
    !input.after.complete ||
    !input.base.complete ||
    !input.head.complete
  )
    uncertainties.push({ reason: 'incomplete-inventory', evidenceLevel: 'model_inferred' });
  const inventoriesComplete =
    input.before.complete && input.after.complete && input.base.complete && input.head.complete;
  const keys = [...head.keys()].sort(compare);
  for (const key of keys) {
    const current = head.get(key)!;
    const old = base.get(key);
    if (!old)
      uncertainties.push({
        reason: 'absent-observation',
        event: current.event,
        property: current.property,
        identity: current.identity,
        path: current.path,
        line: current.line,
        evidenceLevel: 'model_inferred',
      });
    const allowed = after.get(current.event)?.get(current.property);
    const oldAllowed = before.get(current.event)?.get(current.property);
    if (allowed === undefined || allowed === null) continue;
    if (current.kind === 'absent' || current.kind === 'dynamic') {
      uncertainties.push({
        reason: current.kind === 'absent' ? 'absent-observation' : 'dynamic-value',
        event: current.event,
        property: current.property,
        identity: current.identity,
        path: current.path,
        line: current.line,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (allowed.includes(current.value!)) continue;
    if (old?.kind === 'absent' || old?.kind === 'dynamic') {
      uncertainties.push({
        reason: old.kind === 'absent' ? 'absent-observation' : 'dynamic-value',
        event: old.event,
        property: old.property,
        identity: old.identity,
        path: old.path,
        line: old.line,
        evidenceLevel: 'model_inferred',
      });
      continue;
    }
    if (!inventoriesComplete) continue;
    const previouslyBad =
      old?.kind === 'literal' &&
      oldAllowed !== null &&
      oldAllowed !== undefined &&
      !oldAllowed.includes(old.value!);
    if (!previouslyBad)
      findings.push({
        code: 'incompatible-literal',
        event: current.event,
        property: current.property,
        identity: current.identity,
        value: current.value!,
        path: current.path,
        line: current.line,
        allowedValues: allowed,
        evidenceLevel: 'model_inferred',
      });
  }
  for (const [key, old] of base) {
    if (head.has(key)) continue;
    uncertainties.push({
      reason: 'absent-observation',
      event: old.event,
      property: old.property,
      identity: old.identity,
      path: old.path,
      line: old.line,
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
    validatorVersion: ANALYTICS_ENUM_EMISSION_FIT_VERSION,
    status: uncertainties.length ? 'inconclusive' : 'complete',
    evidenceLevel: 'model_inferred',
    findings,
    uncertainties,
  };
}
