/** Offline comparison of caller-normalized retryOn error sets against a versioned taxonomy. */
export const RETRYABLE_ERROR_EXPANSION_VERSION = '1.0.0';

const INVENTORY_LIMIT = 1_000;
const IDENTIFIER = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const REPOSITORY = /^[A-Za-z0-9_.-]{1,128}(?:\/[A-Za-z0-9_.-]{1,128})?$/;
const SAFE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/;
const VALID_CLASSES = new Set<ErrorTaxonomyClass>(['permanent', 'transient', 'unclassified']);

export type ErrorTaxonomyClass = 'permanent' | 'transient' | 'unclassified';

export interface RetryableErrorSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface ErrorTaxonomyEntry {
  readonly code: string;
  readonly classification: ErrorTaxonomyClass;
}

export interface ErrorTaxonomySnapshot {
  readonly taxonomyId: string;
  readonly version: string;
  readonly complete: boolean;
  readonly entries: readonly ErrorTaxonomyEntry[];
}

export interface RetryableErrorPolicyRecord {
  readonly policyId: string;
  readonly repository: string;
  readonly source: RetryableErrorSource;
  /** Explicit list of retried error codes; undefined means incomplete or unavailable. */
  readonly retryOn?: readonly string[];
}

export interface RetryableErrorPolicySnapshot {
  readonly complete: boolean;
  readonly taxonomy: ErrorTaxonomySnapshot;
  readonly policies: readonly RetryableErrorPolicyRecord[];
}

export interface RetryableErrorExpansionInput {
  readonly before: RetryableErrorPolicySnapshot;
  readonly after: RetryableErrorPolicySnapshot;
}

export type RetryableErrorExpansionStatus =
  'regression' | 'preexisting-violation' | 'transient-addition' | 'unresolved' | 'inconclusive';

export type RetryableErrorExpansionReason =
  | 'taxonomy-mismatch'
  | 'incomplete-taxonomy'
  | 'incomplete-snapshot'
  | 'incomplete-policy-config'
  | 'unclassified-error';

export interface RetryableErrorExpansionDiagnostic {
  readonly status: RetryableErrorExpansionStatus;
  readonly policyId: string;
  readonly repository: string;
  readonly errorCode: string | null;
  readonly classification: ErrorTaxonomyClass;
  readonly taxonomyId: string;
  readonly taxonomyVersion: string;
  readonly beforeSource: RetryableErrorSource;
  readonly afterSource: RetryableErrorSource;
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRYABLE_ERROR_EXPANSION_VERSION;
  readonly reason?: RetryableErrorExpansionReason;
}

