/** All instants and the caller-selected duration are integer epoch milliseconds. */
export interface PaymentGraceInput {
  readonly billingAccountId: string;
  /** A stable identity and original time supplied by a verified failure episode. */
  readonly failure: { readonly episodeId: string; readonly failedAt: number };
  readonly graceDurationMs: number;
  readonly priorAccess: 'full' | 'read-only' | 'none';
  readonly now: number;
  /** A separately verified recovery observation, if one exists. */
  readonly recovery: { readonly observedAt: number } | null;
  /** Keys already durably recorded by the caller for this notification kind. */
  readonly notifiedKeys: readonly string[];
}

export interface PaymentGraceResult {
  readonly status: 'grace' | 'expired' | 'recovered';
  readonly access: PaymentGraceInput['priorAccess'];
  readonly history: 'read-only';
  readonly expiresAt: number;
  readonly notification: {
    readonly kind: 'billing-owner-payment-failed';
    readonly key: string;
  } | null;
}

/** Pure preview; verification, durable deduplication, enforcement and delivery are caller duties. */
export function calculatePaymentGrace(input: PaymentGraceInput): PaymentGraceResult {
  const { billingAccountId, failure, graceDurationMs, priorAccess, now, recovery, notifiedKeys } =
    input;
  if (
    typeof billingAccountId !== 'string' ||
    !billingAccountId.trim() ||
    !failure ||
    typeof failure.episodeId !== 'string' ||
    !failure.episodeId.trim() ||
    !Number.isSafeInteger(failure.failedAt) ||
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(graceDurationMs) ||
    graceDurationMs < 0 ||
    now < failure.failedAt ||
    !['full', 'read-only', 'none'].includes(priorAccess) ||
    !Array.isArray(notifiedKeys) ||
    !notifiedKeys.every((key) => typeof key === 'string')
  )
    throw new Error('Invalid payment grace input');
  const expiresAt = failure.failedAt + graceDurationMs;
  if (!Number.isSafeInteger(expiresAt)) throw new Error('Invalid payment grace expiry');
  if (
    recovery !== null &&
    (!recovery ||
      !Number.isSafeInteger(recovery.observedAt) ||
      recovery.observedAt <= failure.failedAt ||
      recovery.observedAt > now)
  ) {
    throw new Error('Invalid recovery observation');
  }
  const status = recovery !== null ? 'recovered' : now < expiresAt ? 'grace' : 'expired';
  const key = JSON.stringify([billingAccountId, failure.episodeId]);
  return {
    status,
    access: status === 'expired' && priorAccess === 'full' ? 'read-only' : priorAccess,
    history: 'read-only',
    expiresAt,
    notification:
      status === 'recovered' || notifiedKeys.includes(key)
        ? null
        : { kind: 'billing-owner-payment-failed', key },
  };
}
