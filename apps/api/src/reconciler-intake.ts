import { SIGNATURE_256_HEADER, verifyWebhookSignatureKey } from './webhook-signature.js';

/** The atomic boundary for one planning reconciler GitHub App identity. */
export interface ReconcilerEnqueueOncePort {
  enqueueOnce(
    appIdentity: string,
    deliveryId: string,
    rawBody: Buffer,
  ): Promise<'enqueued' | 'duplicate'>;
}

export interface ReconcilerRetryLimits {
  /** Total enqueue attempts for this invocation, including the first attempt. */
  readonly maxAttempts: number;
}

export interface ReconcilerDeliveryInput {
  /** Dedicated reconciler key generations; review and Tech Writer keys are never added here. */
  readonly keys: readonly string[];
  readonly body: Buffer;
  readonly signature: unknown;
  readonly appIdentity: string;
  readonly deliveryId: string;
  readonly port: ReconcilerEnqueueOncePort;
  readonly limits: ReconcilerRetryLimits;
}

export type ReconcilerIntakeOutcome =
  | { readonly kind: 'rejected' }
  | { readonly kind: 'enqueued'; readonly attempts: number }
  | { readonly kind: 'duplicate'; readonly attempts: number }
  | { readonly kind: 'dead-letter'; readonly attempts: number };

/**
 * Verify the exact request bytes before passing them to the planning reconciler's
 * atomic enqueue-once port. This adapter does not register a route or persist state.
 */
export async function receiveReconcilerDelivery(
  input: ReconcilerDeliveryInput,
): Promise<ReconcilerIntakeOutcome> {
  if (
    !Buffer.isBuffer(input.body) ||
    input.keys.length === 0 ||
    input.appIdentity.length === 0 ||
    input.deliveryId.length === 0 ||
    !Number.isSafeInteger(input.limits.maxAttempts) ||
    input.limits.maxAttempts < 1 ||
    input.limits.maxAttempts > 16
  ) {
    throw new Error('Invalid reconciler intake input');
  }

  if (verifyWebhookSignatureKey(input.keys, input.body, input.signature) === undefined) {
    return { kind: 'rejected' };
  }

  for (let attempts = 1; attempts <= input.limits.maxAttempts; attempts += 1) {
    try {
      const result = await input.port.enqueueOnce(
        input.appIdentity,
        input.deliveryId,
        Buffer.from(input.body),
      );
      return result === 'enqueued'
        ? { kind: 'enqueued', attempts }
        : { kind: 'duplicate', attempts };
    } catch {
      if (attempts === input.limits.maxAttempts) {
        return { kind: 'dead-letter', attempts };
      }
    }
  }

  return { kind: 'dead-letter', attempts: input.limits.maxAttempts };
}

/** Header name shared with the existing raw-byte webhook verifier. */
export const RECONCILER_SIGNATURE_HEADER = SIGNATURE_256_HEADER;
