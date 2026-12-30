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
  const keys = [...input.keys];
  const body = Buffer.isBuffer(input.body) ? Buffer.from(input.body) : input.body;
  const signature = input.signature;
  const appIdentity = input.appIdentity;
  const deliveryId = input.deliveryId;
  const port = input.port;
  const maxAttempts = input.limits.maxAttempts;

  if (
    !Buffer.isBuffer(body) ||
    keys.length === 0 ||
    appIdentity.length === 0 ||
    deliveryId.length === 0 ||
    !Number.isSafeInteger(maxAttempts) ||
    maxAttempts < 1 ||
    maxAttempts > 16
  ) {
    throw new Error('Invalid reconciler intake input');
  }

  if (verifyWebhookSignatureKey(keys, body, signature) === undefined) {
    return { kind: 'rejected' };
  }

  for (let attempts = 1; attempts <= maxAttempts; attempts += 1) {
    try {
      const result = await port.enqueueOnce(appIdentity, deliveryId, Buffer.from(body));
      if (result === 'enqueued') return { kind: 'enqueued', attempts };
      if (result === 'duplicate') return { kind: 'duplicate', attempts };
      throw new Error('Invalid reconciler enqueue acknowledgment');
    } catch {
      if (attempts === maxAttempts) {
        return { kind: 'dead-letter', attempts };
      }
    }
  }

  return { kind: 'dead-letter', attempts: maxAttempts };
}

/** Header name shared with the existing raw-byte webhook verifier. */
export const RECONCILER_SIGNATURE_HEADER = SIGNATURE_256_HEADER;
