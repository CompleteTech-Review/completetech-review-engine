/** Offline comparison of explicit structured log string length bounds. */
export const LOG_FIELD_LENGTH_COMPATIBILITY_VERSION = '1.0.0';

export interface LogFieldLengthLocation {
  readonly path: string;
  readonly line: number;
}
export type LogFieldLengthUnit = 'bytes' | 'characters';
export interface LogFieldLengthConsumer {
  readonly id: string;
  readonly maxAccepted?: number;
  readonly unit: LogFieldLengthUnit;
  readonly location: LogFieldLengthLocation;
}
export interface LogFieldLengthEntry {
  readonly event: string;
  /** A dotted field path; compared as an exact identity within its event. */
  readonly fieldPath: string;
  readonly producer: {
    readonly maxEmitted?: number;
    readonly unit: LogFieldLengthUnit;
    readonly location: LogFieldLengthLocation;
  };
  readonly consumers: readonly LogFieldLengthConsumer[];
}
export interface LogFieldLengthInventory {
  readonly complete: boolean;
  readonly fields: readonly LogFieldLengthEntry[];
}
export interface LogFieldLengthCompatibilityInput {
  readonly before: LogFieldLengthInventory;
  readonly after: LogFieldLengthInventory;
}
export type LogFieldLengthCompatibilityDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'incompatible-length';
      readonly state: 'newly-incompatible' | 'existing-mismatch';
      readonly event: string;
      readonly fieldPath: string;
      readonly unit: LogFieldLengthUnit;
      readonly maxEmittedBefore: number;
      readonly maxEmittedAfter: number;
      readonly maxAcceptedBefore: number;
      readonly maxAcceptedAfter: number;
      readonly causes: readonly ('producer-widened' | 'consumer-narrowed')[];
      readonly producerLocations: readonly LogFieldLengthLocation[];
      readonly consumerLocations: readonly LogFieldLengthLocation[];
    };
