/** Offline analysis of whether configured exponential retry schedules can reach their delay cap. */
export const RETRY_BACKOFF_CAP_REACHABILITY_VERSION = '1.0.0';

export type RetryBackoffCapJitter =
  'none' | 'full' | 'equal' | 'decorrelated' | 'custom' | 'unknown';

export interface RetryBackoffCapSource {
  readonly repository: string;
  readonly revision: string;
  readonly path: string;
  readonly line: number;
}

export interface RetryBackoffCapPolicy {
  readonly identity: string;
  readonly source?: RetryBackoffCapSource;
  /** Whether all defaults affecting this normalized policy were resolved. */
  readonly defaultsResolved: boolean;
  readonly strategy?: string;
  readonly unit?: string;
  /** Total attempts including the initial call; one means retries are disabled. */
  readonly maxAttempts?: number;
  readonly initialDelay?: number;
  readonly multiplier?: number;
  readonly maxDelay?: number;
  readonly jitter?: RetryBackoffCapJitter;
}

export interface RetryBackoffCapInventory {
  readonly complete: boolean;
  readonly policies: readonly RetryBackoffCapPolicy[];
}

export interface RetryBackoffCapReachabilityInput {
  readonly before: RetryBackoffCapInventory;
  readonly after: RetryBackoffCapInventory;
}

export type RetryBackoffCapInconclusiveReason =
  | 'incomplete-inventory'
  | 'ambiguous-identity'
  | 'missing-policy'
  | 'missing-evidence'
  | 'incomparable-strategy'
  | 'invalid-range'
  | 'indeterminate-jitter'
  | 'computation-limit';

export type RetryBackoffCapUnreachableReason =
  'insufficient-attempts' | 'constant-below-cap' | 'zero-initial-delay';

export type RetryBackoffCapEvaluation =
  | {
      readonly status: 'reachable';
      /** 1-based retry index (after the initial call) where the delay first reaches maxDelay. */
      readonly firstCappedRetryIndex: number;
      readonly lastActualDelay: number;
      readonly retryCount: number;
      readonly evidenceLevel: 'static_tool';
      readonly validatorVersion: typeof RETRY_BACKOFF_CAP_REACHABILITY_VERSION;
    }
  | {
      readonly status: 'unreachable';
      readonly reason: RetryBackoffCapUnreachableReason;
      readonly lastActualDelay: number;
      readonly retryCount: number;
      readonly evidenceLevel: 'static_tool';
      readonly validatorVersion: typeof RETRY_BACKOFF_CAP_REACHABILITY_VERSION;
    }
  | {
      readonly status: 'no-retries';
      readonly retryCount: 0;
      readonly evidenceLevel: 'static_tool';
      readonly validatorVersion: typeof RETRY_BACKOFF_CAP_REACHABILITY_VERSION;
    }
  | {
      readonly status: 'inconclusive';
      readonly reason: Exclude<
        RetryBackoffCapInconclusiveReason,
        'incomplete-inventory' | 'ambiguous-identity' | 'missing-policy'
      >;
      readonly evidenceLevel: 'static_tool';
      readonly validatorVersion: typeof RETRY_BACKOFF_CAP_REACHABILITY_VERSION;
    };

export type RetryBackoffCapDiagnostic =
  | {
      readonly code: 'cap-became-unreachable';
      readonly identity: string;
      readonly unit: string;
      readonly beforeFirstCappedRetryIndex: number;
      readonly beforeLastActualDelay: number;
      readonly afterLastActualDelay?: number;
      readonly beforeMaxAttempts: number;
      readonly afterMaxAttempts: number;
      readonly beforeMaxDelay: number;
      readonly afterMaxDelay: number;
      readonly afterStatus: 'unreachable' | 'no-retries';
      readonly beforeSource: RetryBackoffCapSource;
      readonly afterSource: RetryBackoffCapSource;
      readonly evidenceLevel: 'static_tool';
      readonly validatorVersion: typeof RETRY_BACKOFF_CAP_REACHABILITY_VERSION;
    }
  | {
      readonly code: 'inconclusive';
      readonly identity?: string;
      readonly reason: RetryBackoffCapInconclusiveReason;
      readonly evidenceLevel: 'static_tool';
      readonly validatorVersion: typeof RETRY_BACKOFF_CAP_REACHABILITY_VERSION;
    };

const LIMIT = 1_000;
const MAX_INTEGER_STEPS = 1_000;
const MAX_FRACTIONAL_STEPS = 512;
const MAX_FRACTION_DIGITS = 9;
const IDENTIFIER = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const VALID_JITTER = new Set<string>([
  'none',
  'full',
  'equal',
  'decorrelated',
  'custom',
  'unknown',
]);

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validSource(value: unknown): value is RetryBackoffCapSource {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const source = value as RetryBackoffCapSource;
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

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

function parseMultiplier(value: number): { readonly num: bigint; readonly den: bigint } | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) return null;
  if (Number.isSafeInteger(value)) return { num: BigInt(value), den: 1n };
  const text = value.toString();
  const match = /^(\d+)\.(\d+)$/.exec(text);
  if (!match) return null;
  const whole = match[1]!;
  const frac = match[2]!;
  if (frac.length > MAX_FRACTION_DIGITS) return null;
  const rawDen = 10n ** BigInt(frac.length);
  const rawNum = BigInt(whole) * rawDen + BigInt(frac);
  const divisor = gcd(rawNum, rawDen);
  return { num: rawNum / divisor, den: rawDen / divisor };
}

