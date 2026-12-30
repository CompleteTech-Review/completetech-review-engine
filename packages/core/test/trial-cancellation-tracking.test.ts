import { describe, expect, it } from 'vitest';

import { calculateTrialCancellationTracking } from '../src/trial-cancellation-tracking.js';

const DAY = 24 * 60 * 60 * 1000;
const startedAt = Date.UTC(2026, 0, 1);
const cancelledAt = startedAt + 5 * DAY;
const customerId = 'customer-a';
const productId = 'product-a';
const trial = {
  customerId,
  productId,
  installationId: 'install-original',
  startedAt,
  cancelledAt,
  convertedAt: null,
};
const history = { complete: true, verified: true, trials: [trial] };
const base = {
  customerId,
  productId,
  installationId: 'install-original',
  history,
  requiredStores: ['evidence', 'primary'],
  completedStores: [] as Array<{
    customerId: string;
    productId: string;
    trialStartedAt: number;
    cancelledAt: number;
    storeId: string;
    completedAt: number;
  }>,
  unresolvedHolds: [] as string[],
  now: cancelledAt,
};
const evidence = (storeId: string) => ({
  customerId,
  productId,
  trialStartedAt: startedAt,
  cancelledAt,
  storeId,
  completedAt: cancelledAt + DAY,
});

describe('trial cancellation tracking', () => {
  it('removes trial capacity immediately and fixes the 30-day deadline on the cancellation', () => {
    const result = calculateTrialCancellationTracking(base);
    expect(result.trialCapacity).toEqual({
      status: 'cancelled',
      eligible: false,
      remaining: 0,
      endsAt: cancelledAt,
    });
    expect(result.deadlineAt).toBe(cancelledAt + 30 * DAY);
    expect(result.status).toBe('incomplete');
  });

  it('keeps the original identity and deadline on retry after reinstall', () => {
    const original = calculateTrialCancellationTracking(base);
    const retried = calculateTrialCancellationTracking({
      ...base,
      installationId: 'install-after-reinstall',
      now: cancelledAt + 3 * DAY,
    });
    expect(retried.trialIdentity).toEqual(original.trialIdentity);
    expect(retried.deadlineAt).toBe(original.deadlineAt);
    expect(retried.trialCapacity.remaining).toBe(0);
  });

  it('does not count evidence belonging to another customer', () => {
    const result = calculateTrialCancellationTracking({
      ...base,
      completedStores: [evidence('primary'), { ...evidence('evidence'), customerId: 'customer-b' }],
      now: cancelledAt + 31 * DAY,
    });
    expect(result.status).toBe('overdue');
    expect(result.missingStores).toEqual(['evidence']);
    expect(result.completionRecord).toBeNull();
  });

  it('reports missing stores and overdue work without deletion instructions', () => {
    const result = calculateTrialCancellationTracking({
      ...base,
      completedStores: [evidence('primary')],
      now: cancelledAt + 30 * DAY,
    });
    expect(result.status).toBe('overdue');
    expect(result.overdue).toBe(true);
    expect(result.missingStores).toEqual(['evidence']);
    expect(result.completionRecord).toBeNull();
  });

  it('keeps unresolved holds open even when all stores supplied completion evidence', () => {
    const result = calculateTrialCancellationTracking({
      ...base,
      completedStores: [evidence('primary'), evidence('evidence')],
      unresolvedHolds: ['legal-review'],
    });
    expect(result.status).toBe('incomplete');
    expect(result.unresolvedHolds).toEqual(['legal-review']);
    expect(result.completionRecord).toBeNull();
  });

  it('produces one stable completion record when a store completion is redelivered', () => {
    const once = calculateTrialCancellationTracking({
      ...base,
      completedStores: [evidence('primary'), evidence('evidence')],
      now: cancelledAt + DAY,
    });
    const redelivered = calculateTrialCancellationTracking({
      ...base,
      installationId: 'install-after-reinstall',
      completedStores: [
        evidence('primary'),
        evidence('evidence'),
        { ...evidence('primary'), completedAt: cancelledAt + 2 * DAY },
      ],
      now: cancelledAt + 2 * DAY,
    });
    expect(once.status).toBe('complete');
    expect(redelivered.completionRecord).toEqual(once.completionRecord);
    expect(redelivered.completionRecord?.stores).toEqual(['evidence', 'primary']);
  });
});
