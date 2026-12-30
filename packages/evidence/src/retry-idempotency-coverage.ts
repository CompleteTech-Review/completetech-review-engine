/** Offline comparison of caller-declared retry safety across repository revisions. */
export const RETRY_IDEMPOTENCY_COVERAGE_VERSION = '1.0.0';
const LIMIT = 1000;
const ID = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

export interface RetryIdempotencyOperation {
  readonly operationId: string;
  readonly source?: {
    readonly repository: string;
    readonly revision: string;
    readonly path: string;
    readonly line: number;
  };
  /** Caller declaration about whether repeating this operation is safe. */
  readonly idempotent?: boolean;
  /** Caller declaration that repeated requests are deduplicated. Omission means unknown. */
  readonly deduplicationGuarantee?: boolean;
  /** Includes the initial attempt; null means unbounded. */
  readonly totalAttempts?: number | null;
}

export interface RetryIdempotencySnapshot {
  readonly repository: string;
  readonly revision: string;
  readonly complete: boolean;
  readonly operations: readonly RetryIdempotencyOperation[];
}

export interface RetryIdempotencyCoverageInput {
  readonly before: RetryIdempotencySnapshot;
  readonly after: RetryIdempotencySnapshot;
  /** Operation IDs explicitly retained and matched across snapshots. */
  readonly retainedOperationIds: readonly string[];
}

export type RetryIdempotencyFindingCode =
  'deduplication-guarantee-lost' | 'retry-enabled-without-guarantee';

export interface RetryIdempotencyFinding {
  readonly operationId: string;
  readonly code: RetryIdempotencyFindingCode;
  readonly guaranteeStatus: 'missing' | 'disabled';
  readonly totalAttempts: number | null;
  readonly source?: RetryIdempotencyOperation['source'];
  readonly evidenceLevel: 'static_tool';
}

export interface RetryIdempotencyUnassessable {
  readonly operationId: string;
  readonly reason: 'incomplete-snapshot' | 'missing-operation' | 'missing-safety-declaration';
}

export interface RetryIdempotencyCoverageResult {
  readonly version: typeof RETRY_IDEMPOTENCY_COVERAGE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'static_tool';
  readonly findings: readonly RetryIdempotencyFinding[];
  readonly unassessable: readonly RetryIdempotencyUnassessable[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validSource(value: unknown, repository: string, revision: string): boolean {
  if (!object(value)) return false;
  return (
    value.repository === repository &&
    value.revision === revision &&
    typeof value.path === 'string' &&
    value.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(value.path) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0
  );
}

/** Compare declared safety and retry exposure without inferring runtime behavior. */
export function compareRetryIdempotencyCoverage(
  input: RetryIdempotencyCoverageInput,
): RetryIdempotencyCoverageResult {
  if (
    !object(input) ||
    !Array.isArray(input.retainedOperationIds) ||
    input.retainedOperationIds.length > LIMIT
  )
    return invalid();

  const normalize = (value: unknown): Map<string, RetryIdempotencyOperation> => {
    if (
      !object(value) ||
      typeof value.repository !== 'string' ||
      !ID.test(value.repository) ||
      typeof value.revision !== 'string' ||
      !ID.test(value.revision) ||
      typeof value.complete !== 'boolean' ||
      !Array.isArray(value.operations) ||
      value.operations.length > LIMIT
    )
      return invalid();
    const result = new Map<string, RetryIdempotencyOperation>();
    for (const operation of value.operations) {
      if (
        !object(operation) ||
        typeof operation.operationId !== 'string' ||
        !ID.test(operation.operationId) ||
        result.has(operation.operationId) ||
        (operation.idempotent !== undefined && typeof operation.idempotent !== 'boolean') ||
        (operation.totalAttempts !== undefined &&
          !(
            operation.totalAttempts === null ||
            (Number.isSafeInteger(operation.totalAttempts) &&
              (operation.totalAttempts as number) >= 1)
          )) ||
        (operation.deduplicationGuarantee !== undefined &&
          typeof operation.deduplicationGuarantee !== 'boolean') ||
        (operation.source !== undefined &&
          !validSource(operation.source, value.repository, value.revision))
      )
        return invalid();
      result.set(operation.operationId, operation as unknown as RetryIdempotencyOperation);
    }
    return result;
  };

  const before = normalize(input.before);
  const after = normalize(input.after);
  if (
    input.before.repository !== input.after.repository ||
    input.before.revision === input.after.revision
  )
    return invalid();
  const retained = new Set<string>();
  for (const id of input.retainedOperationIds) {
    if (typeof id !== 'string' || !ID.test(id) || retained.has(id)) return invalid();
    retained.add(id);
  }

  const findings: RetryIdempotencyFinding[] = [];
  const unassessable: RetryIdempotencyUnassessable[] = [];
  for (const operationId of [...retained].sort()) {
    const old = before.get(operationId);
    const current = after.get(operationId);
    if (!input.before.complete || !input.after.complete) {
      unassessable.push({ operationId, reason: 'incomplete-snapshot' });
      continue;
    }
    if (!old || !current) {
      unassessable.push({ operationId, reason: 'missing-operation' });
      continue;
    }
    if (old.idempotent === true || current.idempotent === true) continue;
    const canRetry = (attempts: number | null | undefined) =>
      attempts === null || (attempts !== undefined && attempts > 1);
    const missingSafety =
      old.idempotent === undefined ||
      current.idempotent === undefined ||
      old.totalAttempts === undefined ||
      current.totalAttempts === undefined;
    if (missingSafety) {
      unassessable.push({ operationId, reason: 'missing-safety-declaration' });
      continue;
    }
    const source = current.source ? { ...current.source } : undefined;
    const add = (code: RetryIdempotencyFindingCode, guaranteeStatus: 'missing' | 'disabled') =>
      findings.push({
        operationId,
        code,
        guaranteeStatus,
        totalAttempts: current.totalAttempts!,
        ...(source ? { source } : {}),
        evidenceLevel: 'static_tool',
      });
    const currentGuarantee = current.deduplicationGuarantee;
    if (
      old.deduplicationGuarantee === true &&
      currentGuarantee !== true &&
      canRetry(old.totalAttempts) &&
      canRetry(current.totalAttempts)
    ) {
      add('deduplication-guarantee-lost', currentGuarantee === false ? 'disabled' : 'missing');
    }
    if (
      !canRetry(old.totalAttempts) &&
      canRetry(current.totalAttempts) &&
      currentGuarantee !== true
    ) {
      add('retry-enabled-without-guarantee', currentGuarantee === false ? 'disabled' : 'missing');
    }
  }
  findings.sort(
    (a, b) => a.operationId.localeCompare(b.operationId) || a.code.localeCompare(b.code),
  );
  unassessable.sort((a, b) => a.operationId.localeCompare(b.operationId));
  return {
    version: RETRY_IDEMPOTENCY_COVERAGE_VERSION,
    status: input.before.complete && input.after.complete ? 'complete' : 'inconclusive',
    evidenceLevel: 'static_tool',
    findings,
    unassessable,
  };
}
