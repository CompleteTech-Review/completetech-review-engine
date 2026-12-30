/** Offline comparison of caller-normalized retry backoff declarations. */
export const RETRY_BACKOFF_REDUCTIONS_VERSION = '1.0.0';

export interface RetryBackoffReductionSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryBackoffReductionPolicy {
  readonly identity: string;
  readonly source?: RetryBackoffReductionSource;
  /** Whether all defaults affecting this normalized policy were resolved. */
  readonly defaultsResolved: boolean;
  /** Total attempts including the initial attempt; one means retries are disabled. */
  readonly maxAttempts?: number;
  readonly strategy?: string;
  readonly unit?: string;
  readonly initialWait?: number;
  readonly maximumBackoff?: number;
}

export interface RetryBackoffReductionInventory {
  readonly complete: boolean;
  readonly policies: readonly RetryBackoffReductionPolicy[];
}

export interface RetryBackoffReductionsInput {
  readonly before: RetryBackoffReductionInventory;
  readonly after: RetryBackoffReductionInventory;
}

export type RetryBackoffReductionDiagnostic =
  | {
      readonly code: 'reduced-initial-wait' | 'reduced-maximum-backoff';
      readonly identity: string;
      readonly beforeValue: number;
      readonly afterValue: number;
      readonly unit: string;
      readonly beforeSource: RetryBackoffReductionSource;
      readonly afterSource: RetryBackoffReductionSource;
      readonly evidenceLevel: 'static_tool';
      readonly validatorVersion: typeof RETRY_BACKOFF_REDUCTIONS_VERSION;
    }
  | {
      readonly code: 'inconclusive';
      readonly identity?: string;
      readonly reason:
        | 'incomplete-inventory'
        | 'ambiguous-identity'
        | 'missing-policy'
        | 'missing-evidence'
        | 'incomparable-strategy'
        | 'invalid-range';
      readonly evidenceLevel: 'static_tool';
      readonly validatorVersion: typeof RETRY_BACKOFF_REDUCTIONS_VERSION;
    };

const LIMIT = 1_000;
const IDENTIFIER = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

function validSource(value: unknown): value is RetryBackoffReductionSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryBackoffReductionSource;
  return (
    typeof source.repository === 'string' &&
    IDENTIFIER.test(source.repository) &&
    typeof source.revision === 'string' &&
    IDENTIFIER.test(source.revision) &&
    typeof source.path === 'string' &&
    source.path.length <= 512 &&
    /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/.test(source.path) &&
    Number.isSafeInteger(source.line) &&
    source.line > 0
  );
}

function validDuration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function inventory(
  value: RetryBackoffReductionInventory,
): Map<string, RetryBackoffReductionPolicy> {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.policies) ||
    value.policies.length > LIMIT
  )
    throw new Error('invalid normalized input');
  const result = new Map<string, RetryBackoffReductionPolicy>();
  for (const policy of value.policies) {
    if (
      !policy ||
      typeof policy !== 'object' ||
      Array.isArray(policy) ||
      typeof policy.identity !== 'string' ||
      !IDENTIFIER.test(policy.identity) ||
      typeof policy.defaultsResolved !== 'boolean' ||
      (policy.source !== undefined && !validSource(policy.source)) ||
      (policy.strategy !== undefined &&
        policy.strategy !== null &&
        (typeof policy.strategy !== 'string' || !IDENTIFIER.test(policy.strategy))) ||
      (policy.unit !== undefined &&
        policy.unit !== null &&
        (typeof policy.unit !== 'string' || !IDENTIFIER.test(policy.unit)))
    )
      throw new Error('invalid normalized input');
    if (result.has(policy.identity)) throw new Error('ambiguous policy identity');
    result.set(policy.identity, {
      identity: policy.identity,
      defaultsResolved: policy.defaultsResolved,
      ...(policy.source ? { source: { ...policy.source } } : {}),
      ...(policy.maxAttempts !== undefined ? { maxAttempts: policy.maxAttempts } : {}),
      ...(policy.strategy !== undefined && policy.strategy !== null
        ? { strategy: policy.strategy }
        : {}),
      ...(policy.unit !== undefined && policy.unit !== null ? { unit: policy.unit } : {}),
      ...(policy.initialWait !== undefined ? { initialWait: policy.initialWait } : {}),
      ...(policy.maximumBackoff !== undefined ? { maximumBackoff: policy.maximumBackoff } : {}),
    });
  }
  return result;
}

