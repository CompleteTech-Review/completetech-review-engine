/** Offline comparison of caller-normalized retry policies across revisions. */
export const RETRY_ATTEMPT_REGRESSIONS_VERSION = '1.0.0';
const INVENTORY_LIMIT = 1000;
const IDENTIFIER = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

export interface RetryAttemptPolicy {
  readonly policyId: string;
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
  /** Total executions, including the initial execution; null means unbounded. */
  readonly maxAttempts?: number | null;
}

export interface RetryAttemptInventory {
  readonly complete: boolean;
  readonly policies: readonly RetryAttemptPolicy[];
}

export interface RetryAttemptRegression {
  readonly status: 'unbounded' | 'increased' | 'new-policy' | 'recovered' | 'inconclusive';
  readonly policyId: string;
  readonly repository: string;
  readonly source: { readonly revision: string; readonly path: string; readonly line: number };
  readonly baseMaxAttempts?: number | null;
  readonly headMaxAttempts?: number | null;
  readonly attemptLimit: number;
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}
function validRepository(value: unknown): value is string {
  return (
    typeof value === 'string' && /^[A-Za-z0-9_.-]{1,128}(?:\/[A-Za-z0-9_.-]{1,128})?$/.test(value)
  );
}

function validPolicy(value: unknown): value is RetryAttemptPolicy {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const policy = value as RetryAttemptPolicy;
  return (
    validId(policy.policyId) &&
    validRepository(policy.repository) &&
    validId(policy.revision) &&
    typeof policy.path === 'string' &&
    policy.path.length > 0 &&
    policy.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(policy.path) &&
    Number.isSafeInteger(policy.line) &&
    policy.line > 0 &&
    (policy.maxAttempts === undefined ||
      policy.maxAttempts === null ||
      (Number.isSafeInteger(policy.maxAttempts) && policy.maxAttempts >= 1))
  );
}

function validateInventory(value: unknown): asserts value is RetryAttemptInventory {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof (value as RetryAttemptInventory).complete !== 'boolean' ||
    !Array.isArray((value as RetryAttemptInventory).policies) ||
    (value as RetryAttemptInventory).policies.length > INVENTORY_LIMIT
  )
    throw new Error('invalid normalized input');
  const seen = new Set<string>();
  for (const policy of (value as RetryAttemptInventory).policies) {
    if (!validPolicy(policy)) throw new Error('invalid normalized input');
    const key = JSON.stringify([policy.repository, policy.policyId]);
    if (seen.has(key)) throw new Error('invalid normalized input');
    seen.add(key);
  }
}

/** Compare complete, caller-normalized inventories without consulting framework defaults. */
export function compareRetryAttemptRegressions(input: {
  readonly base: RetryAttemptInventory;
  readonly head: RetryAttemptInventory;
  readonly attemptLimit: number;
}): {
  readonly validatorVersion: typeof RETRY_ATTEMPT_REGRESSIONS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly RetryAttemptRegression[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Number.isSafeInteger(input.attemptLimit) ||
    input.attemptLimit < 1
  )
    throw new Error('invalid normalized input');
  validateInventory(input.base);
  validateInventory(input.head);
  const base = new Map(
    input.base.policies.map((policy) => [
      JSON.stringify([policy.repository, policy.policyId]),
      policy,
    ]),
  );
  const head = new Map(
    input.head.policies.map((policy) => [
      JSON.stringify([policy.repository, policy.policyId]),
      policy,
    ]),
  );
  const diagnostics: RetryAttemptRegression[] = [];
  const source = (policy: RetryAttemptPolicy) => ({
    revision: policy.revision,
    path: policy.path,
    line: policy.line,
  });
  for (const [key, current] of head) {
    const previous = base.get(key);
    if (
      !input.base.complete ||
      !input.head.complete ||
      current.maxAttempts === undefined ||
      (previous !== undefined && previous.maxAttempts === undefined)
    ) {
      diagnostics.push({
        status: 'inconclusive',
        policyId: current.policyId,
        repository: current.repository,
        source: source(current),
        ...(previous ? { baseMaxAttempts: previous.maxAttempts } : {}),
        ...(current.maxAttempts !== undefined ? { headMaxAttempts: current.maxAttempts } : {}),
        attemptLimit: input.attemptLimit,
      });
      continue;
    }
    const currentExceeds = current.maxAttempts === null || current.maxAttempts > input.attemptLimit;
    const previousKnown = previous?.maxAttempts !== undefined;
    const previousExceeds =
      previousKnown && (previous.maxAttempts === null || previous.maxAttempts > input.attemptLimit);
    if (currentExceeds && !previous) {
      diagnostics.push({
        status: 'new-policy',
        policyId: current.policyId,
        repository: current.repository,
        source: source(current),
        headMaxAttempts: current.maxAttempts,
        attemptLimit: input.attemptLimit,
      });
    } else if (currentExceeds && previousKnown && !previousExceeds) {
      diagnostics.push({
        status: current.maxAttempts === null ? 'unbounded' : 'increased',
        policyId: current.policyId,
        repository: current.repository,
        source: source(current),
        baseMaxAttempts: previous.maxAttempts,
        headMaxAttempts: current.maxAttempts,
        attemptLimit: input.attemptLimit,
      });
    } else if (!currentExceeds && previousExceeds) {
      diagnostics.push({
        status: 'recovered',
        policyId: current.policyId,
        repository: current.repository,
        source: source(current),
        baseMaxAttempts: previous?.maxAttempts,
        headMaxAttempts: current.maxAttempts,
        attemptLimit: input.attemptLimit,
      });
    }
  }
  diagnostics.sort((a, b) =>
    a.repository < b.repository
      ? -1
      : a.repository > b.repository
        ? 1
        : a.policyId < b.policyId
          ? -1
          : a.policyId > b.policyId
            ? 1
            : 0,
  );
  return {
    validatorVersion: RETRY_ATTEMPT_REGRESSIONS_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
