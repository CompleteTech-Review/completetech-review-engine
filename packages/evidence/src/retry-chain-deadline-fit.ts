import {
  assessRetryTimeEnvelopes,
  type RetryTimeEnvelopeCheck,
  type RetryTimeSource,
} from './retry-time-envelope.js';

/** Offline check comparing a nested child retry schedule to its parent's single-attempt window. */
export const RETRY_CHAIN_DEADLINE_FIT_VERSION = '1.0.0';
const LIMIT = 1000;
const ID_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const PATH_PATTERN = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/;

export interface RetryChainDelayBound {
  readonly max?: number;
}

export interface RetryChainParentPolicy {
  readonly callId?: string;
  readonly childCallId?: string;
  readonly source?: RetryTimeSource;
  /** Total parent attempts, including the initial attempt. */
  readonly totalAttempts?: number;
  /** Maximum time allowed for one parent attempt, in milliseconds. */
  readonly perAttemptMs?: number;
  /** Caller-supplied maximum delays between parent attempts, in milliseconds. */
  readonly retryDelayBoundsMs?: readonly RetryChainDelayBound[];
  /** Optional total deadline for the parent schedule, in milliseconds. */
  readonly deadlineMs?: number;
}

export interface RetryChainChildPolicy {
  readonly callId?: string;
  readonly source?: RetryTimeSource;
  /** Total child attempts, including the initial attempt. */
  readonly totalAttempts?: number;
  /** Maximum time allowed for one child attempt, in milliseconds. */
  readonly perAttemptMs?: number;
  /** Caller-supplied maximum delays between child attempts, in milliseconds. */
  readonly retryDelayBoundsMs?: readonly RetryChainDelayBound[];
  /** Optional local deadline for the child schedule, in milliseconds. */
  readonly deadlineMs?: number;
}

export interface RetryChainDeadlinePair {
  readonly parent: RetryChainParentPolicy;
  readonly child: RetryChainChildPolicy;
}

export type RetryChainDeadlineFitStatus = 'fits' | 'exact-fit' | 'exceeds' | 'unknown';

export type RetryChainDeadlineFitReason =
  | 'missing-evidence'
  | 'mismatched-identity'
  | 'mismatched-call-identity'
  | 'inconsistent-attempt-count'
  | 'unsafe-arithmetic';

export type RetryChainFailurePhase = 'start' | 'finish';

export interface RetryChainExceedingAttempt {
  /** One-based child attempt number that first cannot start or finish within the parent window. */
  readonly attemptNumber: number;
  readonly phase: RetryChainFailurePhase;
  /** Delay before this attempt, in milliseconds (omitted for the first attempt). */
  readonly delayMs?: number;
  readonly startMs: number;
  readonly finishMs: number;
  readonly remainingBeforeStartMs: number;
  readonly delayConsumedRemainder: boolean;
  readonly excessMs: number;
}

export interface RetryChainDeadlineFitCheck {
  readonly status: RetryChainDeadlineFitStatus;
  readonly reason?: RetryChainDeadlineFitReason;
  readonly parentCallId?: string;
  readonly childCallId?: string;
  readonly parentSource?: RetryTimeSource;
  readonly childSource?: RetryTimeSource;
  readonly parentAttemptWindowMs?: number;
  readonly worstCaseChildMs?: number;
  readonly remainingMs?: number;
  readonly excessMs?: number;
  readonly firstExceedingAttempt?: RetryChainExceedingAttempt;
  readonly repeatedParentAttempts?: boolean;
  readonly parentAttemptCount?: number;
  readonly maxTotalChildAttempts?: string;
  readonly childEnvelope?: RetryTimeEnvelopeCheck;
  readonly parentWindowEnvelope?: RetryTimeEnvelopeCheck;
  readonly parentEnvelope?: RetryTimeEnvelopeCheck;
  readonly evidenceLevel: 'static_tool';
  readonly validatorVersion: typeof RETRY_CHAIN_DEADLINE_FIT_VERSION;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function validSource(value: unknown): value is RetryTimeSource {
  if (!isObject(value)) return false;
  return (
    identifier(value.repository) &&
    identifier(value.revision) &&
    typeof value.path === 'string' &&
    value.path.length <= 512 &&
    PATH_PATTERN.test(value.path) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) > 0
  );
}