export interface LogFieldLengthCompatibilityResult {
  readonly validatorVersion: typeof LOG_FIELD_LENGTH_COMPATIBILITY_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogFieldLengthCompatibilityDiagnostic[];
}
const FIELD_LIMIT = 10_000;
const CONSUMER_LIMIT = 10_000;
const DIAGNOSTIC_LIMIT = 20_000;
const ID = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
function fail(): never {
  throw new Error('invalid input');
}
function plain(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}
function validLocation(v: unknown): v is LogFieldLengthLocation {
  return (
    plain(v) &&
    typeof v.path === 'string' &&
    v.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(v.path) &&
    Number.isSafeInteger(v.line) &&
    (v.line as number) > 0
  );
}
function bound(v: unknown): v is number {
  return Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= 1_000_000_000;
}
function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function compareLocations(a: LogFieldLengthLocation, b: LogFieldLengthLocation): number {
  return cmp(a.path, b.path) || a.line - b.line;
}
type Valid = {
  complete: boolean;
  fields: Map<
    string,
    {
      event: string;
      fieldPath: string;
      unit: LogFieldLengthUnit;
      emitted?: number;
      producer: LogFieldLengthLocation;
      accepted?: number;
      consumers: LogFieldLengthLocation[];
    }
  >;
};
function validate(v: LogFieldLengthInventory): Valid {
  if (
    !plain(v) ||
    typeof v.complete !== 'boolean' ||
    !Array.isArray(v.fields) ||
    v.fields.length > FIELD_LIMIT
  )
    fail();
  const fields = new Map<string, Valid['fields'] extends Map<string, infer R> ? R : never>();
  let consumerCount = 0;
  for (const f of v.fields) {
    if (
      !plain(f) ||
      typeof f.event !== 'string' ||
      !ID.test(f.event) ||
      typeof f.fieldPath !== 'string' ||
      !ID.test(f.fieldPath) ||
      !plain(f.producer) ||
      !Array.isArray(f.consumers)
    )
      fail();
    const key = `${f.event}\0${f.fieldPath}`;
    if (
      fields.has(key) ||
      (f.producer.unit !== 'bytes' && f.producer.unit !== 'characters') ||
      !validLocation(f.producer.location) ||
      (f.producer.maxEmitted !== undefined && !bound(f.producer.maxEmitted))
    )
      fail();
    let accepted: number | undefined;
    const locations: LogFieldLengthLocation[] = [];
    const ids = new Set<string>();
    for (const c of f.consumers) {
      if (
        ++consumerCount > CONSUMER_LIMIT ||
        !plain(c) ||
        typeof c.id !== 'string' ||
        !ID.test(c.id) ||
        ids.has(c.id) ||
        (c.unit !== 'bytes' && c.unit !== 'characters') ||
        !validLocation(c.location) ||
        (c.maxAccepted !== undefined && !bound(c.maxAccepted))
      )
        fail();
      ids.add(c.id);
      if (
        c.unit === f.producer.unit &&
        c.maxAccepted !== undefined &&
        (accepted === undefined || c.maxAccepted < accepted)
      ) {
        accepted = c.maxAccepted;
        locations.length = 0;
        locations.push(c.location);
      } else if (c.unit === f.producer.unit && c.maxAccepted === accepted && accepted !== undefined)
        locations.push(c.location);
    }
    fields.set(key, {
      event: f.event,
      fieldPath: f.fieldPath,
      unit: f.producer.unit,
      ...(f.producer.maxEmitted === undefined ? {} : { emitted: f.producer.maxEmitted }),
      producer: f.producer.location,
      ...(accepted === undefined ? {} : { accepted }),
      consumers: locations,
    });
  }
  return { complete: v.complete, fields };
}
/** Compares explicit bounds in one unit; omitted bounds and cross-unit pairs remain unknown. */
export function compareLogFieldLengthCompatibility(
  input: LogFieldLengthCompatibilityInput,
): LogFieldLengthCompatibilityResult {
  if (!plain(input)) fail();
  const before = validate(input.before);
  const after = validate(input.after);
  if (!before.complete || !after.complete)
    return {
      validatorVersion: LOG_FIELD_LENGTH_COMPATIBILITY_VERSION,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: Extract<
    LogFieldLengthCompatibilityDiagnostic,
    { code: 'incompatible-length' }
  >[] = [];
  for (const [key, a] of after.fields) {
    const b = before.fields.get(key);
    if (
      a.emitted === undefined ||
      a.accepted === undefined ||
      b?.emitted === undefined ||
      b.accepted === undefined ||
      a.unit !== b.unit
    )
      continue;
    const wasBad = b.emitted > b.accepted;
    const isBad = a.emitted > a.accepted;
    if (!isBad || (!wasBad && a.emitted <= b.emitted && a.accepted >= b.accepted)) continue;
    if (diagnostics.length >= DIAGNOSTIC_LIMIT) fail();
    const causes: ('producer-widened' | 'consumer-narrowed')[] = [];
    if (a.emitted > b.emitted) causes.push('producer-widened');
    if (a.accepted < b.accepted) causes.push('consumer-narrowed');
    diagnostics.push({
      code: 'incompatible-length',
      state: wasBad ? 'existing-mismatch' : 'newly-incompatible',
      event: a.event,
      fieldPath: a.fieldPath,
      unit: a.unit,
      maxEmittedBefore: b.emitted,
      maxEmittedAfter: a.emitted,
      maxAcceptedBefore: b.accepted,
      maxAcceptedAfter: a.accepted,
      causes,
      producerLocations: [b.producer, a.producer],
      consumerLocations: [...b.consumers, ...a.consumers].sort(compareLocations),
    });
  }
  diagnostics.sort(
    (a, b) => cmp(a.event, b.event) || cmp(a.fieldPath, b.fieldPath) || cmp(a.unit, b.unit),
  );
  return {
    validatorVersion: LOG_FIELD_LENGTH_COMPATIBILITY_VERSION,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
