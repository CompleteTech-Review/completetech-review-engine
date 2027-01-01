/** Offline comparison of declared scalar defaults in structured log consumer contracts. */
export const LOG_FIELD_DEFAULT_DRIFT_VERSION = '1.0.0';

export type LogFieldDefaultType = 'string' | 'number' | 'boolean' | 'null';
export type LogFieldDefaultScalar = string | number | boolean | null;

export interface LogFieldDefaultLocation {
  readonly path: string;
  readonly line: number;
}

export interface LogFieldDefaultDeclaration {
  readonly stream: string;
  readonly consumer: string;
  /** Exact nested field path within the stream and consumer contract. */
  readonly path: readonly string[];
  readonly required: boolean;
  /** Optional explicit scalar default; omitted or undefined means undeclared. */
  readonly default?: LogFieldDefaultScalar;
  readonly location: LogFieldDefaultLocation;
}

export interface LogFieldDefaultDriftInventory {
  readonly complete: boolean;
  readonly fields: readonly LogFieldDefaultDeclaration[];
}

export interface LogFieldDefaultDriftInput {
  readonly before: LogFieldDefaultDriftInventory;
  readonly after: LogFieldDefaultDriftInventory;
}

export type LogFieldDefaultDriftDiagnostic =
  | { readonly code: 'inconclusive' }
  | {
      readonly code: 'default-changed';
      readonly stream: string;
      readonly consumer: string;
      readonly path: readonly string[];
      readonly valueType: LogFieldDefaultType;
      readonly beforeLocation: LogFieldDefaultLocation;
      readonly afterLocation: LogFieldDefaultLocation;
    };

export interface LogFieldDefaultDriftResult {
  readonly validatorVersion: typeof LOG_FIELD_DEFAULT_DRIFT_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly diagnostics: readonly LogFieldDefaultDriftDiagnostic[];
}

const MAX_FIELDS = 10_000;
const MAX_DEPTH = 8;
const MAX_DIAGNOSTICS = 20_000;
const MAX_DEFAULT_STRING_LENGTH = 4_096;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const LOCATION_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/;

type ValidDefault =
  | { readonly declared: false }
  | {
      readonly declared: true;
      readonly type: LogFieldDefaultType;
      readonly value: LogFieldDefaultScalar;
    };

interface ValidEntry {
  readonly stream: string;
  readonly consumer: string;
  readonly path: readonly string[];
  readonly required: boolean;
  readonly defaultValue: ValidDefault;
  readonly location: LogFieldDefaultLocation;
}

interface ValidInventory {
  readonly complete: boolean;
  readonly entries: Map<string, ValidEntry>;
}

function fail(): never {
  throw new Error('invalid input');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isValidLocation(value: unknown): value is LogFieldDefaultLocation {
  return (
    isPlainObject(value) &&
    typeof value.path === 'string' &&
    value.path.length <= 512 &&
    LOCATION_PATH.test(value.path) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0
  );
}

function isValidPath(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= MAX_DEPTH &&
    value.every((segment) => typeof segment === 'string' && IDENTIFIER.test(segment))
  );
}

function parseDefault(entry: Record<string, unknown>): ValidDefault {
  if (!Object.hasOwn(entry, 'default') || entry.default === undefined) {
    return { declared: false };
  }
  const value = entry.default;
  if (value === null) return { declared: true, type: 'null', value: null };
  if (typeof value === 'boolean') return { declared: true, type: 'boolean', value };
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail();
    return { declared: true, type: 'number', value };
  }
  if (typeof value === 'string') {
    if (value.length > MAX_DEFAULT_STRING_LENGTH) fail();
    return { declared: true, type: 'string', value };
  }
  fail();
}

function entryKey(stream: string, consumer: string, path: readonly string[]): string {
  return `${stream}\0${consumer}\0${JSON.stringify(path)}`;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePaths(a: readonly string[], b: readonly string[]): number {
  const limit = Math.min(a.length, b.length);
  for (let i = 0; i < limit; i += 1) {
    const order = compareStrings(a[i]!, b[i]!);
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

function validateInventory(value: unknown): ValidInventory {
  if (
    !isPlainObject(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.fields) ||
    value.fields.length > MAX_FIELDS
  ) {
    fail();
  }

  const entries = new Map<string, ValidEntry>();
  for (const field of value.fields) {
    if (
      !isPlainObject(field) ||
      typeof field.stream !== 'string' ||
      !IDENTIFIER.test(field.stream) ||
      typeof field.consumer !== 'string' ||
      !IDENTIFIER.test(field.consumer) ||
      !isValidPath(field.path) ||
      typeof field.required !== 'boolean' ||
      !isValidLocation(field.location)
    ) {
      fail();
    }

    const key = entryKey(field.stream, field.consumer, field.path);
    if (entries.has(key)) fail();

    entries.set(key, {
      stream: field.stream,
      consumer: field.consumer,
      path: [...field.path],
      required: field.required,
      defaultValue: parseDefault(field),
      location: { path: field.location.path, line: field.location.line },
    });
  }

  return { complete: value.complete, entries };
}

/**
 * Compares declared scalar defaults on retained optional fields matched by
 * stream, consumer, and exact nested path. Diagnostics omit raw default values.
 */
export function compareLogFieldDefaultDrift(
  input: LogFieldDefaultDriftInput,
): LogFieldDefaultDriftResult {
  if (!isPlainObject(input)) fail();
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);

  if (!before.complete || !after.complete) {
    return {
      validatorVersion: LOG_FIELD_DEFAULT_DRIFT_VERSION,
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    };
  }

  const diagnostics: Extract<LogFieldDefaultDriftDiagnostic, { code: 'default-changed' }>[] = [];
  for (const [key, afterEntry] of after.entries) {
    const beforeEntry = before.entries.get(key);
    if (!beforeEntry) continue;
    if (beforeEntry.required || afterEntry.required) continue;
    if (!beforeEntry.defaultValue.declared || !afterEntry.defaultValue.declared) continue;
    if (beforeEntry.defaultValue.type !== afterEntry.defaultValue.type) continue;
    if (beforeEntry.defaultValue.value === afterEntry.defaultValue.value) continue;

    if (diagnostics.length >= MAX_DIAGNOSTICS) fail();
    diagnostics.push({
      code: 'default-changed',
      stream: afterEntry.stream,
      consumer: afterEntry.consumer,
      path: [...afterEntry.path],
      valueType: afterEntry.defaultValue.type,
      beforeLocation: { ...beforeEntry.location },
      afterLocation: { ...afterEntry.location },
    });
  }

  diagnostics.sort(
    (a, b) =>
      compareStrings(a.stream, b.stream) ||
      compareStrings(a.consumer, b.consumer) ||
      comparePaths(a.path, b.path),
  );

  return {
    validatorVersion: LOG_FIELD_DEFAULT_DRIFT_VERSION,
    status: 'complete',
    evidenceCeiling: 'static_tool',
    diagnostics,
  };
}
