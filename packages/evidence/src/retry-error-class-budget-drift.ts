/** Offline comparison of remaining per-error-class retry budgets after partial consumption. */
export const RETRY_ERROR_CLASS_BUDGET_DRIFT_VERSION = '1.0.0';
const LIMIT = 1000;
const IDENTIFIER = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const REPOSITORY = /^[A-Za-z0-9_.-]{1,128}(?:\/[A-Za-z0-9_.-]{1,128})?$/;
const SOURCE_PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/;

export type RetryBudgetConvention = 'total-attempts' | 'retry-count';
export type RetryErrorClassification = 'retryable' | 'terminal' | 'unknown';

export interface RetryBudgetSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryBudgetAllowance {
  readonly convention: RetryBudgetConvention;
  readonly value: number;
}

export interface RetryErrorClassBudget {
  readonly errorClass: string;
  readonly classification?: RetryErrorClassification;
  readonly allowance?: RetryBudgetAllowance;
  readonly source: RetryBudgetSource;
}

export interface RetryErrorClassBudgetPolicy {
  readonly policyId: string;
  readonly repository: string;
  readonly errorClasses: readonly RetryErrorClassBudget[];
}

export interface RetryErrorClassBudgetPair {
  readonly policyId: string;
  readonly repository: string;
  readonly completedAttempts: number;
  readonly before: RetryErrorClassBudgetPolicy;
  readonly after: RetryErrorClassBudgetPolicy;
}

export interface RetryErrorClassBudgetDriftInput {
  readonly pairs: readonly RetryErrorClassBudgetPair[];
}

export type RetryErrorClassBudgetDriftStatus =
  'exhausted' | 'reduced' | 'already-exhausted' | 'unchanged' | 'increased' | 'inconclusive';

export type RetryErrorClassBudgetDriftReason =
  | 'exhausted-after-consumption'
  | 'reduced-with-room'
  | 'already-exhausted'
  | 'equivalent-allowance'
  | 'increased-allowance'
  | 'missing-classification'
  | 'terminal-classification'
  | 'classification-changed'
  | 'missing-allowance'
  | 'unmatched-error-class';

export interface NormalizedRetryBudgetAllowance {
  readonly declaredConvention: RetryBudgetConvention;
  readonly declaredValue: number;
  readonly maxRetries: number;
  readonly maxTotalAttempts: number;
  readonly remainingRetries: number;
}

export interface RetryErrorClassBudgetDriftDiagnostic {
  readonly policyId: string;
  readonly repository: string;
  readonly errorClass: string;
  readonly completedAttempts: number;
  readonly status: RetryErrorClassBudgetDriftStatus;
  readonly reason: RetryErrorClassBudgetDriftReason;
  readonly before: NormalizedRetryBudgetAllowance | null;
  readonly after: NormalizedRetryBudgetAllowance | null;
  readonly sources: {
    readonly before: RetryBudgetSource | null;
    readonly after: RetryBudgetSource | null;
  };
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_ERROR_CLASS_BUDGET_DRIFT_VERSION;
}

