import type { QueryDispatchMultiplicity } from './loop-query-serialization.js';

/**
 * Compares caller-normalized projected result byte upper bounds for repeated reads.
 * Estimates do not inspect or execute code, connect to a database, or measure runtime traffic.
 */
export const LOOP_QUERY_REPEATED_PAYLOAD_VERSION = '1.0.0';

export type RepeatedPayloadMultiplicity = QueryDispatchMultiplicity;

export type RepeatedPayloadSupportedEncoding = 'fixed' | 'utf8' | 'binary';

export interface LoopQueryRepeatedPayloadField {
  readonly fieldName: string;
  /** Explicit upper bound in bytes for this projected field, or null when unknown. */
  readonly maxBytes: number | null;
  /** Caller-supplied encoding; only fixed, utf8, and binary are supported. */
  readonly encoding: string;
}

export interface LoopQueryRepeatedPayloadSite {
  /** Stable identity supplied by the caller across revisions (same scheme as loop-query-serialization). */
  readonly functionIdentity: string;
  /** Stable identity of this read site within its function. */
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: RepeatedPayloadMultiplicity;
  /** Explicit finite upper bound on rows returned per call, or null when unknown/unbounded. */
  readonly rowsPerCall: number | null;
  /** Projected fields selected by this read site. */
  readonly fields: readonly LoopQueryRepeatedPayloadField[];
}

export interface LoopQueryRepeatedPayloadSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryRepeatedPayloadSite[];
}

export interface LoopQueryRepeatedPayloadInput {
  readonly before: LoopQueryRepeatedPayloadSnapshot;
  readonly after: LoopQueryRepeatedPayloadSnapshot;
  /** Common call count supplied for both revisions, or null when unknown. */
  readonly calls: number | null;
}

export type RepeatedPayloadUnavailableReason =
  | 'incomplete-snapshot'
  | 'missing-workload'
  | 'unknown-rows-per-call'
  | 'unknown-field-width'
  | 'duplicate-projection'
  | 'unsupported-encoding'
  | 'arithmetic-overflow';

export type RepeatedPayloadFieldChangeKind = 'added' | 'removed' | 'widened' | 'narrowed';

export interface RepeatedPayloadFieldChange {
  readonly fieldName: string;
  readonly kind: RepeatedPayloadFieldChangeKind;
  readonly beforeMaxBytes: number | null;
  readonly afterMaxBytes: number | null;
  readonly byteDelta: number;
}

interface RepeatedPayloadLocation {
  readonly file: string;
  readonly line: number;
  readonly rowsPerCall: number;
  readonly selectedFieldCount: number;
  readonly estimatedBytesPerRow: number;
  readonly estimatedTotalBytes: number;
}

export type LoopQueryRepeatedPayloadDiagnostic =
  | {
      readonly code: 'repeated-payload-increased';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly calls: number;
      readonly before: RepeatedPayloadLocation;
      readonly after: RepeatedPayloadLocation;
      readonly estimatedByteIncrease: number;
      readonly fieldChanges: readonly RepeatedPayloadFieldChange[];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'unavailable';
      readonly reason: RepeatedPayloadUnavailableReason;
      readonly functionIdentity?: string;
      readonly siteIdentity?: string;
    };

const SITE_LIMIT = 10_000;
const FIELD_LIMIT = 10_000;
const SUPPORTED_ENCODINGS = new Set<string>(['fixed', 'utf8', 'binary']);