/** Compares static declarations only; normalization and source binding belong to the caller. */
export function compareRetryBackoffReductions(input: RetryBackoffReductionsInput): {
  readonly validatorVersion: typeof RETRY_BACKOFF_REDUCTIONS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly RetryBackoffReductionDiagnostic[];
} {
  if (!input || typeof input !== 'object') throw new Error('invalid normalized input');
  let before: Map<string, RetryBackoffReductionPolicy>;
  let after: Map<string, RetryBackoffReductionPolicy>;
  try {
    before = inventory(input.before);
    after = inventory(input.after);
  } catch (error) {
    if (error instanceof Error && error.message === 'ambiguous policy identity') {
      return {
        validatorVersion: RETRY_BACKOFF_REDUCTIONS_VERSION,
        evidenceLevel: 'static_tool',
        diagnostics: [
          {
            code: 'inconclusive',
            reason: 'ambiguous-identity',
            evidenceLevel: 'static_tool',
            validatorVersion: RETRY_BACKOFF_REDUCTIONS_VERSION,
          },
        ],
      };
    }
    throw error;
  }
  const diagnostics: RetryBackoffReductionDiagnostic[] = [];
  const inconclusive = (
    reason: Extract<RetryBackoffReductionDiagnostic, { code: 'inconclusive' }>['reason'],
    identity?: string,
  ) =>
    diagnostics.push({
      code: 'inconclusive',
      ...(identity ? { identity } : {}),
      reason,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_REDUCTIONS_VERSION as typeof RETRY_BACKOFF_REDUCTIONS_VERSION,
    });
  if (!input.before.complete || !input.after.complete) {
    inconclusive('incomplete-inventory');
  } else {
    for (const [identity, previous] of [...before].sort(([a], [b]) => a.localeCompare(b))) {
      const current = after.get(identity);
      if (!current) {
        inconclusive('missing-policy', identity);
        continue;
      }
      if (
        !previous.defaultsResolved ||
        !current.defaultsResolved ||
        !previous.source ||
        !current.source ||
        previous.maxAttempts === undefined ||
        current.maxAttempts === undefined ||
        previous.strategy === undefined ||
        current.strategy === undefined ||
        previous.unit === undefined ||
        current.unit === undefined ||
        previous.initialWait === undefined ||
        current.initialWait === undefined ||
        previous.maximumBackoff === undefined ||
        current.maximumBackoff === undefined
      ) {
        inconclusive('missing-evidence', identity);
        continue;
      }
      if (
        !Number.isSafeInteger(previous.maxAttempts) ||
        previous.maxAttempts < 1 ||
        !Number.isSafeInteger(current.maxAttempts) ||
        current.maxAttempts < 1 ||
        !validDuration(previous.initialWait) ||
        !validDuration(current.initialWait) ||
        !validDuration(previous.maximumBackoff) ||
        !validDuration(current.maximumBackoff) ||
        previous.initialWait > previous.maximumBackoff ||
        current.initialWait > current.maximumBackoff
      ) {
        inconclusive('invalid-range', identity);
        continue;
      }
      // A policy that cannot retry has no retry backoff reduction to report.
      if (previous.maxAttempts === 1 || current.maxAttempts === 1) continue;
      if (previous.strategy !== current.strategy || previous.unit !== current.unit) {
        inconclusive('incomparable-strategy', identity);
        continue;
      }
      const common = {
        identity,
        unit: previous.unit,
        beforeSource: previous.source,
        afterSource: current.source,
        evidenceLevel: 'static_tool' as const,
        validatorVersion:
          RETRY_BACKOFF_REDUCTIONS_VERSION as typeof RETRY_BACKOFF_REDUCTIONS_VERSION,
      };
      if (current.initialWait < previous.initialWait)
        diagnostics.push({
          ...common,
          code: 'reduced-initial-wait',
          beforeValue: previous.initialWait,
          afterValue: current.initialWait,
        });
      if (current.maximumBackoff < previous.maximumBackoff)
        diagnostics.push({
          ...common,
          code: 'reduced-maximum-backoff',
          beforeValue: previous.maximumBackoff,
          afterValue: current.maximumBackoff,
        });
    }
  }
  return {
    validatorVersion: RETRY_BACKOFF_REDUCTIONS_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