export interface RetryErrorClassBudgetDriftResult {
  readonly validatorVersion: typeof RETRY_ERROR_CLASS_BUDGET_DRIFT_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly RetryErrorClassBudgetDriftDiagnostic[];
  readonly exhausted: readonly RetryErrorClassBudgetDriftDiagnostic[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

function validId(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function validRepository(value: unknown): value is string {
  return typeof value === 'string' && REPOSITORY.test(value);
}

function validSource(value: unknown): value is RetryBudgetSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryBudgetSource;
  return (
    validRepository(source.repository) &&
    validId(source.revision) &&
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    SOURCE_PATH.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function copySource(source: RetryBudgetSource): RetryBudgetSource {
  return {
    repository: source.repository,
    revision: source.revision,
    path: source.path,
    line: source.line,
  };
}

function validClassification(value: unknown): value is RetryErrorClassification {
  return value === 'retryable' || value === 'terminal' || value === 'unknown';
}

function normalizeAllowance(
  allowance: unknown,
  completedAttempts: number,
): NormalizedRetryBudgetAllowance {
  if (!allowance || typeof allowance !== 'object' || Array.isArray(allowance)) return invalid();
  const { convention, value } = allowance as RetryBudgetAllowance;
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return invalid();

  let maxRetries: number;
  let maxTotalAttempts: number;
  if (convention === 'total-attempts') {
    if (value < 1) return invalid();
    maxTotalAttempts = value;
    maxRetries = value - 1;
  } else if (convention === 'retry-count') {
    if (value < 0 || value >= Number.MAX_SAFE_INTEGER) return invalid();
    maxRetries = value;
    maxTotalAttempts = value + 1;
  } else {
    return invalid();
  }

  const retriesConsumed = completedAttempts > 0 ? completedAttempts - 1 : 0;
  const remainingRetries = Math.max(0, maxRetries - retriesConsumed);

  return {
    declaredConvention: convention,
    declaredValue: value,
    maxRetries,
    maxTotalAttempts,
    remainingRetries,
  };
}

function validatePolicy(
  policy: unknown,
  expectedRepository: string,
  expectedPolicyId: string,
  completedAttempts: number,
): Map<
  string,
  { entry: RetryErrorClassBudget; normalized: NormalizedRetryBudgetAllowance | null }
> {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) return invalid();
  const candidate = policy as RetryErrorClassBudgetPolicy;
  if (
    candidate.repository !== expectedRepository ||
    candidate.policyId !== expectedPolicyId ||
    !Array.isArray(candidate.errorClasses) ||
    candidate.errorClasses.length > LIMIT
  ) {
    return invalid();
  }

  const map = new Map<
    string,
    { entry: RetryErrorClassBudget; normalized: NormalizedRetryBudgetAllowance | null }
  >();
  for (let i = 0; i < candidate.errorClasses.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(candidate.errorClasses, i)) return invalid();
    const entry = candidate.errorClasses[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return invalid();
    if (!validId(entry.errorClass)) return invalid();
    if (entry.classification !== undefined && !validClassification(entry.classification)) {
      return invalid();
    }
    if (!validSource(entry.source) || entry.source.repository !== expectedRepository) {
      return invalid();
    }
    if (map.has(entry.errorClass)) return invalid();

    const normalized =
      entry.allowance !== undefined ? normalizeAllowance(entry.allowance, completedAttempts) : null;
    map.set(entry.errorClass, { entry, normalized });
  }
  return map;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function classifyPair(
  beforeEntry: RetryErrorClassBudget | undefined,
  beforeNorm: NormalizedRetryBudgetAllowance | null,
  afterEntry: RetryErrorClassBudget | undefined,
  afterNorm: NormalizedRetryBudgetAllowance | null,
): { status: RetryErrorClassBudgetDriftStatus; reason: RetryErrorClassBudgetDriftReason } {
  if (!beforeEntry || !afterEntry) {
    return { status: 'inconclusive', reason: 'unmatched-error-class' };
  }
  if (
    beforeEntry.classification === undefined ||
    beforeEntry.classification === 'unknown' ||
    afterEntry.classification === undefined ||
    afterEntry.classification === 'unknown'
  ) {
    return { status: 'inconclusive', reason: 'missing-classification' };
  }
  if (beforeEntry.classification !== afterEntry.classification) {
    return { status: 'inconclusive', reason: 'classification-changed' };
  }
  if (beforeEntry.classification === 'terminal') {
    return { status: 'inconclusive', reason: 'terminal-classification' };
  }
  if (!beforeNorm || !afterNorm) {
    return { status: 'inconclusive', reason: 'missing-allowance' };
  }
  if (beforeNorm.remainingRetries > 0 && afterNorm.remainingRetries === 0) {
    return { status: 'exhausted', reason: 'exhausted-after-consumption' };
  }
  if (beforeNorm.remainingRetries === 0 && afterNorm.remainingRetries === 0) {
    return { status: 'already-exhausted', reason: 'already-exhausted' };
  }
  if (afterNorm.remainingRetries < beforeNorm.remainingRetries) {
    return { status: 'reduced', reason: 'reduced-with-room' };
  }
  if (afterNorm.remainingRetries > beforeNorm.remainingRetries) {
    return { status: 'increased', reason: 'increased-allowance' };
  }
  return { status: 'unchanged', reason: 'equivalent-allowance' };
}

/**
 * Compare remaining retry counts for matched error classes across paired caller-normalized
 * policies under the same completed-attempt count. Does not schedule work or reinterpret
 * retryability.
 */
export function compareRetryErrorClassBudgetDrift(
  input: RetryErrorClassBudgetDriftInput,
): RetryErrorClassBudgetDriftResult {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.pairs) ||
    input.pairs.length > LIMIT
  ) {
    return invalid();
  }

  const seenPairs = new Set<string>();
  const diagnostics: RetryErrorClassBudgetDriftDiagnostic[] = [];

  for (let i = 0; i < input.pairs.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(input.pairs, i)) return invalid();
    const pair = input.pairs[i];
    if (!pair || typeof pair !== 'object' || Array.isArray(pair)) return invalid();
    if (
      !validRepository(pair.repository) ||
      !validId(pair.policyId) ||
      typeof pair.completedAttempts !== 'number' ||
      !Number.isSafeInteger(pair.completedAttempts) ||
      pair.completedAttempts < 0
    ) {
      return invalid();
    }

    const pairKey = JSON.stringify([pair.repository, pair.policyId]);
    if (seenPairs.has(pairKey)) return invalid();
    seenPairs.add(pairKey);

    const beforeMap = validatePolicy(
      pair.before,
      pair.repository,
      pair.policyId,
      pair.completedAttempts,
    );
    const afterMap = validatePolicy(
      pair.after,
      pair.repository,
      pair.policyId,
      pair.completedAttempts,
    );

    const errorClasses = new Set<string>([...beforeMap.keys(), ...afterMap.keys()]);
    for (const errorClass of errorClasses) {
      const beforeItem = beforeMap.get(errorClass);
      const afterItem = afterMap.get(errorClass);
      const { status, reason } = classifyPair(
        beforeItem?.entry,
        beforeItem?.normalized ?? null,
        afterItem?.entry,
        afterItem?.normalized ?? null,
      );

      diagnostics.push({
        policyId: pair.policyId,
        repository: pair.repository,
        errorClass,
        completedAttempts: pair.completedAttempts,
        status,
        reason,
        before: beforeItem?.normalized ?? null,
        after: afterItem?.normalized ?? null,
        sources: {
          before: beforeItem ? copySource(beforeItem.entry.source) : null,
          after: afterItem ? copySource(afterItem.entry.source) : null,
        },
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_ERROR_CLASS_BUDGET_DRIFT_VERSION,
      });
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareStrings(a.repository, b.repository) ||
      compareStrings(a.policyId, b.policyId) ||
      compareStrings(a.errorClass, b.errorClass),
  );

  const exhausted = diagnostics.filter((diagnostic) => diagnostic.status === 'exhausted');

  return {
    validatorVersion: RETRY_ERROR_CLASS_BUDGET_DRIFT_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
    exhausted,
  };
}