function validText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function validFile(value: unknown): value is string {
  return (
    validText(value, 1024) &&
    /^[A-Za-z0-9_@./-]+$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function siteKey(functionIdentity: string, siteIdentity: string): string {
  return `${functionIdentity.length}:${functionIdentity}${siteIdentity}`;
}

function checkedAdd(left: number, right: number): number | null {
  if (left > Number.MAX_SAFE_INTEGER - right) return null;
  return left + right;
}

function checkedMultiply(left: number, right: number): number | null {
  if (left === 0 || right === 0) return 0;
  if (left > Math.floor(Number.MAX_SAFE_INTEGER / right)) return null;
  return left * right;
}

function normalizeFields(fields: unknown): readonly LoopQueryRepeatedPayloadField[] {
  if (!Array.isArray(fields) || fields.length > FIELD_LIMIT)
    throw new Error('invalid or oversized loop query repeated payload fields');
  const normalized: LoopQueryRepeatedPayloadField[] = [];
  for (const field of fields) {
    if (
      !field ||
      typeof field !== 'object' ||
      Array.isArray(field) ||
      !validText(field.fieldName, 512) ||
      !validText(field.encoding, 128) ||
      (field.maxBytes !== null && (!Number.isSafeInteger(field.maxBytes) || field.maxBytes < 0))
    )
      throw new Error('invalid loop query repeated payload field');
    normalized.push({
      fieldName: field.fieldName,
      maxBytes: field.maxBytes,
      encoding: field.encoding,
    });
  }
  return normalized;
}

function normalizeSnapshot(
  value: LoopQueryRepeatedPayloadSnapshot,
): Map<string, LoopQueryRepeatedPayloadSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query repeated payload inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query repeated payload inventory');

  const sites = new Map<string, LoopQueryRepeatedPayloadSite>();
  const functionNames = new Map<string, string>();
  for (const site of value.sites) {
    if (
      !site ||
      typeof site !== 'object' ||
      Array.isArray(site) ||
      !validText(site.functionIdentity, 512) ||
      !validText(site.siteIdentity, 512) ||
      !validText(site.functionName, 512) ||
      !validFile(site.file) ||
      !Number.isSafeInteger(site.line) ||
      site.line < 1 ||
      !['unknown', 'single', 'repeated'].includes(site.multiplicity) ||
      (site.rowsPerCall !== null &&
        (!Number.isSafeInteger(site.rowsPerCall) || site.rowsPerCall < 0))
    )
      throw new Error('invalid loop query repeated payload site');

    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query repeated payload site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query repeated payload function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, {
      functionIdentity: site.functionIdentity,
      siteIdentity: site.siteIdentity,
      functionName: site.functionName,
      file: site.file,
      line: site.line,
      multiplicity: site.multiplicity,
      rowsPerCall: site.rowsPerCall,
      fields: normalizeFields(site.fields),
    });
  }
  return sites;
}

type EvaluatedSite =
  | {
      readonly ok: true;
      readonly fieldBytes: Map<string, number>;
      readonly rowsPerCall: number;
      readonly selectedFieldCount: number;
      readonly estimatedBytesPerRow: number;
      readonly estimatedTotalBytes: number;
    }
  | {
      readonly ok: false;
      readonly reason: RepeatedPayloadUnavailableReason;
    };

function evaluateSite(site: LoopQueryRepeatedPayloadSite, calls: number): EvaluatedSite {
  if (site.rowsPerCall === null) return { ok: false, reason: 'unknown-rows-per-call' };

  const fieldBytes = new Map<string, number>();
  let estimatedBytesPerRow = 0;
  for (const field of site.fields) {
    if (fieldBytes.has(field.fieldName)) return { ok: false, reason: 'duplicate-projection' };
    if (!SUPPORTED_ENCODINGS.has(field.encoding))
      return { ok: false, reason: 'unsupported-encoding' };
    if (field.maxBytes === null) return { ok: false, reason: 'unknown-field-width' };
    const nextRowBytes = checkedAdd(estimatedBytesPerRow, field.maxBytes);
    if (nextRowBytes === null) return { ok: false, reason: 'arithmetic-overflow' };
    fieldBytes.set(field.fieldName, field.maxBytes);
    estimatedBytesPerRow = nextRowBytes;
  }

  const perCallBytes = checkedMultiply(estimatedBytesPerRow, site.rowsPerCall);
  if (perCallBytes === null) return { ok: false, reason: 'arithmetic-overflow' };
  const estimatedTotalBytes = checkedMultiply(perCallBytes, calls);
  if (estimatedTotalBytes === null) return { ok: false, reason: 'arithmetic-overflow' };

  return {
    ok: true,
    fieldBytes,
    rowsPerCall: site.rowsPerCall,
    selectedFieldCount: site.fields.length,
    estimatedBytesPerRow,
    estimatedTotalBytes,
  };
}

