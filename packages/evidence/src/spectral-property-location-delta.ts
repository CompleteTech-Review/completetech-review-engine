import { repositoryRelativePath, type ChangeMatch } from './changed-lines.js';
import {
  SPECTRAL_JSON_ADMISSION_VERSION,
  type SpectralJsonAdmissionDiagnostic,
} from './spectral-json-admission.js';

/** Offline property-aware comparison of admitted Spectral JSON diagnostics. */
export const SPECTRAL_PROPERTY_LOCATION_DELTA_VERSION = '1.0.0';

const LIMIT = 1000;
const PROPERTY_DEPTH_LIMIT = 64;
const PROPERTY_SEGMENT_LIMIT = 256;
const MAX_PATH_LENGTH = 512;
const MAX_RULE_LENGTH = 256;
const MAX_VERSION_LENGTH = 128;

const CHANGE_MATCHES = new Set<ChangeMatch>([
  'changed_line',
  'changed_file',
  'unchanged_file',
  'unmapped',
]);

export interface SpectralPropertyLocationSnapshot {
  /** Trusted Spectral tool version executed for this snapshot. */
  readonly toolVersion: string;
  /** Trusted ruleset revision identifier for this snapshot. */
  readonly rulesetRevision: string;
  /** Whether the caller attests that report coverage is complete. */
  readonly complete: boolean;
  /** Output returned by `admitSpectralJsonObservations`. */
  readonly admission: {
    readonly validatorVersion: typeof SPECTRAL_JSON_ADMISSION_VERSION;
    readonly diagnostics: readonly SpectralJsonAdmissionDiagnostic[];
  };
}

export interface SpectralPropertyLocationDeltaInput {
  readonly before: SpectralPropertyLocationSnapshot;
  readonly after: SpectralPropertyLocationSnapshot;
}

export interface NormalizedSpectralLocation {
  readonly path: string;
  readonly start: { readonly line: number; readonly column: number };
  readonly end: { readonly line: number; readonly column: number };
}

export interface SpectralPropertyLocationEntry {
  readonly severity: number;
  readonly location: NormalizedSpectralLocation;
  readonly change: ChangeMatch;
}

export type SpectralPropertyDeltaStatus =
  'unchanged' | 'moved' | 'severity_changed' | 'moved_and_severity_changed' | 'added' | 'removed';

