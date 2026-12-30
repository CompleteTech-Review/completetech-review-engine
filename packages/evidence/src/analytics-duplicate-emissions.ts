/** Offline comparison of normalized analytics emission occurrences across revisions. */
export const ANALYTICS_DUPLICATE_EMISSIONS_VERSION = '1.0.0';

export interface AnalyticsEmissionSource {
  readonly path: string;
  readonly line: number;
}

/** One resolved emission site for a logical action and event on an execution path. */
export interface AnalyticsEmissionOccurrence {
  readonly action: string;
  readonly event: string;
  /** Null means extraction could not resolve the mutually exclusive execution path. */
  readonly executionPath: string | null;
  readonly source: AnalyticsEmissionSource;
  /** Caller supplied tracking-policy expectation; no policy is inferred here. */
  readonly expectsSingleEmission: boolean;
}

export interface AnalyticsDuplicateEmissionsInput {
  readonly before: readonly AnalyticsEmissionOccurrence[];
  readonly after: readonly AnalyticsEmissionOccurrence[];
}

export type AnalyticsDuplicateEmissionDiagnostic =
  | {
      readonly code: 'duplicate-emission';
      readonly action: string;
      readonly event: string;
      readonly executionPath: string;
      readonly beforeCount: number;
      readonly afterCount: number;
      readonly addedOccurrences: readonly AnalyticsEmissionSource[];
      readonly evidenceLevel: 'model_inferred';
    }
  | {
      readonly code: 'unresolved-execution-path';
      readonly action: string;
      readonly event: string;
      readonly evidenceLevel: 'model_inferred';
    };

export interface AnalyticsDuplicateEmissionsResult {
  readonly validatorVersion: typeof ANALYTICS_DUPLICATE_EMISSIONS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly AnalyticsDuplicateEmissionDiagnostic[];
}

const LIMIT_OCCURRENCES = 1_000;
const LIMIT_PATH_LENGTH = 512;
const LIMIT_LINE = 1_000_000;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const DRIVE_PREFIX = /^[A-Za-z]:/;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validRelativePath(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > LIMIT_PATH_LENGTH ||
    value.trim().length === 0 ||
    value.startsWith('/') ||
    value.includes('\\') ||
    DRIVE_PREFIX.test(value)
  )
    return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return value
    .split('/')
    .every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

interface Group {
  readonly action: string;
  readonly event: string;
  readonly executionPath: string;
  expectsSingleEmission: boolean;
  readonly occurrences: Map<string, AnalyticsEmissionSource>;
}

function groupingKey(action: string, event: string, executionPath: string): string {
  return JSON.stringify([action, event, executionPath]);
}

function occurrenceKey(source: AnalyticsEmissionSource): string {
  return JSON.stringify([source.path, source.line]);
}

function inventory(value: readonly AnalyticsEmissionOccurrence[]): {
  groups: Map<string, Group>;
  unresolved: Set<string>;
} {
  if (!Array.isArray(value)) throw new Error('invalid occurrences');
  if (value.length > LIMIT_OCCURRENCES) throw new Error('invalid or oversized input');
  const groups = new Map<string, Group>();
  const unresolved = new Set<string>();
  for (const item of value) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.action !== 'string' ||
      !IDENTIFIER.test(item.action) ||
      typeof item.event !== 'string' ||
      !IDENTIFIER.test(item.event) ||
      typeof item.expectsSingleEmission !== 'boolean' ||
      !item.source ||
      typeof item.source !== 'object' ||
      !validRelativePath(item.source.path) ||
      !Number.isInteger(item.source.line) ||
      item.source.line < 1 ||
      item.source.line > LIMIT_LINE ||
      (item.executionPath !== null &&
        (typeof item.executionPath !== 'string' || !IDENTIFIER.test(item.executionPath)))
    )
      throw new Error('invalid emission occurrence');

    if (item.executionPath === null) {
      if (item.expectsSingleEmission) unresolved.add(JSON.stringify([item.action, item.event]));
      continue;
    }
    const key = groupingKey(item.action, item.event, item.executionPath);
    let group = groups.get(key);
    if (!group) {
      group = {
        action: item.action,
        event: item.event,
        executionPath: item.executionPath,
        expectsSingleEmission: item.expectsSingleEmission,
        occurrences: new Map(),
      };
      groups.set(key, group);
    } else if (item.expectsSingleEmission && !group.expectsSingleEmission) {
      // A repeated extraction may add caller evidence, but never a second occurrence.
      group.expectsSingleEmission = true;
    }
    group.occurrences.set(occurrenceKey(item.source), {
      path: item.source.path,
      line: item.source.line,
    });
  }
  return { groups, unresolved };
}

function compareSource(a: AnalyticsEmissionSource, b: AnalyticsEmissionSource): number {
  return compareStrings(a.path, b.path) || a.line - b.line;
}

/** Reports only increased distinct source multiplicity where caller evidence supports it. */
export function findAnalyticsDuplicateEmissions(
  input: AnalyticsDuplicateEmissionsInput,
): AnalyticsDuplicateEmissionsResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const before = inventory(input.before);
  const after = inventory(input.after);
  const diagnostics: AnalyticsDuplicateEmissionDiagnostic[] = [];

  for (const unresolvedKey of after.unresolved) {
    const [action, event] = JSON.parse(unresolvedKey) as [string, string];
    diagnostics.push({
      code: 'unresolved-execution-path',
      action,
      event,
      evidenceLevel: 'model_inferred',
    });
  }

  for (const [key, current] of after.groups) {
    if (!current.expectsSingleEmission || current.occurrences.size <= 1) continue;
    const previous = before.groups.get(key);
    const beforeCount = previous?.occurrences.size ?? 0;
    if (current.occurrences.size <= Math.max(beforeCount, 1)) continue;
    const addedOccurrences = [...current.occurrences]
      .filter(([sourceKey]) => !previous?.occurrences.has(sourceKey))
      .map(([, source]) => source)
      .sort(compareSource);
    if (addedOccurrences.length === 0) continue;
    diagnostics.push({
      code: 'duplicate-emission',
      action: current.action,
      event: current.event,
      executionPath: current.executionPath,
      beforeCount,
      afterCount: current.occurrences.size,
      addedOccurrences,
      evidenceLevel: 'model_inferred',
    });
  }

  diagnostics.sort(
    (a, b) =>
      compareStrings(a.code, b.code) ||
      compareStrings(a.action, b.action) ||
      compareStrings(a.event, b.event) ||
      compareStrings(
        a.code === 'duplicate-emission' ? a.executionPath : '',
        b.code === 'duplicate-emission' ? b.executionPath : '',
      ),
  );
  return {
    validatorVersion: ANALYTICS_DUPLICATE_EMISSIONS_VERSION,
    status: diagnostics.some((item) => item.code === 'unresolved-execution-path')
      ? 'inconclusive'
      : 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
