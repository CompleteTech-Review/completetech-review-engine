/** Offline checks over caller-normalized records; this does not inspect source files. */
export const RETRY_POLICY_VALIDATOR_VERSION = '1.0.0';
const LIMIT = 1000;

export interface RetrySource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}
export interface RetryPolicyRecord {
  readonly source?: RetrySource;
  /** Total attempts, including the initial attempt; null denotes unbounded. */
  readonly maxAttempts?: number | null;
  readonly backoff?: { readonly initialMs?: number; readonly maxMs?: number };
  readonly retryOn?: readonly string[];
}
export interface ErrorClassification {
  readonly source?: RetrySource;
  readonly error: string;
  readonly kind: 'retryable' | 'terminal' | 'unknown';
}
export type RetryDiagnosticCode =
  | 'unknown'
  | 'invalid-attempt-limit'
  | 'invalid-backoff'
  | 'inconsistent-backoff'
  | 'conflicting-classification'
  | 'terminal-retry';
export interface RetryDiagnostic {
  readonly code: RetryDiagnosticCode;
  readonly sources: readonly RetrySource[];
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_POLICY_VALIDATOR_VERSION;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}
function validSource(value: unknown): value is RetrySource {
  if (!value || typeof value !== 'object') return false;
  const source = value as RetrySource;
  return (
    identifier(source.repository) &&
    identifier(source.revision) &&
    typeof source.path === 'string' &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}
function sameIdentity(a: RetrySource, b: RetrySource): boolean {
  return a.repository === b.repository && a.revision === b.revision;
}
function validDuration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The caller must bind normalized source identities and classifications to the reviewed snapshot. */
export function validateRetryPolicies(input: {
  readonly policies: readonly RetryPolicyRecord[];
  readonly classifications: readonly ErrorClassification[];
}): {
  readonly validatorVersion: typeof RETRY_POLICY_VALIDATOR_VERSION;
  readonly diagnostics: readonly RetryDiagnostic[];
} {
  if (
    !input ||
    !Array.isArray(input.policies) ||
    !Array.isArray(input.classifications) ||
    input.policies.length > LIMIT ||
    input.classifications.length > LIMIT
  )
    throw new Error('invalid normalized input');
  const diagnostics: RetryDiagnostic[] = [];
  const emit = (code: RetryDiagnosticCode, sources: readonly RetrySource[]) => {
    diagnostics.push({
      code,
      sources: sources.map(({ repository, revision, path, line }) => ({
        repository,
        revision,
        path,
        line,
      })),
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_POLICY_VALIDATOR_VERSION,
    });
  };
  for (const entry of input.classifications) {
    if (
      !entry ||
      !identifier(entry.error) ||
      !['retryable', 'terminal', 'unknown'].includes(entry.kind) ||
      (entry.source !== undefined && !validSource(entry.source))
    )
      throw new Error('invalid normalized input');
  }
  let retryEntries = 0;
  for (const policy of input.policies) {
    if (
      !policy ||
      typeof policy !== 'object' ||
      Array.isArray(policy) ||
      (policy.source !== undefined && !validSource(policy.source)) ||
      (policy.retryOn !== undefined &&
        (!Array.isArray(policy.retryOn) || policy.retryOn.length > LIMIT)) ||
      (policy.backoff !== undefined &&
        (!policy.backoff || typeof policy.backoff !== 'object' || Array.isArray(policy.backoff)))
    )
      throw new Error('invalid normalized input');
    if (policy.retryOn !== undefined)
      for (const error of policy.retryOn)
        if (!identifier(error)) throw new Error('invalid normalized input');
    retryEntries += policy.retryOn?.length ?? 0;
    if (retryEntries > LIMIT) throw new Error('invalid normalized input');
  }
  for (const entry of input.classifications) {
    if (!entry.source || entry.kind === 'unknown')
      emit('unknown', entry.source ? [entry.source] : []);
  }
  // Report one representative pair per conflicting identity and error.
  const reported = new Set<string>();
  for (let i = 0; i < input.classifications.length; i++) {
    const a = input.classifications[i]!;
    if (!a.source || a.kind === 'unknown') continue;
    const key = JSON.stringify([a.source.repository, a.source.revision, a.error]);
    if (reported.has(key)) continue;
    const other = input.classifications.find(
      (b) =>
        b.source &&
        sameIdentity(a.source!, b.source) &&
        a.error === b.error &&
        ((a.kind === 'terminal' && b.kind === 'retryable') ||
          (a.kind === 'retryable' && b.kind === 'terminal')),
    );
    if (other?.source) {
      emit('conflicting-classification', [a.source, other.source]);
      reported.add(key);
    }
  }
  for (const policy of input.policies) {
    const sources = policy.source ? [policy.source] : [];
    if (!policy.source) emit('unknown', sources);
    if (policy.maxAttempts === undefined) emit('unknown', sources);
    else if (!Number.isSafeInteger(policy.maxAttempts) || (policy.maxAttempts as number) < 1)
      emit('invalid-attempt-limit', sources);
    const backoff = policy.backoff;
    if (!backoff || backoff.initialMs === undefined || backoff.maxMs === undefined)
      emit('unknown', sources);
    if (backoff) {
      if (
        (backoff.initialMs !== undefined && !validDuration(backoff.initialMs)) ||
        (backoff.maxMs !== undefined && !validDuration(backoff.maxMs))
      )
        emit('invalid-backoff', sources);
      else if (
        validDuration(backoff.initialMs) &&
        validDuration(backoff.maxMs) &&
        backoff.initialMs > backoff.maxMs
      )
        emit('inconsistent-backoff', sources);
    }
    if (policy.retryOn === undefined) emit('unknown', sources);
    else
      for (const error of new Set(policy.retryOn)) {
        const matches = policy.source
          ? input.classifications.filter(
              (entry) =>
                entry.source && sameIdentity(policy.source!, entry.source) && entry.error === error,
            )
          : [];
        if (
          !matches.length ||
          matches.some((entry) => entry.kind === 'unknown') ||
          (matches.some((entry) => entry.kind === 'terminal') &&
            matches.some((entry) => entry.kind === 'retryable'))
        )
          emit('unknown', sources);
        const terminal = matches.find((entry) => entry.kind === 'terminal');
        if (terminal?.source) emit('terminal-retry', [...sources, terminal.source]);
      }
  }
  return { validatorVersion: RETRY_POLICY_VALIDATOR_VERSION, diagnostics };
}