function diffFieldChanges(
  beforeFields: Map<string, number>,
  afterFields: Map<string, number>,
): RepeatedPayloadFieldChange[] {
  const names = [...new Set([...beforeFields.keys(), ...afterFields.keys()])].sort();
  const changes: RepeatedPayloadFieldChange[] = [];
  for (const fieldName of names) {
    const previous = beforeFields.get(fieldName);
    const current = afterFields.get(fieldName);
    if (previous === undefined && current !== undefined) {
      changes.push({
        fieldName,
        kind: 'added',
        beforeMaxBytes: null,
        afterMaxBytes: current,
        byteDelta: current,
      });
    } else if (previous !== undefined && current === undefined) {
      changes.push({
        fieldName,
        kind: 'removed',
        beforeMaxBytes: previous,
        afterMaxBytes: null,
        byteDelta: -previous,
      });
    } else if (previous !== undefined && current !== undefined && previous !== current) {
      changes.push({
        fieldName,
        kind: current > previous ? 'widened' : 'narrowed',
        beforeMaxBytes: previous,
        afterMaxBytes: current,
        byteDelta: current - previous,
      });
    }
  }
  return changes;
}

/**
 * Caller establishes identity stability, inventory completeness, common workload, and byte bounds.
 * Output totals are static upper-bound estimates without database or runtime measurements.
 */
export function compareLoopQueryRepeatedPayload(input: LoopQueryRepeatedPayloadInput): {
  readonly validatorVersion: typeof LOOP_QUERY_REPEATED_PAYLOAD_VERSION;
  readonly status: 'complete' | 'unavailable';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryRepeatedPayloadDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query repeated payload input');
  if (input.calls !== null && (!Number.isSafeInteger(input.calls) || input.calls < 0))
    throw new Error('invalid loop query repeated payload workload');

  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (!input.before.complete || !input.after.complete) {
    return {
      validatorVersion: LOOP_QUERY_REPEATED_PAYLOAD_VERSION,
      status: 'unavailable',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'unavailable', reason: 'incomplete-snapshot' }],
    };
  }
  if (input.calls === null) {
    return {
      validatorVersion: LOOP_QUERY_REPEATED_PAYLOAD_VERSION,
      status: 'unavailable',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'unavailable', reason: 'missing-workload' }],
    };
  }

  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const unavailable: LoopQueryRepeatedPayloadDiagnostic[] = [];
  const increases: LoopQueryRepeatedPayloadDiagnostic[] = [];

  for (const key of keys) {
    const previous = before.get(key);
    const current = after.get(key);
    if (
      !previous ||
      !current ||
      previous.multiplicity !== 'repeated' ||
      current.multiplicity !== 'repeated'
    )
      continue;

    const evaluatedBefore = evaluateSite(previous, input.calls);
    if (!evaluatedBefore.ok) {
      unavailable.push({
        code: 'unavailable',
        reason: evaluatedBefore.reason,
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
      });
      continue;
    }

    const evaluatedAfter = evaluateSite(current, input.calls);
    if (!evaluatedAfter.ok) {
      unavailable.push({
        code: 'unavailable',
        reason: evaluatedAfter.reason,
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
      });
      continue;
    }

    if (evaluatedAfter.estimatedTotalBytes <= evaluatedBefore.estimatedTotalBytes) continue;

    increases.push({
      code: 'repeated-payload-increased',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      calls: input.calls,
      before: {
        file: previous.file,
        line: previous.line,
        rowsPerCall: evaluatedBefore.rowsPerCall,
        selectedFieldCount: evaluatedBefore.selectedFieldCount,
        estimatedBytesPerRow: evaluatedBefore.estimatedBytesPerRow,
        estimatedTotalBytes: evaluatedBefore.estimatedTotalBytes,
      },
      after: {
        file: current.file,
        line: current.line,
        rowsPerCall: evaluatedAfter.rowsPerCall,
        selectedFieldCount: evaluatedAfter.selectedFieldCount,
        estimatedBytesPerRow: evaluatedAfter.estimatedBytesPerRow,
        estimatedTotalBytes: evaluatedAfter.estimatedTotalBytes,
      },
      estimatedByteIncrease:
        evaluatedAfter.estimatedTotalBytes - evaluatedBefore.estimatedTotalBytes,
      fieldChanges: diffFieldChanges(evaluatedBefore.fieldBytes, evaluatedAfter.fieldBytes),
      evidenceLevel: 'model_inferred',
    });
  }

  if (unavailable.length > 0) {
    return {
      validatorVersion: LOOP_QUERY_REPEATED_PAYLOAD_VERSION,
      status: 'unavailable',
      evidenceLevel: 'model_inferred',
      diagnostics: unavailable,
    };
  }

  return {
    validatorVersion: LOOP_QUERY_REPEATED_PAYLOAD_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics: increases,
  };
}