function rationalToNumber(num: bigint, den: bigint): number {
  if (num % den === 0n) return Number(num / den);
  const scale = 1_000_000n;
  return Number((num * scale) / den) / 1_000_000;
}

function inconclusiveEvaluation(
  reason: Extract<RetryBackoffCapEvaluation, { status: 'inconclusive' }>['reason'],
): RetryBackoffCapEvaluation {
  return {
    status: 'inconclusive',
    reason,
    evidenceLevel: 'static_tool',
    validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
  };
}

/**
 * Evaluates whether a single normalized exponential retry policy can reach its declared cap.
 * Treats the result as static configuration evidence without imposing a preferred policy.
 */
export function evaluateRetryBackoffCapReachability(
  policy: RetryBackoffCapPolicy,
): RetryBackoffCapEvaluation {
  if (
    !policy.defaultsResolved ||
    policy.strategy === undefined ||
    policy.unit === undefined ||
    policy.maxAttempts === undefined ||
    policy.initialDelay === undefined ||
    policy.multiplier === undefined ||
    policy.maxDelay === undefined ||
    policy.jitter === undefined
  ) {
    return inconclusiveEvaluation('missing-evidence');
  }

  if (policy.strategy !== 'exponential') {
    return inconclusiveEvaluation('incomparable-strategy');
  }

  if (
    !Number.isSafeInteger(policy.maxAttempts) ||
    policy.maxAttempts < 1 ||
    !validDuration(policy.initialDelay) ||
    !validDuration(policy.maxDelay) ||
    policy.initialDelay > policy.maxDelay ||
    typeof policy.multiplier !== 'number' ||
    !Number.isFinite(policy.multiplier) ||
    policy.multiplier < 1
  ) {
    return inconclusiveEvaluation('invalid-range');
  }

  if (policy.jitter !== 'none') {
    return inconclusiveEvaluation('indeterminate-jitter');
  }

  // Initial call is attempt 1; retry delays occur only before attempts 2..maxAttempts.
  const retryCount = policy.maxAttempts - 1;
  if (retryCount === 0) {
    return {
      status: 'no-retries',
      retryCount: 0,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
    };
  }

  if (policy.initialDelay === policy.maxDelay) {
    return {
      status: 'reachable',
      firstCappedRetryIndex: 1,
      lastActualDelay: policy.maxDelay,
      retryCount,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
    };
  }

  if (policy.initialDelay === 0) {
    return {
      status: 'unreachable',
      reason: 'zero-initial-delay',
      lastActualDelay: 0,
      retryCount,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
    };
  }

  const mult = parseMultiplier(policy.multiplier);
  if (!mult) {
    return inconclusiveEvaluation('invalid-range');
  }

  if (mult.num === mult.den) {
    return {
      status: 'unreachable',
      reason: 'constant-below-cap',
      lastActualDelay: policy.initialDelay,
      retryCount,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
    };
  }

  const cap = BigInt(policy.maxDelay);
  const maxSteps = mult.den === 1n ? MAX_INTEGER_STEPS : MAX_FRACTIONAL_STEPS;
  let num = BigInt(policy.initialDelay);
  let den = 1n;

  for (let retryIndex = 2; retryIndex <= retryCount; retryIndex++) {
    if (retryIndex - 1 > maxSteps) {
      return inconclusiveEvaluation('computation-limit');
    }
    if (mult.den === 1n) {
      const next = num * mult.num;
      if (next >= cap) {
        return {
          status: 'reachable',
          firstCappedRetryIndex: retryIndex,
          lastActualDelay: policy.maxDelay,
          retryCount,
          evidenceLevel: 'static_tool',
          validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
        };
      }
      num = next;
    } else {
      const nextNum = num * mult.num;
      const nextDen = den * mult.den;
      if (nextNum >= cap * nextDen) {
        return {
          status: 'reachable',
          firstCappedRetryIndex: retryIndex,
          lastActualDelay: policy.maxDelay,
          retryCount,
          evidenceLevel: 'static_tool',
          validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
        };
      }
      num = nextNum;
      den = nextDen;
    }
  }

  return {
    status: 'unreachable',
    reason: 'insufficient-attempts',
    lastActualDelay: rationalToNumber(num, den),
    retryCount,
    evidenceLevel: 'static_tool',
    validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
  };
}