export interface SpectralPropertyLocationFinding {
  readonly status: SpectralPropertyDeltaStatus;
  readonly document: string;
  readonly rule: string;
  readonly propertyPath: readonly (string | number)[];
  readonly before: SpectralPropertyLocationEntry | null;
  readonly after: SpectralPropertyLocationEntry | null;
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

export interface SpectralPropertyLocationDeltaResult {
  readonly validatorVersion: typeof SPECTRAL_PROPERTY_LOCATION_DELTA_VERSION;
  readonly status: 'complete' | 'incomplete';
  readonly toolVersion: string;
  readonly rulesetRevision: string;
  readonly incompleteSides: readonly ('before' | 'after')[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
  readonly findings: readonly SpectralPropertyLocationFinding[];
}

interface ValidatedDiagnostic {
  readonly document: string;
  readonly rule: string;
  readonly propertyPath: readonly (string | number)[];
  readonly propertyKey: string;
  readonly entry: SpectralPropertyLocationEntry;
}

interface DiagnosticGroup {
  readonly document: string;
  readonly rule: string;
  readonly propertyPath: readonly (string | number)[];
  readonly propertyKey: string;
  readonly before: SpectralPropertyLocationEntry[];
  readonly after: SpectralPropertyLocationEntry[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function denseArray(value: unknown, limit: number): value is readonly unknown[] {
  return (
    Array.isArray(value) &&
    value.length <= limit &&
    Array.from({ length: value.length }, (_, index) => Object.hasOwn(value, index)).every(Boolean)
  );
}

function validIdentifier(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length <= maxLength &&
    /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]*$/u.test(value)
  );
}

function validVersion(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= MAX_VERSION_LENGTH &&
    /^[A-Za-z0-9_][A-Za-z0-9_.+-]*$/u.test(value)
  );
}

function validPosition(
  value: unknown,
): value is { readonly line: number; readonly column: number } {
  if (!record(value)) return false;
  return (
    Number.isSafeInteger(value.line) &&
    (value.line as number) >= 1 &&
    (value.line as number) < Number.MAX_SAFE_INTEGER &&
    Number.isSafeInteger(value.column) &&
    (value.column as number) >= 1 &&
    (value.column as number) < Number.MAX_SAFE_INTEGER
  );
}

function validLocation(value: unknown): value is NormalizedSpectralLocation {
  if (
    !record(value) ||
    typeof value.path !== 'string' ||
    value.path.length > MAX_PATH_LENGTH ||
    !validPosition(value.start) ||
    !validPosition(value.end)
  )
    return false;
  try {
    if (repositoryRelativePath(value.path, 'invalid_input') !== value.path) return false;
  } catch {
    return false;
  }
  const { start, end } = value;
  return end.line > start.line || (end.line === start.line && end.column >= start.column);
}

function validPropertyPath(value: unknown): value is readonly (string | number)[] {
  if (!denseArray(value, PROPERTY_DEPTH_LIMIT)) return false;
  return value.every(
    (segment) =>
      (typeof segment === 'string' &&
        segment.length <= PROPERTY_SEGMENT_LIMIT &&
        ![...segment].some((character) => {
          const code = character.charCodeAt(0);
          return code < 32 || code === 127;
        })) ||
      (Number.isSafeInteger(segment) && (segment as number) >= 0),
  );
}

function typedPropertyKey(propertyPath: readonly (string | number)[]): string {
  return JSON.stringify(
    propertyPath.map((segment) => (typeof segment === 'number' ? ['n', segment] : ['s', segment])),
  );
}

function groupKey(document: string, rule: string, propertyKey: string): string {
  return JSON.stringify([document, rule, propertyKey]);
}

function rangeKey(location: NormalizedSpectralLocation): string {
  return JSON.stringify([
    location.start.line,
    location.start.column,
    location.end.line,
    location.end.column,
  ]);
}

function rangeAndSeverityKey(entry: SpectralPropertyLocationEntry): string {
  return JSON.stringify([rangeKey(entry.location), entry.severity]);
}

function compareEntries(
  left: SpectralPropertyLocationEntry,
  right: SpectralPropertyLocationEntry,
): number {
  return (
    left.location.start.line - right.location.start.line ||
    left.location.start.column - right.location.start.column ||
    left.location.end.line - right.location.end.line ||
    left.location.end.column - right.location.end.column ||
    left.severity - right.severity ||
    left.change.localeCompare(right.change)
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareFindings(
  left: SpectralPropertyLocationFinding,
  right: SpectralPropertyLocationFinding,
): number {
  const leftEntry = left.after ?? left.before!;
  const rightEntry = right.after ?? right.before!;
  return (
    compareText(left.document, right.document) ||
    compareText(left.rule, right.rule) ||
    compareText(typedPropertyKey(left.propertyPath), typedPropertyKey(right.propertyPath)) ||
    compareText(left.status, right.status) ||
    compareEntries(leftEntry, rightEntry)
  );
}

function validateSnapshot(snapshot: unknown): {
  readonly toolVersion: string;
  readonly rulesetRevision: string;
  readonly complete: boolean;
  readonly diagnostics: readonly ValidatedDiagnostic[];
} {
  if (
    !record(snapshot) ||
    !validVersion(snapshot.toolVersion) ||
    !validIdentifier(snapshot.rulesetRevision, MAX_VERSION_LENGTH) ||
    typeof snapshot.complete !== 'boolean' ||
    !record(snapshot.admission) ||
    snapshot.admission.validatorVersion !== SPECTRAL_JSON_ADMISSION_VERSION ||
    !denseArray(snapshot.admission.diagnostics, LIMIT)
  )
    invalid();

  const diagnostics: ValidatedDiagnostic[] = [];
  for (const raw of snapshot.admission.diagnostics) {
    if (
      !record(raw) ||
      !validIdentifier(raw.rule, MAX_RULE_LENGTH) ||
      !Number.isInteger(raw.severity) ||
      (raw.severity as number) < 0 ||
      (raw.severity as number) > 3 ||
      raw.toolVersion !== snapshot.toolVersion ||
      !validLocation(raw.location) ||
      !validPropertyPath(raw.propertyPath) ||
      typeof raw.change !== 'string' ||
      !CHANGE_MATCHES.has(raw.change as ChangeMatch) ||
      raw.evidenceLevel !== 'static_tool' ||
      !record(raw.evidence) ||
      raw.evidence.source !== 'static_tool' ||
      raw.evidence.tier !== 0
    )
      invalid();

    const propertyPath = [...raw.propertyPath];
    diagnostics.push({
      document: raw.location.path,
      rule: raw.rule,
      propertyPath,
      propertyKey: typedPropertyKey(propertyPath),
      entry: {
        severity: raw.severity as number,
        location: {
          path: raw.location.path,
          start: { line: raw.location.start.line, column: raw.location.start.column },
          end: { line: raw.location.end.line, column: raw.location.end.column },
        },
        change: raw.change as ChangeMatch,
      },
    });
  }

  return {
    toolVersion: snapshot.toolVersion,
    rulesetRevision: snapshot.rulesetRevision,
    complete: snapshot.complete,
    diagnostics,
  };
}

function makeFinding(
  group: DiagnosticGroup,
  status: SpectralPropertyDeltaStatus,
  before: SpectralPropertyLocationEntry | null,
  after: SpectralPropertyLocationEntry | null,
): SpectralPropertyLocationFinding {
  return {
    status,
    document: group.document,
    rule: group.rule,
    propertyPath: [...group.propertyPath],
    before,
    after,
    evidenceLevel: 'static_tool',
    evidence: { source: 'static_tool', tier: 0 },
  };
}

/**
 * Pairs entries sharing the same document, rule and typed property path by
 * matching multiplicities first: exact (range, severity), then exact range,
 * then exact severity, then remaining pairs, leaving excess entries as
 * added or removed.
 */
function reconcileGroup(group: DiagnosticGroup): SpectralPropertyLocationFinding[] {
  const findings: SpectralPropertyLocationFinding[] = [];
  const beforeEntries = [...group.before].sort(compareEntries);
  const afterEntries = [...group.after].sort(compareEntries);
  const beforeUsed = new Array<boolean>(beforeEntries.length).fill(false);
  const afterUsed = new Array<boolean>(afterEntries.length).fill(false);

  const pairBy = (
    keyFn: (entry: SpectralPropertyLocationEntry) => string,
    status: SpectralPropertyDeltaStatus,
  ): void => {
    const queues = new Map<string, number[]>();
    for (let i = 0; i < beforeEntries.length; i++) {
      if (beforeUsed[i]) continue;
      const key = keyFn(beforeEntries[i]!);
      const queue = queues.get(key) ?? [];
      queue.push(i);
      queues.set(key, queue);
    }
    for (let j = 0; j < afterEntries.length; j++) {
      if (afterUsed[j]) continue;
      const key = keyFn(afterEntries[j]!);
      const beforeIndex = queues.get(key)?.shift();
      if (beforeIndex === undefined) continue;
      beforeUsed[beforeIndex] = true;
      afterUsed[j] = true;
      findings.push(makeFinding(group, status, beforeEntries[beforeIndex]!, afterEntries[j]!));
    }
  };

  pairBy(rangeAndSeverityKey, 'unchanged');
  pairBy((entry) => rangeKey(entry.location), 'severity_changed');
  pairBy((entry) => String(entry.severity), 'moved');

  const remainingBefore = beforeEntries.filter((_, i) => !beforeUsed[i]);
  const remainingAfter = afterEntries.filter((_, j) => !afterUsed[j]);
  const pairedCount = Math.min(remainingBefore.length, remainingAfter.length);

  for (let i = 0; i < pairedCount; i++) {
    findings.push(
      makeFinding(group, 'moved_and_severity_changed', remainingBefore[i]!, remainingAfter[i]!),
    );
  }
  for (let i = pairedCount; i < remainingAfter.length; i++) {
    findings.push(makeFinding(group, 'added', null, remainingAfter[i]!));
  }
  for (let i = pairedCount; i < remainingBefore.length; i++) {
    findings.push(makeFinding(group, 'removed', remainingBefore[i]!, null));
  }

  return findings;
}

/**
 * Compares two `spectral-json-admission` snapshots for matching trusted tool
 * versions and ruleset revisions. Returns `status: 'incomplete'` with no
 * findings when either snapshot reports incomplete coverage, never inferring
 * a fix from missing coverage.
 */
export function compareSpectralPropertyLocations(
  input: SpectralPropertyLocationDeltaInput,
): SpectralPropertyLocationDeltaResult {
  if (!record(input)) invalid();
  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);

  if (before.toolVersion !== after.toolVersion || before.rulesetRevision !== after.rulesetRevision)
    invalid();

  const incompleteSides: ('before' | 'after')[] = [];
  if (!before.complete) incompleteSides.push('before');
  if (!after.complete) incompleteSides.push('after');
  if (incompleteSides.length > 0) {
    return {
      validatorVersion: SPECTRAL_PROPERTY_LOCATION_DELTA_VERSION,
      status: 'incomplete',
      toolVersion: after.toolVersion,
      rulesetRevision: after.rulesetRevision,
      incompleteSides,
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
      findings: [],
    };
  }

  const groups = new Map<string, DiagnosticGroup>();
  const ensureGroup = (diagnostic: ValidatedDiagnostic): DiagnosticGroup => {
    const key = groupKey(diagnostic.document, diagnostic.rule, diagnostic.propertyKey);
    const existing = groups.get(key);
    if (existing) return existing;
    const created: DiagnosticGroup = {
      document: diagnostic.document,
      rule: diagnostic.rule,
      propertyPath: diagnostic.propertyPath,
      propertyKey: diagnostic.propertyKey,
      before: [],
      after: [],
    };
    groups.set(key, created);
    return created;
  };

  for (const diagnostic of before.diagnostics) {
    ensureGroup(diagnostic).before.push(diagnostic.entry);
  }
  for (const diagnostic of after.diagnostics) {
    ensureGroup(diagnostic).after.push(diagnostic.entry);
  }

  const findings: SpectralPropertyLocationFinding[] = [];
  for (const group of groups.values()) {
    findings.push(...reconcileGroup(group));
  }
  findings.sort(compareFindings);

  return {
    validatorVersion: SPECTRAL_PROPERTY_LOCATION_DELTA_VERSION,
    status: 'complete',
    toolVersion: after.toolVersion,
    rulesetRevision: after.rulesetRevision,
    incompleteSides: [],
    evidenceLevel: 'static_tool',
    evidence: { source: 'static_tool', tier: 0 },
    findings,
  };
}
