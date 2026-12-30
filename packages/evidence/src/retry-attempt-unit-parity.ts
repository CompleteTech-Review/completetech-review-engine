/** Offline consistency check between total attempts and retries after the initial call. */
export const RETRY_ATTEMPT_UNIT_PARITY_VERSION = '1.0.0' as const;
const LIMIT = 1000;
const IDENTIFIER = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/;
const VALID_UNITS = new Set<RetryAttemptCountUnit>([
  'total_attempts',
  'retries_after_initial',
  'unknown',
]);

export interface RetryAttemptUnitSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export type RetryAttemptCountUnit = 'total_attempts' | 'retries_after_initial' | 'unknown';

export interface RetryAttemptUnitObservation {
  readonly policyId: string;
  readonly operationId: string;
  readonly policyRevision: string;
  readonly source: RetryAttemptUnitSource;
  readonly unit: RetryAttemptCountUnit;
  /** Caller-supplied non-negative safe integer; omitted means missing count. */
  readonly count?: number;
}

export type RetryAttemptUnitParityReason =
  | 'attempt-retry-mismatch'
  | 'aligned'
  | 'missing-count'
  | 'ambiguous-unit'
  | 'unsafe-arithmetic'
  | 'conflicting-same-unit';

export interface RetryAttemptUnitParityFinding {
  readonly status: 'contradiction' | 'consistent' | 'inconclusive';
  readonly reason: RetryAttemptUnitParityReason;
  readonly policyId: string;
  readonly operationId: string;
  readonly policyRevision: string;
  readonly source: RetryAttemptUnitSource;
  readonly totalAttempts?: number;
  readonly retriesAfterInitial?: number;
  readonly expectedTotalAttempts?: number;
  readonly locations: readonly RetryAttemptUnitSource[];
  readonly evidenceLevel: 'static_tool';
  readonly advisory: true;
  readonly validatorVersion: typeof RETRY_ATTEMPT_UNIT_PARITY_VERSION;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function isValidSource(value: unknown): value is RetryAttemptUnitSource {
  if (!isObject(value)) return false;
  return (
    isIdentifier(value.repository) &&
    isIdentifier(value.revision) &&
    typeof value.path === 'string' &&
    value.path.length > 0 &&
    value.path.length <= 512 &&
    PATH.test(value.path) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0
  );
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareSources(a: RetryAttemptUnitSource, b: RetryAttemptUnitSource): number {
  return (
    compareStrings(a.repository, b.repository) ||
    compareStrings(a.revision, b.revision) ||
    compareStrings(a.path, b.path) ||
    a.line - b.line
  );
}

function sortAndDedupeLocations(
  sources: readonly RetryAttemptUnitSource[],
): RetryAttemptUnitSource[] {
  const seen = new Set<string>();
  const unique: RetryAttemptUnitSource[] = [];
  for (const source of sources) {
    const key = JSON.stringify([source.repository, source.revision, source.path, source.line]);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({
      repository: source.repository,
      revision: source.revision,
      path: source.path,
      line: source.line,
    });
  }
  unique.sort(compareSources);
  return unique;
}

function cloneObservation(value: unknown): RetryAttemptUnitObservation {
  if (
    !isObject(value) ||
    !isIdentifier(value.policyId) ||
    !isIdentifier(value.operationId) ||
    !isIdentifier(value.policyRevision) ||
    !isValidSource(value.source) ||
    typeof value.unit !== 'string' ||
    !VALID_UNITS.has(value.unit as RetryAttemptCountUnit) ||
    (value.count !== undefined && !isNonNegativeSafeInt(value.count))
  ) {
    return invalid();
  }
  return {
    policyId: value.policyId,
    operationId: value.operationId,
    policyRevision: value.policyRevision,
    source: {
      repository: value.source.repository,
      revision: value.source.revision,
      path: value.source.path,
      line: value.source.line,
    },
    unit: value.unit as RetryAttemptCountUnit,
    ...(value.count !== undefined ? { count: value.count } : {}),
  };
}

/**
 * Check parity between caller-normalized total-attempt counts and retry counts
 * within the same (repository, revision, path, policyId, operationId, policyRevision) scope.
 * Never mutates inputs, performs external reads, auto-corrects counts, or assumes defaults.
 */
export function checkRetryAttemptUnitParity(observations: readonly RetryAttemptUnitObservation[]): {
  readonly validatorVersion: typeof RETRY_ATTEMPT_UNIT_PARITY_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly findings: readonly RetryAttemptUnitParityFinding[];
} {
  if (!Array.isArray(observations) || observations.length > LIMIT) return invalid();

  const groups = new Map<string, RetryAttemptUnitObservation[]>();
  for (const raw of observations) {
    const entry = cloneObservation(raw);
    const key = JSON.stringify([
      entry.source.repository,
      entry.source.revision,
      entry.source.path,
      entry.policyId,
      entry.operationId,
      entry.policyRevision,
    ]);
    const list = groups.get(key);
    if (list) list.push(entry);
    else groups.set(key, [entry]);
  }

  const findings: RetryAttemptUnitParityFinding[] = [];
  for (const group of groups.values()) {
    const locations = sortAndDedupeLocations(group.map((entry) => entry.source));
    const representative = group[0]!;
    const primarySource = locations[0]!;

    const hasUnknownUnit = group.some((entry) => entry.unit === 'unknown');
    const hasMissingCount = group.some((entry) => entry.count === undefined);

    const totalValues = new Set<number>();
    const retryValues = new Set<number>();
    for (const entry of group) {
      if (entry.count === undefined) continue;
      if (entry.unit === 'total_attempts') totalValues.add(entry.count);
      else if (entry.unit === 'retries_after_initial') retryValues.add(entry.count);
    }

    const base = {
      policyId: representative.policyId,
      operationId: representative.operationId,
      policyRevision: representative.policyRevision,
      source: primarySource,
      locations,
      evidenceLevel: 'static_tool' as const,
      advisory: true as const,
      validatorVersion: RETRY_ATTEMPT_UNIT_PARITY_VERSION,
    };

    if (hasUnknownUnit) {
      findings.push({ ...base, status: 'inconclusive', reason: 'ambiguous-unit' });
      continue;
    }

    if (hasMissingCount) {
      findings.push({ ...base, status: 'inconclusive', reason: 'missing-count' });
      continue;
    }

    if (totalValues.size > 1 || retryValues.size > 1) {
      findings.push({ ...base, status: 'inconclusive', reason: 'conflicting-same-unit' });
      continue;
    }

    // Only emit parity checks when both semantics are explicitly supplied in this scope.
    if (totalValues.size === 0 || retryValues.size === 0) continue;

    const totalAttempts = totalValues.values().next().value!;
    const retriesAfterInitial = retryValues.values().next().value!;
    const expectedTotalAttempts = retriesAfterInitial + 1;

    if (!Number.isSafeInteger(expectedTotalAttempts)) {
      findings.push({
        ...base,
        status: 'inconclusive',
        reason: 'unsafe-arithmetic',
        totalAttempts,
        retriesAfterInitial,
      });
      continue;
    }

    if (totalAttempts !== expectedTotalAttempts) {
      findings.push({
        ...base,
        status: 'contradiction',
        reason: 'attempt-retry-mismatch',
        totalAttempts,
        retriesAfterInitial,
        expectedTotalAttempts,
      });
      continue;
    }

    findings.push({
      ...base,
      status: 'consistent',
      reason: 'aligned',
      totalAttempts,
      retriesAfterInitial,
      expectedTotalAttempts,
    });
  }

  findings.sort(
    (a, b) =>
      compareSources(a.source, b.source) ||
      compareStrings(a.policyId, b.policyId) ||
      compareStrings(a.operationId, b.operationId) ||
      compareStrings(a.policyRevision, b.policyRevision) ||
      compareStrings(a.status, b.status) ||
      compareStrings(a.reason, b.reason),
  );

  return {
    validatorVersion: RETRY_ATTEMPT_UNIT_PARITY_VERSION,
    evidenceLevel: 'static_tool',
    findings,
  };
}
