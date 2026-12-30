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

const validId = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const validSha = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{40}$/i.test(value);
const validKey = (value: unknown): value is string =>
  typeof value === 'string' && PersistedIdempotencyKeySchema.safeParse(value).success;
const validOpaqueText = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;
const validFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

function sameCapturedReceipt(
  receipt: ReviewWriteReceipt,
  reviewKey: string,
  writeKey: string,
  normalizedHeadSha: string,
  targetReviewId: number | undefined,
): boolean {
  return (
    receipt.reviewKey === reviewKey &&
    receipt.writeKey === writeKey &&
    receipt.state === 'completed' &&
    validId(receipt.reviewId) &&
    (targetReviewId === undefined || receipt.reviewId === targetReviewId) &&
    validSha(receipt.headSha) &&
    receipt.headSha.toLowerCase() === normalizedHeadSha &&
    validOpaqueText(receipt.bodyDigest)
  );
}

/**
 * Decide what a caller may do for one recorded review write. All observations,
 * head facts and permission facts are caller supplied; this function does no I/O.
 */
export function planReviewRetry(input: ReviewRetryPlanInput): ReviewRetryPlan {
  if (!input || typeof input !== 'object')
    throw new Error('Invalid or mismatched review write binding');

  const reviewKey = input.reviewKey;
  const writeKey = input.writeKey;
  const headSha = input.headSha;
  const currentHeadSha = input.currentHeadSha;
  const authorized = input.authorized;
  const now = input.now;
  const rawObservation = input.observation;
  const rawUpdate = input.update;

  if (
    !validOpaqueText(reviewKey) ||
    !validKey(writeKey) ||
    !validSha(headSha) ||
    !validSha(currentHeadSha) ||
    typeof authorized !== 'boolean' ||
    !validFiniteNumber(now) ||
    !rawObservation ||
    typeof rawObservation !== 'object'
  )
    throw new Error('Invalid or mismatched review write binding');

  const observationReviewKey = rawObservation.reviewKey;
  const observationWriteKey = rawObservation.writeKey;
  const observationKind = rawObservation.kind;

  if (observationReviewKey !== reviewKey || observationWriteKey !== writeKey)
    throw new Error('Invalid or mismatched review write binding');

  let targetReviewId: number | undefined;
  if (rawUpdate !== undefined) {
    if (typeof rawUpdate !== 'object' || rawUpdate === null) {
      throw new Error(
        'A deliberate review update needs a distinct write key and existing review ID',
      );
    }
    const capturedTargetReviewId = rawUpdate.targetReviewId;
    const previousWriteKey = rawUpdate.previousWriteKey;
    if (
      !validId(capturedTargetReviewId) ||
      !validKey(previousWriteKey) ||
      previousWriteKey === writeKey
    ) {
      throw new Error(
        'A deliberate review update needs a distinct write key and existing review ID',
      );
    }
    targetReviewId = capturedTargetReviewId;
  }

  const normalizedHeadSha = headSha.toLowerCase();

  if (observationKind === 'completed') {
    const rawReceipt = rawObservation.receipt;
    if (!rawReceipt || typeof rawReceipt !== 'object')
      throw new Error('Mismatched review write receipt');
    const receipt: ReviewWriteReceipt = {
      reviewKey: rawReceipt.reviewKey,
      writeKey: rawReceipt.writeKey,
      state: rawReceipt.state,
      reviewId: rawReceipt.reviewId,
      headSha: rawReceipt.headSha,
      bodyDigest: rawReceipt.bodyDigest,
    };
    if (!sameCapturedReceipt(receipt, reviewKey, writeKey, normalizedHeadSha, targetReviewId))
      throw new Error('Mismatched review write receipt');
    return { action: 'return-receipt', receipt, dispatch: false };
  }
  if (observationKind === 'pending') return { action: 'reconcile', dispatch: false };
  if (observationKind === 'accepted') {
    const reviewId = rawObservation.reviewId;
    const acceptedHeadSha = rawObservation.headSha;
    const bodyDigest = rawObservation.bodyDigest;
    if (
      !validId(reviewId) ||
      (targetReviewId !== undefined && reviewId !== targetReviewId) ||
      !validSha(acceptedHeadSha) ||
      acceptedHeadSha.toLowerCase() !== normalizedHeadSha ||
      !validOpaqueText(bodyDigest)
    )
      throw new Error('Mismatched accepted review observation');
    return {
      action: 'return-receipt',
      receipt: {
        reviewKey,
        writeKey,
        state: 'completed',
        reviewId,
        headSha: acceptedHeadSha,
        bodyDigest,
      },
      dispatch: false,
    };
  }
  if (observationKind === 'unknown')
    return { action: 'defer', dispatch: false, reason: 'uncertain' };
  if (observationKind !== 'absent') throw new Error('Invalid review reconciliation observation');
  const retryAfter = rawObservation.retryAfter;
  if (!validFiniteNumber(retryAfter)) throw new Error('Invalid review reconciliation observation');
  if (currentHeadSha.toLowerCase() !== normalizedHeadSha || !authorized)
    throw new Error('Stale head or denied review publication authority');
  if (now < retryAfter) return { action: 'defer', dispatch: false, reason: 'retry-after' };
  if (targetReviewId !== undefined)
    return {
      action: 'update',
      dispatch: true,
      reviewKey,
      writeKey,
      targetReviewId,
    };
  return { action: 'retry', dispatch: true, reviewKey, writeKey };
}