function normalizeInventory(value: RetryBackoffCapInventory): Map<string, RetryBackoffCapPolicy> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.policies) ||
    value.policies.length > LIMIT
  ) {
    throw new Error('invalid normalized input');
  }
  const result = new Map<string, RetryBackoffCapPolicy>();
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
        (typeof policy.unit !== 'string' || !IDENTIFIER.test(policy.unit))) ||
      (policy.jitter !== undefined &&
        policy.jitter !== null &&
        (typeof policy.jitter !== 'string' || !VALID_JITTER.has(policy.jitter)))
    ) {
      throw new Error('invalid normalized input');
    }
    if (result.has(policy.identity)) {
      throw new Error('ambiguous policy identity');
    }
    result.set(policy.identity, {
      identity: policy.identity,
      defaultsResolved: policy.defaultsResolved,
      ...(policy.source ? { source: { ...policy.source } } : {}),
      ...(policy.strategy !== undefined && policy.strategy !== null
        ? { strategy: policy.strategy }
        : {}),
      ...(policy.unit !== undefined && policy.unit !== null ? { unit: policy.unit } : {}),
      ...(policy.maxAttempts !== undefined ? { maxAttempts: policy.maxAttempts } : {}),
      ...(policy.initialDelay !== undefined ? { initialDelay: policy.initialDelay } : {}),
      ...(policy.multiplier !== undefined ? { multiplier: policy.multiplier } : {}),
      ...(policy.maxDelay !== undefined ? { maxDelay: policy.maxDelay } : {}),
      ...(policy.jitter !== undefined && policy.jitter !== null ? { jitter: policy.jitter } : {}),
    });
  }
  return result;
}

/**
 * Compares stable policy identities between before/after inventories and flags changes
 * that make a formerly reachable delay cap unreachable within the available attempts.
 */
export function compareRetryBackoffCapReachability(input: RetryBackoffCapReachabilityInput): {
  readonly validatorVersion: typeof RETRY_BACKOFF_CAP_REACHABILITY_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly RetryBackoffCapDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid normalized input');
  }
  let before: Map<string, RetryBackoffCapPolicy>;
  let after: Map<string, RetryBackoffCapPolicy>;
  try {
    before = normalizeInventory(input.before);
    after = normalizeInventory(input.after);
  } catch (error) {
    if (error instanceof Error && error.message === 'ambiguous policy identity') {
      return {
        validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
        evidenceLevel: 'static_tool',
        diagnostics: [
          {
            code: 'inconclusive',
            reason: 'ambiguous-identity',
            evidenceLevel: 'static_tool',
            validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
          },
        ],
      };
    }
    throw error;
  }

  const diagnostics: RetryBackoffCapDiagnostic[] = [];
  const inconclusive = (reason: RetryBackoffCapInconclusiveReason, identity?: string) => {
    diagnostics.push({
      code: 'inconclusive',
      ...(identity ? { identity } : {}),
      reason,
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
    });
  };

  if (!input.before.complete || !input.after.complete) {
    inconclusive('incomplete-inventory');
    return {
      validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
      evidenceLevel: 'static_tool',
      diagnostics,
    };
  }

  const identities = [...before.keys()].sort(compareKeys);
  for (const identity of identities) {
    const previous = before.get(identity)!;
    const current = after.get(identity);
    if (!current) {
      inconclusive('missing-policy', identity);
      continue;
    }
    if (!previous.source || !current.source || !previous.unit || !current.unit) {
      inconclusive('missing-evidence', identity);
      continue;
    }
    if (previous.unit !== current.unit) {
      inconclusive('incomparable-strategy', identity);
      continue;
    }
    const beforeEval = evaluateRetryBackoffCapReachability(previous);
    const afterEval = evaluateRetryBackoffCapReachability(current);
    if (beforeEval.status === 'inconclusive') {
      inconclusive(beforeEval.reason, identity);
      continue;
    }
    if (afterEval.status === 'inconclusive') {
      inconclusive(afterEval.reason, identity);
      continue;
    }
    if (beforeEval.status === 'reachable' && afterEval.status !== 'reachable') {
      diagnostics.push({
        code: 'cap-became-unreachable',
        identity,
        unit: previous.unit,
        beforeFirstCappedRetryIndex: beforeEval.firstCappedRetryIndex,
        beforeLastActualDelay: beforeEval.lastActualDelay,
        ...(afterEval.status === 'unreachable'
          ? { afterLastActualDelay: afterEval.lastActualDelay }
          : {}),
        beforeMaxAttempts: previous.maxAttempts!,
        afterMaxAttempts: current.maxAttempts!,
        beforeMaxDelay: previous.maxDelay!,
        afterMaxDelay: current.maxDelay!,
        afterStatus: afterEval.status,
        beforeSource: previous.source,
        afterSource: current.source,
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
      });
    }
  }

  return {
    validatorVersion: RETRY_BACKOFF_CAP_REACHABILITY_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
