/** Offline comparison of caller-normalized per-error retry attempt limits. */
export const RETRY_PER_ERROR_ATTEMPTS_VERSION = '1.0.0';
const LIMIT = 1000;
const IDENTIFIER = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

export interface RetryAttemptRuleSource {
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryAttemptLimitRule {
  /** Total executions, including the initial execution. */
  readonly maxAttempts: number;
  readonly source: RetryAttemptRuleSource;
}

export interface RetryPerErrorCategory {
  readonly error: string;
  readonly classification: 'retryable' | 'terminal' | 'unknown';
  readonly source: RetryAttemptRuleSource;
  /** An explicit category override; otherwise the declared default governs. */
  readonly override?: RetryAttemptLimitRule;
}

export interface RetryPerErrorAttemptSnapshot {
  readonly revision: string;
  readonly complete: boolean;
  readonly defaultRule: RetryAttemptLimitRule;
  readonly categories: readonly RetryPerErrorCategory[];
}

export interface RetryPerErrorAttemptIncrease {
  readonly code: 'retry-attempts-increased';
  readonly error: string;
  readonly baseMaxAttempts: number;
  readonly headMaxAttempts: number;
  readonly baseRule: RetryAttemptRuleSource;
  readonly headRule: RetryAttemptRuleSource;
  readonly evidenceLevel: 'static_tool';
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

function validSource(value: unknown, revision: string): value is RetryAttemptRuleSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryAttemptRuleSource;
  return (
    source.revision === revision &&
    typeof source.path === 'string' &&
    source.path.length > 0 &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function validRule(value: unknown, revision: string): value is RetryAttemptLimitRule {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rule = value as RetryAttemptLimitRule;
  return (
    Number.isSafeInteger(rule.maxAttempts) &&
    rule.maxAttempts >= 1 &&
    validSource(rule.source, revision)
  );
}

function validateSnapshot(value: unknown): asserts value is RetryPerErrorAttemptSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  const snapshot = value as RetryPerErrorAttemptSnapshot;
  if (
    typeof snapshot.revision !== 'string' ||
    !IDENTIFIER.test(snapshot.revision) ||
    typeof snapshot.complete !== 'boolean' ||
    !validRule(snapshot.defaultRule, snapshot.revision) ||
    !Array.isArray(snapshot.categories) ||
    snapshot.categories.length > LIMIT
  )
    return invalid();
  const seen = new Set<string>();
  for (const category of snapshot.categories) {
    if (
      !category ||
      typeof category !== 'object' ||
      Array.isArray(category) ||
      typeof category.error !== 'string' ||
      !IDENTIFIER.test(category.error) ||
      !['retryable', 'terminal', 'unknown'].includes(category.classification) ||
      !validSource(category.source, snapshot.revision) ||
      (category.override !== undefined && !validRule(category.override, snapshot.revision))
    )
      return invalid();
    if (seen.has(category.error)) return invalid();
    seen.add(category.error);
  }
}

const coordinates = (source: RetryAttemptRuleSource): RetryAttemptRuleSource => ({
  revision: source.revision,
  path: source.path,
  line: source.line,
});

/** Compare complete caller-bound inventories; this helper never executes retries. */
export function compareRetryPerErrorAttempts(input: {
  readonly base: RetryPerErrorAttemptSnapshot;
  readonly head: RetryPerErrorAttemptSnapshot;
}): {
  readonly validatorVersion: typeof RETRY_PER_ERROR_ATTEMPTS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly RetryPerErrorAttemptIncrease[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  validateSnapshot(input.base);
  validateSnapshot(input.head);
  if (input.base.revision === input.head.revision) return invalid();

  const base = new Map(input.base.categories.map((category) => [category.error, category]));
  const diagnostics: RetryPerErrorAttemptIncrease[] = [];
  for (const current of [...input.head.categories].sort((a, b) => a.error.localeCompare(b.error))) {
    const previous = base.get(current.error);
    // Unknown or newly retryable classifications cannot establish a comparable increase.
    if (
      !input.base.complete ||
      !input.head.complete ||
      !previous ||
      previous.classification !== 'retryable' ||
      current.classification !== 'retryable'
    )
      continue;
    const baseRule = previous.override ?? input.base.defaultRule;
    const headRule = current.override ?? input.head.defaultRule;
    if (headRule.maxAttempts > baseRule.maxAttempts) {
      diagnostics.push({
        code: 'retry-attempts-increased',
        error: current.error,
        baseMaxAttempts: baseRule.maxAttempts,
        headMaxAttempts: headRule.maxAttempts,
        baseRule: coordinates(baseRule.source),
        headRule: coordinates(headRule.source),
        evidenceLevel: 'static_tool',
      });
    }
  }
  return {
    validatorVersion: RETRY_PER_ERROR_ATTEMPTS_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
