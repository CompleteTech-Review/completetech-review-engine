import { calculatePaymentGrace, type PaymentGraceResult } from './payment-grace-window.js';

/** Stable data persisted by the verified failure episode detector. */
export interface PaymentGraceEpisode {
  readonly billingAccountId: string;
  readonly episodeId: string;
  readonly failedAt: number;
  /** Duration snapshot selected when this episode was opened. */
  readonly graceDurationMs: number;
  readonly recovery: { readonly observedAt: number } | null;
}

/** Minimal reference for a separately authorized delivery worker. */
export interface GraceNotificationIntent {
  readonly kind: 'billing-owner-payment-failed';
  readonly key: string;
  readonly billingAccountId: string;
  readonly episodeId: string;
}

/** Every method operates on the same transaction and its scoped episode. */
export interface GraceNotificationTransaction {
  readEpisode(billingAccountId: string, episodeId: string): Promise<PaymentGraceEpisode | null>;
  listNotificationKeys(billingAccountId: string, episodeId: string): Promise<readonly string[]>;
  /** Insert only if absent; the key must have a transactionally enforced unique constraint. */
  enqueue(intent: GraceNotificationIntent): Promise<boolean>;
}

/** Implementations must commit or roll back all callback writes atomically. */
export interface PaymentGraceOutbox {
  transaction<T>(work: (tx: GraceNotificationTransaction) => Promise<T>): Promise<T>;
}

export interface EvaluatePaymentGraceInput {
  readonly billingAccountId: string;
  readonly episodeId: string;
  readonly priorAccess: 'full' | 'read-only' | 'none';
  readonly now: number;
}

export interface PaymentGraceEvaluation extends PaymentGraceResult {
  /** True only for the evaluator that inserted the durable intent. */
  readonly notificationEnqueued: boolean;
}

/** Rechecks the verified episode and deduplication keys inside the queue transaction. */
export function evaluatePaymentGraceWithOutbox(
  outbox: PaymentGraceOutbox,
  input: EvaluatePaymentGraceInput,
): Promise<PaymentGraceEvaluation> {
  return outbox.transaction(async (tx) => {
    const episode = await tx.readEpisode(input.billingAccountId, input.episodeId);
    if (
      episode === null ||
      episode.billingAccountId !== input.billingAccountId ||
      episode.episodeId !== input.episodeId
    ) {
      throw new Error('Verified payment failure episode not found');
    }

    const notifiedKeys = await tx.listNotificationKeys(input.billingAccountId, input.episodeId);
    const decision = calculatePaymentGrace({
      billingAccountId: episode.billingAccountId,
      failure: { episodeId: episode.episodeId, failedAt: episode.failedAt },
      graceDurationMs: episode.graceDurationMs,
      priorAccess: input.priorAccess,
      now: input.now,
      recovery: episode.recovery,
      notifiedKeys,
    });
    const notificationEnqueued = decision.notification
      ? await tx.enqueue({
          kind: decision.notification.kind,
          key: decision.notification.key,
          billingAccountId: episode.billingAccountId,
          episodeId: episode.episodeId,
        })
      : false;

    return { ...decision, notificationEnqueued };
  });
}
