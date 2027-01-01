import { PersistedIdempotencyKeySchema } from '@ctr/core';
import {
  planReviewRetry,
  type ReviewRetryPlan,
  type ReviewRetryPlanInput,
  type ReviewWriteObservation,
} from './review-retry-plan.js';

const MS_PER_SECOND = 1000;
const MAX_SAFE_DELAY_SECONDS = Math.floor(Number.MAX_SAFE_INTEGER / MS_PER_SECOND);
const DIGIT_SECONDS_PATTERN = /^\d+$/;

export interface RetryDelayBinding {
  readonly reviewKey: string;
  readonly writeKey: string;
  readonly observedAtMs: number;
  readonly retryAfterSeconds: number;
  readonly retryAfterMs: number;
}

export interface BindRetryAfterDelayInput {
  readonly reviewKey: string;
  readonly writeKey: string;
  readonly observedAtMs: number;
  readonly retryAfterSeconds: number | string;
  /** Optional prior hold for the same write; a later valid hold is never shortened. */
  readonly existingHold?: RetryDelayBinding;
}

export type DelayedReviewWriteObservation =
  | Exclude<ReviewWriteObservation, { readonly kind: 'absent' }>
  | {
      readonly kind: 'absent';
      readonly reviewKey: string;
      readonly writeKey: string;
      readonly independentlyConfirmed: true;
      readonly delayBinding: RetryDelayBinding;
    };

export interface PlanReviewRetryWithDelayInput extends Omit<
  ReviewRetryPlanInput,
  'observation' | 'now'
> {
  readonly observation: DelayedReviewWriteObservation;
  readonly clock: () => number;
}

const validOpaqueText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const validKey = (value: unknown): value is string =>
  typeof value === 'string' && PersistedIdempotencyKeySchema.safeParse(value).success;

const validNonNegativeSafeInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function parseRetryAfterSeconds(raw: unknown): number {
  let seconds: number;
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) {
      throw new Error('Invalid Retry-After delay in seconds');
    }
    seconds = raw === 0 ? 0 : raw;
  } else if (typeof raw === 'string') {
    if (!DIGIT_SECONDS_PATTERN.test(raw)) {
      throw new Error('Invalid Retry-After delay in seconds');
    }
    seconds = Number(raw);
    if (!Number.isSafeInteger(seconds) || seconds < 0) {
      throw new Error('Unsafe Retry-After delay arithmetic');
    }
  } else {
    throw new Error('Invalid Retry-After delay in seconds');
  }

  if (seconds > MAX_SAFE_DELAY_SECONDS) {
    throw new Error('Unsafe Retry-After delay arithmetic');
  }

  return seconds;
}

function computeDeadlineMs(observedAtMs: number, retryAfterSeconds: number): number {
  if (!validNonNegativeSafeInt(observedAtMs)) {
    throw new Error('Invalid Retry-After observation time');
  }
  const delayMs = retryAfterSeconds * MS_PER_SECOND;
  if (!Number.isSafeInteger(delayMs) || observedAtMs > Number.MAX_SAFE_INTEGER - delayMs) {
    throw new Error('Unsafe Retry-After delay arithmetic');
  }
  return observedAtMs + delayMs;
}

function captureAndValidateBinding(
  raw: unknown,
  expectedReviewKey: string,
  expectedWriteKey: string,
): RetryDelayBinding {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid Retry-After delay binding');
  }
  const record = raw as RetryDelayBinding;
  const reviewKey = record.reviewKey;
  const writeKey = record.writeKey;
  const observedAtMs = record.observedAtMs;
  const rawSeconds = record.retryAfterSeconds;
  const retryAfterMs = record.retryAfterMs;

  if (
    !validOpaqueText(reviewKey) ||
    !validKey(writeKey) ||
    reviewKey !== expectedReviewKey ||
    writeKey !== expectedWriteKey
  ) {
    throw new Error('Invalid or mismatched Retry-After delay binding');
  }
  if (typeof rawSeconds !== 'number') {
    throw new Error('Invalid Retry-After delay binding');
  }
  const retryAfterSeconds = parseRetryAfterSeconds(rawSeconds);
  const expectedDeadlineMs = computeDeadlineMs(observedAtMs, retryAfterSeconds);
  if (!validNonNegativeSafeInt(retryAfterMs) || retryAfterMs !== expectedDeadlineMs) {
    throw new Error('Invalid Retry-After delay binding');
  }

  return {
    reviewKey,
    writeKey,
    observedAtMs,
    retryAfterSeconds,
    retryAfterMs,
  };
}

/**
 * Bind a Retry-After delay in seconds to an original observation time and write
 * identity. If an existing hold for the same write already has an equal or later
 * deadline, that hold is preserved without shortening or shifting its anchor.
 *
 * Pure and offline: no clock reads, I/O, HTTP writes or policy decisions.
 */