function sanitizeSource(source: RetryTimeSource): RetryTimeSource {
  return {
    repository: source.repository,
    revision: source.revision,
    path: source.path,
    line: source.line,
  };
}

function duration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function validateDelayBounds(delays: unknown): void {
  if (delays === undefined) return;
  if (!Array.isArray(delays) || delays.length > LIMIT) invalid();
  for (let i = 0; i < delays.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(delays, i)) invalid();
    if (!isObject(delays[i])) invalid();
  }
}

function validatePolicyShape(policy: unknown): void {
  if (!isObject(policy)) invalid();
  if (policy.callId !== undefined && !identifier(policy.callId)) invalid();
  if (
    'childCallId' in policy &&
    policy.childCallId !== undefined &&
    !identifier(policy.childCallId)
  )
    invalid();
  if (policy.source !== undefined && !validSource(policy.source)) invalid();
  validateDelayBounds(policy.retryDelayBoundsMs);
}

function findFirstExceedingAttempt(
  totalAttempts: number,
  perAttemptMs: number,
  retryDelayBoundsMs: readonly RetryChainDelayBound[],
  windowMs: number,
): RetryChainExceedingAttempt | 'unsafe-arithmetic' | undefined {
  let elapsedMs = 0;

  for (let attempt = 0; attempt < totalAttempts; attempt++) {
    const delayMs = attempt > 0 ? retryDelayBoundsMs[attempt - 1]!.max! : undefined;
    const prevFinishMs = elapsedMs;
    const startMs = delayMs !== undefined ? prevFinishMs + delayMs : prevFinishMs;
    if (!Number.isSafeInteger(startMs)) return 'unsafe-arithmetic';

    const finishMs = startMs + perAttemptMs;
    if (!Number.isSafeInteger(finishMs)) return 'unsafe-arithmetic';

    const remainingBeforeStartMs = startMs < windowMs ? windowMs - startMs : 0;
    const delayConsumedRemainder =
      delayMs !== undefined && prevFinishMs <= windowMs && startMs >= windowMs;

    const cannotStart = startMs > windowMs || (startMs === windowMs && perAttemptMs > 0);
    if (cannotStart) {
      return {
        attemptNumber: attempt + 1,
        phase: 'start',
        ...(delayMs !== undefined ? { delayMs } : {}),
        startMs,
        finishMs,
        remainingBeforeStartMs,
        delayConsumedRemainder,
        excessMs: finishMs - windowMs,
      };
    }

    if (finishMs > windowMs) {
      return {
        attemptNumber: attempt + 1,
        phase: 'finish',
        ...(delayMs !== undefined ? { delayMs } : {}),
        startMs,
        finishMs,
        remainingBeforeStartMs,
        delayConsumedRemainder,
        excessMs: finishMs - windowMs,
      };
    }

    elapsedMs = finishMs;
  }

  return undefined;
}

/**
 * Compares bounded parent-child retry schedules against the parent's single-attempt
 * timeout window using explicit caller-supplied timeouts and inter-attempt delays.
 *
 * Reuses `assessRetryTimeEnvelopes` for local and enclosing envelope checks.
 * Produces deterministic `static_tool` observations without jitter estimates,
 * live execution, or policy mutation.
 */