export interface RetryableErrorExpansionResult {
  readonly validatorVersion: typeof RETRYABLE_ERROR_EXPANSION_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly comparable: boolean;
  readonly diagnostics: readonly RetryableErrorExpansionDiagnostic[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function validRepository(value: unknown): value is string {
  return typeof value === 'string' && REPOSITORY.test(value);
}

function validSource(value: unknown): value is RetryableErrorSource {
  if (!isRecord(value)) return false;
  return (
    validRepository(value.repository) &&
    validId(value.revision) &&
    typeof value.path === 'string' &&
    value.path.length > 0 &&
    value.path.length <= 512 &&
    SAFE_PATH.test(value.path) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0
  );
}

function cloneSource(source: RetryableErrorSource): RetryableErrorSource {
  return {
    repository: source.repository,
    revision: source.revision,
    path: source.path,
    line: source.line,
  };
}

function policyKey(repository: string, policyId: string): string {
  return JSON.stringify([repository, policyId]);
}

function validateTaxonomy(value: unknown): Map<string, ErrorTaxonomyClass> {
  if (
    !isRecord(value) ||
    !validId(value.taxonomyId) ||
    !validId(value.version) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.entries) ||
    value.entries.length > INVENTORY_LIMIT
  )
    return invalid();
  const map = new Map<string, ErrorTaxonomyClass>();
  for (const entry of value.entries) {
    if (
      !isRecord(entry) ||
      !validId(entry.code) ||
      typeof entry.classification !== 'string' ||
      !VALID_CLASSES.has(entry.classification as ErrorTaxonomyClass)
    )
      return invalid();
    if (map.has(entry.code)) return invalid();
    map.set(entry.code, entry.classification as ErrorTaxonomyClass);
  }
  return map;
}

function validateSnapshot(value: unknown): {
  taxonomy: Map<string, ErrorTaxonomyClass>;
  policies: Map<string, RetryableErrorPolicyRecord>;
  snapshot: RetryableErrorPolicySnapshot;
} {
  if (
    !isRecord(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.policies) ||
    value.policies.length > INVENTORY_LIMIT
  )
    return invalid();
  const taxonomy = validateTaxonomy(value.taxonomy);
  const policies = new Map<string, RetryableErrorPolicyRecord>();
  let totalRetryOnEntries = 0;
  for (const candidate of value.policies) {
    if (
      !isRecord(candidate) ||
      !validId(candidate.policyId) ||
      !validRepository(candidate.repository) ||
      !validSource(candidate.source) ||
      candidate.source.repository !== candidate.repository
    )
      return invalid();
    if (candidate.retryOn !== undefined) {
      if (!Array.isArray(candidate.retryOn) || candidate.retryOn.length > INVENTORY_LIMIT)
        return invalid();
      for (const code of candidate.retryOn) {
        if (!validId(code)) return invalid();
      }
      totalRetryOnEntries += candidate.retryOn.length;
      if (totalRetryOnEntries > INVENTORY_LIMIT) return invalid();
    }
    const key = policyKey(candidate.repository, candidate.policyId);
    if (policies.has(key)) return invalid();
    policies.set(key, candidate as unknown as RetryableErrorPolicyRecord);
  }
  return {
    taxonomy,
    policies,
    snapshot: value as unknown as RetryableErrorPolicySnapshot,
  };
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Compares existing retry policies across two caller-normalized snapshots against an
 * explicit versioned error taxonomy. Does not infer classifications, inspect source
 * files, alter worker retry behavior, or invoke providers.
 */
export function compareRetryableErrorExpansion(
  input: RetryableErrorExpansionInput,
): RetryableErrorExpansionResult {
  if (!isRecord(input)) return invalid();
  const before = validateSnapshot(input.before);
  const after = validateSnapshot(input.after);

  const sameTaxonomyRevision =
    before.snapshot.taxonomy.taxonomyId === after.snapshot.taxonomy.taxonomyId &&
    before.snapshot.taxonomy.version === after.snapshot.taxonomy.version;

  if (sameTaxonomyRevision) {
    for (const [code, beforeClass] of before.taxonomy) {
      const afterClass = after.taxonomy.get(code);
      if (afterClass !== undefined && afterClass !== beforeClass) return invalid();
    }
  }

  const snapshotIncomplete = !before.snapshot.complete || !after.snapshot.complete;
  const taxonomyIncomplete =
    !before.snapshot.taxonomy.complete || !after.snapshot.taxonomy.complete;
  const comparable = sameTaxonomyRevision && !snapshotIncomplete && !taxonomyIncomplete;

  const taxonomyId = after.snapshot.taxonomy.taxonomyId;
  const taxonomyVersion = after.snapshot.taxonomy.version;
  const diagnostics: RetryableErrorExpansionDiagnostic[] = [];

  const push = (
    policy: RetryableErrorPolicyRecord,
    previous: RetryableErrorPolicyRecord,
    status: RetryableErrorExpansionStatus,
    errorCode: string | null,
    classification: ErrorTaxonomyClass,
    reason?: RetryableErrorExpansionReason,
  ) => {
    diagnostics.push({
      status,
      policyId: policy.policyId,
      repository: policy.repository,
      errorCode,
      classification,
      taxonomyId,
      taxonomyVersion,
      beforeSource: cloneSource(previous.source),
      afterSource: cloneSource(policy.source),
      evidenceLevel: 'static_tool',
      validatorVersion: RETRYABLE_ERROR_EXPANSION_VERSION,
      ...(reason ? { reason } : {}),
    });
  };

  for (const [key, current] of after.policies) {
    const previous = before.policies.get(key);
    if (!previous) continue;

    if (previous.retryOn === undefined || current.retryOn === undefined) {
      if (current.retryOn === undefined || current.retryOn.length === 0) {
        push(current, previous, 'inconclusive', null, 'unclassified', 'incomplete-policy-config');
      } else {
        for (const code of new Set(current.retryOn)) {
          const classification = after.taxonomy.get(code) ?? 'unclassified';
          push(current, previous, 'inconclusive', code, classification, 'incomplete-policy-config');
        }
      }
      continue;
    }

    const beforeCodes = new Set(previous.retryOn);
    const afterCodes = new Set(current.retryOn);

    for (const code of afterCodes) {
      const inBefore = beforeCodes.has(code);
      const afterClass = after.taxonomy.get(code) ?? 'unclassified';
      const beforeClass = before.taxonomy.get(code) ?? 'unclassified';

      if (!sameTaxonomyRevision) {
        if (!inBefore || beforeClass !== afterClass) {
          push(current, previous, 'inconclusive', code, afterClass, 'taxonomy-mismatch');
        }
        continue;
      }

      if (snapshotIncomplete) {
        push(current, previous, 'inconclusive', code, afterClass, 'incomplete-snapshot');
        continue;
      }

      if (taxonomyIncomplete) {
        push(current, previous, 'inconclusive', code, afterClass, 'incomplete-taxonomy');
        continue;
      }

      if (afterClass === 'unclassified') {
        push(current, previous, 'unresolved', code, 'unclassified', 'unclassified-error');
      } else if (afterClass === 'permanent') {
        push(
          current,
          previous,
          inBefore ? 'preexisting-violation' : 'regression',
          code,
          'permanent',
        );
      } else if (!inBefore) {
        push(current, previous, 'transient-addition', code, 'transient');
      }
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareText(a.repository, b.repository) ||
      compareText(a.policyId, b.policyId) ||
      compareText(a.errorCode ?? '', b.errorCode ?? '') ||
      compareText(a.status, b.status),
  );

  return {
    validatorVersion: RETRYABLE_ERROR_EXPANSION_VERSION,
    evidenceLevel: 'static_tool',
    comparable,
    diagnostics,
  };
}
