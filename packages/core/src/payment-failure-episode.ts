import {
  calculatePaymentGrace,
  type PaymentGraceInput,
  type PaymentGraceResult,
} from './payment-grace-window.js';

export interface PaymentFailureEpisodeRecord {
  readonly billingAccountId: string;
  readonly episodeId: string;
  readonly failedAt: number;
  readonly priorAccess: PaymentGraceInput['priorAccess'];
  readonly recoveryObservedAt: number | null;
  readonly access: PaymentGraceResult['access'];
  readonly history: 'read-only';
  readonly status: PaymentGraceResult['status'];
  readonly notificationQueued: boolean;
  readonly notification: PaymentGraceResult['notification'];
  readonly expiresAt: number;
}

/** Implementations must commit the callback's returned record atomically per key. */
export interface PaymentFailureEpisodeStore {
  transact(
    key: string,
    update: (current: PaymentFailureEpisodeRecord | null) => PaymentFailureEpisodeRecord,
  ): Promise<PaymentFailureEpisodeRecord>;
}

/** Local store useful to callers that need in-process durability for a running service. */
export class InMemoryPaymentFailureEpisodeStore implements PaymentFailureEpisodeStore {
  readonly #records = new Map<string, PaymentFailureEpisodeRecord>();
  readonly #locks = new Map<string, Promise<void>>();

  async transact(
    key: string,
    update: (current: PaymentFailureEpisodeRecord | null) => PaymentFailureEpisodeRecord,
  ): Promise<PaymentFailureEpisodeRecord> {
    const previous = this.#locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const lock = new Promise<void>((resolve) => (release = resolve));
    const queued = previous.then(() => lock);
    this.#locks.set(key, queued);
    await previous;
    try {
      const next = update(this.#records.get(key) ?? null);
      this.#records.set(key, next);
      return next;
    } finally {
      release();
      if (this.#locks.get(key) === queued) this.#locks.delete(key);
    }
  }

  get(key: string): PaymentFailureEpisodeRecord | null {
    return this.#records.get(key) ?? null;
  }
}

export interface PaymentFailureEpisodeInput {
  readonly billingAccountId: string;
  readonly failure: PaymentGraceInput['failure'];
  readonly graceDurationMs: number;
  readonly priorAccess: PaymentGraceInput['priorAccess'];
  readonly now: number;
  readonly recovery: PaymentGraceInput['recovery'];
}

/** Atomically retains episode facts, resulting access, and its single notification intent. */
export async function observePaymentFailureEpisode(
  input: PaymentFailureEpisodeInput,
  store: PaymentFailureEpisodeStore,
): Promise<PaymentFailureEpisodeRecord> {
  const key = JSON.stringify([input.billingAccountId, input.failure.episodeId]);
  return store.transact(key, (current) => {
    const failedAt = current?.failedAt ?? input.failure.failedAt;
    const priorAccess = current?.priorAccess ?? input.priorAccess;
    const recoveryObservedAt = current?.recoveryObservedAt ?? input.recovery?.observedAt ?? null;
    const calculation = calculatePaymentGrace({
      ...input,
      failure: { episodeId: input.failure.episodeId, failedAt },
      priorAccess,
      recovery: recoveryObservedAt === null ? null : { observedAt: recoveryObservedAt },
      notifiedKeys: current?.notificationQueued ? [key] : [],
    });
    const notificationQueued =
      current?.notificationQueued === true || calculation.notification !== null;
    return {
      billingAccountId: input.billingAccountId,
      episodeId: input.failure.episodeId,
      failedAt,
      priorAccess,
      recoveryObservedAt,
      access: calculation.access,
      history: calculation.history,
      status: calculation.status,
      notificationQueued,
      notification: current?.notificationQueued ? null : calculation.notification,
      expiresAt: calculation.expiresAt,
    };
  });
}