export function assessRetryChainDeadlineFits(pairs: readonly RetryChainDeadlinePair[]): {
  readonly validatorVersion: typeof RETRY_CHAIN_DEADLINE_FIT_VERSION;
  readonly checks: readonly RetryChainDeadlineFitCheck[];
} {
  if (!Array.isArray(pairs) || pairs.length > LIMIT) invalid();

  const checks: RetryChainDeadlineFitCheck[] = [];

  for (let i = 0; i < pairs.length; i++) {
    if (!Object.prototype.hasOwnProperty.call(pairs, i)) invalid();
    const pair = pairs[i];
    if (!isObject(pair)) invalid();
    validatePolicyShape(pair.parent);
    validatePolicyShape(pair.child);

    const { parent, child } = pair as unknown as RetryChainDeadlinePair;
    const parentSource = parent.source ? sanitizeSource(parent.source) : undefined;
    const childSource = child.source ? sanitizeSource(child.source) : undefined;

    const base = {
      ...(parent.callId !== undefined ? { parentCallId: parent.callId } : {}),
      ...(child.callId !== undefined ? { childCallId: child.callId } : {}),
      ...(parentSource ? { parentSource } : {}),
      ...(childSource ? { childSource } : {}),
      evidenceLevel: 'static_tool' as const,
      validatorVersion: RETRY_CHAIN_DEADLINE_FIT_VERSION as typeof RETRY_CHAIN_DEADLINE_FIT_VERSION,
    };

    const unknown = (
      reason: RetryChainDeadlineFitReason,
      extra?: Partial<
        Pick<
          RetryChainDeadlineFitCheck,
          | 'childEnvelope'
          | 'parentWindowEnvelope'
          | 'parentEnvelope'
          | 'repeatedParentAttempts'
          | 'parentAttemptCount'
          | 'maxTotalChildAttempts'
        >
      >,
    ) => {
      checks.push({
        ...base,
        ...(extra?.childEnvelope ? { childEnvelope: extra.childEnvelope } : {}),
        ...(extra?.parentWindowEnvelope
          ? { parentWindowEnvelope: extra.parentWindowEnvelope }
          : {}),
        ...(extra?.parentEnvelope ? { parentEnvelope: extra.parentEnvelope } : {}),
        ...(extra?.repeatedParentAttempts !== undefined
          ? { repeatedParentAttempts: extra.repeatedParentAttempts }
          : {}),
        ...(extra?.parentAttemptCount !== undefined
          ? { parentAttemptCount: extra.parentAttemptCount }
          : {}),
        ...(extra?.maxTotalChildAttempts !== undefined
          ? { maxTotalChildAttempts: extra.maxTotalChildAttempts }
          : {}),
        status: 'unknown',
        reason,
      });
    };

    if (
      !parentSource ||
      !childSource ||
      !identifier(parent.callId) ||
      !identifier(parent.childCallId) ||
      !identifier(child.callId) ||
      !duration(parent.perAttemptMs) ||
      !positiveInteger(child.totalAttempts) ||
      !duration(child.perAttemptMs) ||
      !child.retryDelayBoundsMs ||
      child.retryDelayBoundsMs.some((bound) => !duration(bound.max))
    ) {
      unknown('missing-evidence');
      continue;
    }

    if (
      parentSource.repository !== childSource.repository ||
      parentSource.revision !== childSource.revision
    ) {
      unknown('mismatched-identity');
      continue;
    }

    if (parent.childCallId !== child.callId) {
      unknown('mismatched-call-identity');
      continue;
    }

    if (child.retryDelayBoundsMs.length !== child.totalAttempts - 1) {
      unknown('inconsistent-attempt-count');
      continue;
    }

    const childEnvelope =
      child.deadlineMs !== undefined
        ? assessRetryTimeEnvelopes([
            {
              source: childSource,
              totalAttempts: child.totalAttempts,
              perAttemptMs: child.perAttemptMs,
              retryDelayBoundsMs: child.retryDelayBoundsMs,
              deadlineMs: child.deadlineMs,
            },
          ]).checks[0]
        : undefined;

    const parentWindowEnvelope = assessRetryTimeEnvelopes([
      {
        source: childSource,
        totalAttempts: child.totalAttempts,
        perAttemptMs: child.perAttemptMs,
        retryDelayBoundsMs: child.retryDelayBoundsMs,
        deadlineMs: parent.perAttemptMs,
      },
    ]).checks[0]!;

    const hasParentSchedule =
      parent.totalAttempts !== undefined || parent.retryDelayBoundsMs !== undefined;
    let parentEnvelope: RetryTimeEnvelopeCheck | undefined;
    let repeatedParentAttempts: boolean | undefined;
    let parentAttemptCount: number | undefined;
    let maxTotalChildAttempts: string | undefined;

    if (parent.totalAttempts !== undefined) {
      if (!positiveInteger(parent.totalAttempts)) {
        unknown('missing-evidence', {
          ...(childEnvelope ? { childEnvelope } : {}),
          parentWindowEnvelope,
        });
        continue;
      }
      parentAttemptCount = parent.totalAttempts;
      repeatedParentAttempts = parent.totalAttempts > 1;
      maxTotalChildAttempts = (
        BigInt(parent.totalAttempts) * BigInt(child.totalAttempts)
      ).toString();
    }

    if (hasParentSchedule) {
      if (
        !positiveInteger(parent.totalAttempts) ||
        !parent.retryDelayBoundsMs ||
        parent.retryDelayBoundsMs.some((bound) => !duration(bound.max))
      ) {
        unknown('missing-evidence', {
          ...(childEnvelope ? { childEnvelope } : {}),
          parentWindowEnvelope,
        });
        continue;
      }
      if (parent.retryDelayBoundsMs.length !== parent.totalAttempts - 1) {
        unknown('inconsistent-attempt-count', {
          ...(childEnvelope ? { childEnvelope } : {}),
          parentWindowEnvelope,
        });
        continue;
      }
      if (parent.deadlineMs !== undefined) {
        if (!duration(parent.deadlineMs)) {
          unknown('missing-evidence', {
            ...(childEnvelope ? { childEnvelope } : {}),
            parentWindowEnvelope,
          });
          continue;
        }
        parentEnvelope = assessRetryTimeEnvelopes([
          {
            source: parentSource,
            totalAttempts: parent.totalAttempts,
            perAttemptMs: parent.perAttemptMs,
            retryDelayBoundsMs: parent.retryDelayBoundsMs,
            deadlineMs: parent.deadlineMs,
          },
        ]).checks[0];
      }
    }

    const envelopes = {
      ...(childEnvelope ? { childEnvelope } : {}),
      parentWindowEnvelope,
      ...(parentEnvelope ? { parentEnvelope } : {}),
      ...(repeatedParentAttempts !== undefined ? { repeatedParentAttempts } : {}),
      ...(parentAttemptCount !== undefined ? { parentAttemptCount } : {}),
      ...(maxTotalChildAttempts !== undefined ? { maxTotalChildAttempts } : {}),
    };

    if (parentWindowEnvelope.status === 'unknown') {
      unknown(parentWindowEnvelope.reason ?? 'missing-evidence', envelopes);
      continue;
    }

    if (childEnvelope?.status === 'unknown' && childEnvelope.reason === 'unsafe-arithmetic') {
      unknown('unsafe-arithmetic', envelopes);
      continue;
    }

    const worstCaseChildMs = parentWindowEnvelope.worstCaseMs!;
    const parentAttemptWindowMs = parent.perAttemptMs;

    if (parentWindowEnvelope.status === 'fits') {
      const exactFit = worstCaseChildMs === parentAttemptWindowMs;
      checks.push({
        ...base,
        ...envelopes,
        status: exactFit ? 'exact-fit' : 'fits',
        parentAttemptWindowMs,
        worstCaseChildMs,
        remainingMs: parentAttemptWindowMs - worstCaseChildMs,
        excessMs: 0,
      });
      continue;
    }

    const firstExceedingAttempt = findFirstExceedingAttempt(
      child.totalAttempts,
      child.perAttemptMs,
      child.retryDelayBoundsMs,
      parentAttemptWindowMs,
    );

    if (firstExceedingAttempt === 'unsafe-arithmetic') {
      unknown('unsafe-arithmetic', envelopes);
      continue;
    }

    checks.push({
      ...base,
      ...envelopes,
      status: 'exceeds',
      parentAttemptWindowMs,
      worstCaseChildMs,
      remainingMs: 0,
      excessMs: parentWindowEnvelope.excessMs ?? worstCaseChildMs - parentAttemptWindowMs,
      ...(firstExceedingAttempt ? { firstExceedingAttempt } : {}),
    });
  }

  return { validatorVersion: RETRY_CHAIN_DEADLINE_FIT_VERSION, checks };
}
