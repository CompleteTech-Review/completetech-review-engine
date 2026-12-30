import { PersistedIdempotencyKeySchema } from '@ctr/core';

export interface ReviewWriteReceipt {
  readonly reviewKey: string;
  readonly writeKey: string;
  readonly state: 'completed';
  readonly reviewId: number;
  readonly headSha: string;
  readonly bodyDigest: string;
}

export type ReviewWriteObservation =
  | {
      readonly kind: 'completed';
      readonly reviewKey: string;
      readonly writeKey: string;
      readonly receipt: ReviewWriteReceipt;
    }
  | { readonly kind: 'pending'; readonly reviewKey: string; readonly writeKey: string }
  | {
      readonly kind: 'accepted';
      readonly reviewKey: string;
      readonly writeKey: string;
      readonly reviewId: number;
      readonly headSha: string;
      readonly bodyDigest: string;
    }
  | {
      readonly kind: 'absent';
      readonly reviewKey: string;
      readonly writeKey: string;
      readonly retryAfter: number;
    }
  | { readonly kind: 'unknown'; readonly reviewKey: string; readonly writeKey: string };

export interface ReviewRetryPlanInput {
  readonly reviewKey: string;
  readonly writeKey: string;
  readonly headSha: string;
  readonly currentHeadSha: string;
  readonly authorized: boolean;
  readonly observation: ReviewWriteObservation;
  readonly now: number;
  /** Set only for a deliberate body update, to bind it to the existing remote review. */
  readonly update?: { readonly targetReviewId: number; readonly previousWriteKey: string };
}

export type ReviewRetryPlan =
  | {
      readonly action: 'return-receipt';
      readonly receipt: ReviewWriteReceipt;
      readonly dispatch: false;
    }
  | { readonly action: 'reconcile'; readonly dispatch: false }
  | {
      readonly action: 'defer';
      readonly dispatch: false;
      readonly reason: 'uncertain' | 'retry-after';
    }
  | {
      readonly action: 'retry';
      readonly dispatch: true;
      readonly reviewKey: string;
      readonly writeKey: string;
    }
  | {
      readonly action: 'update';
      readonly dispatch: true;
      readonly reviewKey: string;
      readonly writeKey: string;
      readonly targetReviewId: number;
    };

const validId = (value: number): boolean => Number.isSafeInteger(value) && value > 0;
const validSha = (value: string): boolean => /^[a-f0-9]{40}$/i.test(value);
const validKey = (value: string): boolean => PersistedIdempotencyKeySchema.safeParse(value).success;
const validOpaqueText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

function sameReceipt(receipt: ReviewWriteReceipt, input: ReviewRetryPlanInput): boolean {
  return (
    receipt.reviewKey === input.reviewKey &&
    receipt.writeKey === input.writeKey &&
    receipt.state === 'completed' &&
    validId(receipt.reviewId) &&
    (!input.update || receipt.reviewId === input.update.targetReviewId) &&
    validSha(receipt.headSha) &&
    receipt.headSha.toLowerCase() === input.headSha.toLowerCase() &&
    validOpaqueText(receipt.bodyDigest)
  );
}

/**
 * Decide what a caller may do for one recorded review write. All observations,
 * head facts and permission facts are caller supplied; this function does no I/O.
 */
export function planReviewRetry(input: ReviewRetryPlanInput): ReviewRetryPlan {
  if (
    !input ||
    typeof input.reviewKey !== 'string' ||
    input.reviewKey.trim().length === 0 ||
    !validKey(input.writeKey) ||
    !validSha(input.headSha) ||
    !validSha(input.currentHeadSha) ||
    typeof input.authorized !== 'boolean' ||
    !Number.isFinite(input.now) ||
    !input.observation ||
    input.observation.reviewKey !== input.reviewKey ||
    input.observation.writeKey !== input.writeKey
  )
    throw new Error('Invalid or mismatched review write binding');

  const update = input.update;
  if (
    update !== undefined &&
    (typeof update !== 'object' ||
      update === null ||
      !validId(update.targetReviewId) ||
      !validKey(update.previousWriteKey) ||
      update.previousWriteKey === input.writeKey)
  ) {
    throw new Error('A deliberate review update needs a distinct write key and existing review ID');
  }

  const observation = input.observation;
  if (observation.kind === 'completed') {
    if (!sameReceipt(observation.receipt, input))
      throw new Error('Mismatched review write receipt');
    return { action: 'return-receipt', receipt: observation.receipt, dispatch: false };
  }
  if (observation.kind === 'pending') return { action: 'reconcile', dispatch: false };
  if (observation.kind === 'accepted') {
    if (
      !validId(observation.reviewId) ||
      (update !== undefined && observation.reviewId !== update.targetReviewId) ||
      !validSha(observation.headSha) ||
      observation.headSha.toLowerCase() !== input.headSha.toLowerCase() ||
      !validOpaqueText(observation.bodyDigest)
    )
      throw new Error('Mismatched accepted review observation');
    return {
      action: 'return-receipt',
      receipt: {
        reviewKey: input.reviewKey,
        writeKey: input.writeKey,
        state: 'completed',
        reviewId: observation.reviewId,
        headSha: observation.headSha,
        bodyDigest: observation.bodyDigest,
      },
      dispatch: false,
    };
  }
  if (observation.kind === 'unknown')
    return { action: 'defer', dispatch: false, reason: 'uncertain' };
  if (observation.kind !== 'absent' || !Number.isFinite(observation.retryAfter))
    throw new Error('Invalid review reconciliation observation');
  if (input.currentHeadSha.toLowerCase() !== input.headSha.toLowerCase() || !input.authorized)
    throw new Error('Stale head or denied review publication authority');
  if (input.now < observation.retryAfter)
    return { action: 'defer', dispatch: false, reason: 'retry-after' };
  if (update)
    return {
      action: 'update',
      dispatch: true,
      reviewKey: input.reviewKey,
      writeKey: input.writeKey,
      targetReviewId: update.targetReviewId,
    };
  return { action: 'retry', dispatch: true, reviewKey: input.reviewKey, writeKey: input.writeKey };
}
