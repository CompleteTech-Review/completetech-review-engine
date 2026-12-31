import { describe, expect, it, vi } from 'vitest';
import type { App, Delivery } from '@ctr/github-app';
import { sweepDeliveries, type DeliveryHistory } from '../src/delivery-sweep.js';
import type { ConfirmedDeliveryAttempt } from '../src/delivery-redrive-policy.js';

const maxSafe = Number.MAX_SAFE_INTEGER;
const delivery = (id: number): Delivery => ({
  id,
  statusCode: 500,
  deliveredAt: '2026-01-01T00:00:00Z',
  redelivery: false,
});

function historyWithFailures(count: number, latestFailureAt: number): DeliveryHistory {
  const attempts: ConfirmedDeliveryAttempt[] = Array.from({ length: count }, (_, index) => ({
    attemptId: `attempt-${index + 1}`,
    completedAt: index === count - 1 ? latestFailureAt : latestFailureAt - count + index,
    outcome: 'failed',
  }));
  // Deliberately scramble and replay records; confirmed identities, not rows, are counted.
  return { attempts: [...attempts].reverse().concat(attempts[0]!), unresolvedRequestIds: [] };
}

function exactCappedDelay(base: number, cap: number, failures: number): number {
  let delay = BigInt(base);
  const limit = BigInt(cap);
  for (let count = 1; count < failures && delay < limit; count++) {
    delay = delay * 2n > limit ? limit : delay * 2n;
  }
  return Number(delay);
}

function makeSweep(
  now: number,
  readHistory: (app: App, id: number) => Promise<DeliveryHistory | null>,
  ids: number[] = [42],
) {
  const list = vi.fn(async () => ids.map(delivery));
  const sink = { record: vi.fn(async () => {}) };
  const claimAndRedrive = vi.fn(async () => 'accepted' as const);
  const notifyAlert = vi.fn();
  const run = () =>
    sweepDeliveries({
      list,
      sink,
      readHistory,
      claimAndRedrive,
      notifyAlert,
      now,
      baseDelayMs: 137,
      maxDelayMs: 997,
    });
  return { run, claimAndRedrive, notifyAlert };
}

describe('delivery sweep backoff cross-check', () => {
  it('checks every generated history just before and at due time for both apps', async () => {
    const base = 137;
    const cap = 997; // Not a power of two times the base.
    let checks = 0;
    for (let failures = 1; failures <= 18; failures++) {
      const latestFailureAt = 700_000 + failures * 2_000;
      const delay = exactCappedDelay(base, cap, failures);
      const dueAt = latestFailureAt + delay;
      for (const now of [dueAt - 1, dueAt]) {
        const sweep = makeSweep(now, async () => historyWithFailures(failures, latestFailureAt));
        const totals = await sweep.run();
        const due = now === dueAt;
        expect(totals, `failure count ${failures}, now ${now}`).toEqual({
          observedFailures: 2,
          acceptedRequests: due ? 2 : 0,
          alertConditions: failures >= 3 ? 2 : 0,
          unavailableWork: 0,
        });
        expect(sweep.claimAndRedrive.mock.calls).toEqual(
          due
            ? [
                ['review', 42],
                ['planner', 42],
              ]
            : [],
        );
        expect(sweep.notifyAlert.mock.calls).toEqual(
          failures >= 3
            ? [
                [{ app: 'review', deliveryId: 42, failureCount: failures }],
                [{ app: 'planner', deliveryId: 42, failureCount: failures }],
              ]
            : [],
        );
        checks++;
      }
    }
    expect(checks).toBe(36);
  });

  it('counts identical delivery numbers separately by app and blocks unresolved history', async () => {
    const sweep = makeSweep(1_000_000, async (app) =>
      app === 'review'
        ? historyWithFailures(3, 900_000)
        : { ...historyWithFailures(4, 900_000), unresolvedRequestIds: ['pending'] },
    );
    expect(await sweep.run()).toEqual({
      observedFailures: 2,
      acceptedRequests: 1,
      alertConditions: 2,
      unavailableWork: 1,
    });
    expect(sweep.claimAndRedrive.mock.calls).toEqual([['review', 42]]);
    expect(sweep.notifyAlert.mock.calls).toEqual([
      [{ app: 'review', deliveryId: 42, failureCount: 3 }],
      [{ app: 'planner', deliveryId: 42, failureCount: 4 }],
    ]);
  });

  it('accepts a due time at the safe integer boundary and fails closed on overflow', async () => {
    const boundary = makeSweep(maxSafe, async () => historyWithFailures(1, maxSafe - 137));
    expect(await boundary.run()).toEqual({
      observedFailures: 2,
      acceptedRequests: 2,
      alertConditions: 0,
      unavailableWork: 0,
    });

    const overflow = makeSweep(maxSafe, async () => historyWithFailures(1, maxSafe - 100));
    expect(await overflow.run()).toEqual({
      observedFailures: 2,
      acceptedRequests: 0,
      alertConditions: 0,
      unavailableWork: 2,
    });
    expect(overflow.claimAndRedrive).not.toHaveBeenCalled();
    expect(overflow.notifyAlert).not.toHaveBeenCalled();
  });
});