export function bindRetryAfterDelay(input: BindRetryAfterDelayInput): RetryDelayBinding {
  if (!input || typeof input !== 'object') {
    throw new Error('Invalid Retry-After delay binding');
  }
  const reviewKey = input.reviewKey;
  const writeKey = input.writeKey;
  const observedAtMs = input.observedAtMs;
  const rawSeconds = input.retryAfterSeconds;
  const rawExistingHold = input.existingHold;

  if (!validOpaqueText(reviewKey) || !validKey(writeKey)) {
    throw new Error('Invalid or mismatched Retry-After delay binding');
  }

  const retryAfterSeconds = parseRetryAfterSeconds(rawSeconds);
  const retryAfterMs = computeDeadlineMs(observedAtMs, retryAfterSeconds);
  const candidate: RetryDelayBinding = {
    reviewKey,
    writeKey,
    observedAtMs,
    retryAfterSeconds,
    retryAfterMs,
  };

  if (rawExistingHold === undefined) {
    return candidate;
  }

  const existingHold = captureAndValidateBinding(rawExistingHold, reviewKey, writeKey);
  if (existingHold.retryAfterMs >= candidate.retryAfterMs) {
    return existingHold;
  }
  return candidate;
}

/**
 * Offline adapter that converts a bound Retry-After delay into the absolute
 * retryAfter timestamp expected by planReviewRetry, using an injected clock.
 * Only independently confirmed absent observations may use the delay path; all
 * other observation kinds pass through to planReviewRetry unchanged.
 */
export function planReviewRetryWithDelay(input: PlanReviewRetryWithDelayInput): ReviewRetryPlan {
  if (!input || typeof input !== 'object') {
    throw new Error('Invalid or mismatched review write binding');
  }

  const reviewKey = input.reviewKey;
  const writeKey = input.writeKey;
  const headSha = input.headSha;
  const currentHeadSha = input.currentHeadSha;
  const authorized = input.authorized;
  const clock = input.clock;
  const rawUpdate = input.update;
  const rawObservation = input.observation;

  if (typeof clock !== 'function') {
    throw new Error('Invalid injected clock');
  }

  const update =
    rawUpdate !== undefined && rawUpdate !== null && typeof rawUpdate === 'object'
      ? {
          targetReviewId: rawUpdate.targetReviewId,
          previousWriteKey: rawUpdate.previousWriteKey,
        }
      : rawUpdate;

  if (!rawObservation || typeof rawObservation !== 'object') {
    throw new Error('Invalid or mismatched review write binding');
  }

  const kind = rawObservation.kind;
  let observation: ReviewWriteObservation;
  if (kind === 'absent') {
    const observationReviewKey = rawObservation.reviewKey;
    const observationWriteKey = rawObservation.writeKey;
    const independentlyConfirmed = rawObservation.independentlyConfirmed;
    const rawDelayBinding = rawObservation.delayBinding;

    if (
      !validOpaqueText(reviewKey) ||
      !validKey(writeKey) ||
      observationReviewKey !== reviewKey ||
      observationWriteKey !== writeKey
    ) {
      throw new Error('Invalid or mismatched review write binding');
    }

    if (independentlyConfirmed !== true) {
      throw new Error(
        'Retry-After delay path requires an independently confirmed absent observation',
      );
    }

    const binding = captureAndValidateBinding(rawDelayBinding, reviewKey, writeKey);
    observation = {
      kind: 'absent',
      reviewKey,
      writeKey,
      retryAfter: binding.retryAfterMs,
    };
  } else if (kind === 'completed') {
    const rawReceipt = rawObservation.receipt;
    const receipt =
      rawReceipt !== null && typeof rawReceipt === 'object'
        ? {
            reviewKey: rawReceipt.reviewKey,
            writeKey: rawReceipt.writeKey,
            state: rawReceipt.state,
            reviewId: rawReceipt.reviewId,
            headSha: rawReceipt.headSha,
            bodyDigest: rawReceipt.bodyDigest,
          }
        : rawReceipt;
    observation = {
      kind,
      reviewKey: rawObservation.reviewKey,
      writeKey: rawObservation.writeKey,
      receipt,
    };
  } else if (kind === 'accepted') {
    observation = {
      kind,
      reviewKey: rawObservation.reviewKey,
      writeKey: rawObservation.writeKey,
      reviewId: rawObservation.reviewId,
      headSha: rawObservation.headSha,
      bodyDigest: rawObservation.bodyDigest,
    };
  } else if (kind === 'pending' || kind === 'unknown') {
    observation = {
      kind,
      reviewKey: rawObservation.reviewKey,
      writeKey: rawObservation.writeKey,
    };
  } else {
    throw new Error('Invalid review reconciliation observation');
  }

  const now = clock();
  if (!validNonNegativeSafeInt(now)) {
    throw new Error('Invalid injected clock');
  }

  return planReviewRetry({
    reviewKey,
    writeKey,
    headSha,
    currentHeadSha,
    authorized,
    observation,
    now,
    ...(update === undefined ? {} : { update }),
  });
}
