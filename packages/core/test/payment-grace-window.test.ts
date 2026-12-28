import { describe, expect, it } from 'vitest';
import { calculatePaymentGrace, type PaymentGraceInput } from '../src/payment-grace-window.js';

const input: PaymentGraceInput = {
  billingAccountId: 'account-a',
  failure: { episodeId: 'failure-a', failedAt: 1000 },
  graceDurationMs: 100,
  priorAccess: 'full',
  now: 1000,
  recovery: null,
  notifiedKeys: [],
};

describe('payment failure grace calculation', () => {
  it('keeps prior access before expiry and makes history read-only at expiry', () => {
    expect(calculatePaymentGrace({ ...input, now: 1099 })).toMatchObject({
      status: 'grace',
      access: 'full',
      history: 'read-only',
      expiresAt: 1100,
    });
    expect(calculatePaymentGrace({ ...input, now: 1100 })).toMatchObject({
      status: 'expired',
      access: 'read-only',
      history: 'read-only',
      expiresAt: 1100,
    });
    expect(calculatePaymentGrace({ ...input, graceDurationMs: 0 })).toMatchObject({
      status: 'expired',
      access: 'read-only',
      expiresAt: 1000,
    });
  });

  it('does not grant previously unavailable access during grace or expiry', () => {
    for (const priorAccess of ['read-only', 'none'] as const) {
      for (const now of [1000, 1100]) {
        expect(calculatePaymentGrace({ ...input, priorAccess, now }).access).toBe(priorAccess);
      }
    }
  });

  it('anchors replays to the failure and deduplicates notices by account and episode', () => {
    const first = calculatePaymentGrace(input);
    expect(first.notification).toEqual({
      kind: 'billing-owner-payment-failed',
      key: JSON.stringify(['account-a', 'failure-a']),
    });
    const replay = calculatePaymentGrace({
      ...input,
      now: 1200,
      notifiedKeys: [first.notification!.key],
    });
    expect(replay).toMatchObject({ status: 'expired', expiresAt: 1100, notification: null });
    expect(
      calculatePaymentGrace({
        ...input,
        billingAccountId: 'account-b',
        notifiedKeys: [first.notification!.key],
      }).notification,
    ).not.toBeNull();
    expect(
      calculatePaymentGrace({
        ...input,
        failure: { ...input.failure, episodeId: 'failure-b' },
        notifiedKeys: [first.notification!.key],
      }).notification,
    ).not.toBeNull();
  });

  it('only recognizes a later verified recovery observation and leaves access unchanged', () => {
    expect(
      calculatePaymentGrace({
        ...input,
        now: 1200,
        priorAccess: 'read-only',
        recovery: { observedAt: 1150 },
      }),
    ).toMatchObject({
      status: 'recovered',
      access: 'read-only',
      history: 'read-only',
      notification: null,
    });
    expect(() =>
      calculatePaymentGrace({ ...input, now: 1200, recovery: { observedAt: 1000 } }),
    ).toThrow();
    expect(() =>
      calculatePaymentGrace({ ...input, now: 1200, recovery: { observedAt: 1201 } }),
    ).toThrow();
  });

  it('rejects invalid instants, duration, overflow, future failures and malformed identities', () => {
    for (const value of [NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => calculatePaymentGrace({ ...input, now: value })).toThrow();
      expect(() =>
        calculatePaymentGrace({ ...input, failure: { ...input.failure, failedAt: value } }),
      ).toThrow();
      expect(() => calculatePaymentGrace({ ...input, recovery: { observedAt: value } })).toThrow();
      expect(() => calculatePaymentGrace({ ...input, graceDurationMs: value })).toThrow();
    }
    expect(() => calculatePaymentGrace({ ...input, graceDurationMs: -1 })).toThrow();
    expect(() =>
      calculatePaymentGrace({
        ...input,
        failure: { ...input.failure, failedAt: Number.MAX_SAFE_INTEGER },
        now: Number.MAX_SAFE_INTEGER,
      }),
    ).toThrow();
    expect(() => calculatePaymentGrace({ ...input, now: 999 })).toThrow();
    expect(() => calculatePaymentGrace({ ...input, billingAccountId: '' })).toThrow();
    expect(() =>
      calculatePaymentGrace({ ...input, failure: { ...input.failure, episodeId: '' } }),
    ).toThrow();
  });
});
