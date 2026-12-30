import { describe, expect, it } from 'vitest';

import { selectEntitlementAt, type EntitlementInterval } from '../src/index.js';
import { calculateTrialCapacityWindow } from '../src/trial-capacity-window.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const startedAt = Date.UTC(2026, 0, 1);
const naturalEndAt = startedAt + 14 * DAY_MS;
const cancelledAt = startedAt + 5 * DAY_MS;

const customerId = 'customer-a';
const productId = 'product-a';
const trialKey = `${productId}:trial`;
const paidKey = `${productId}:paid`;

const cancelledTrial = {
  customerId,
  productId,
  installationId: 'install-1',
  startedAt,
  cancelledAt,
  convertedAt: null,
} as const;

const verifiedHistory = {
  complete: true,
  verified: true,
  trials: [cancelledTrial],
} as const;

const trialInterval: EntitlementInterval<string> = {
  tenantId: customerId,
  key: trialKey,
  effectiveFrom: startedAt,
  effectiveTo: cancelledAt,
  value: 'trial',
};

const evaluateSnapshot = (
  at: number,
  options?: {
    customer?: string;
    product?: string;
    installation?: string;
    history?:
      | {
          complete: boolean;
          verified: boolean;
          trials: readonly (typeof cancelledTrial)[];
        }
      | null
      | undefined;
    intervals?: readonly EntitlementInterval<string>[];
    key?: string;
  },
) => {
  const tenant = options?.customer ?? customerId;
  const product = options?.product ?? productId;
  const key = options?.key ?? `${product}:trial`;
  const history = options && 'history' in options ? options.history : verifiedHistory;

  return {
    capacity: calculateTrialCapacityWindow({
      customerId: tenant,
      productId: product,
      installationId: options?.installation ?? 'install-1',
      history,
      planCap: 10,
      usage: 3,
      now: at,
    }),
    entitlement: selectEntitlementAt(options?.intervals ?? [trialInterval], tenant, key, at),
  };
};

describe('trial cancellation boundary', () => {
  it('drops trial capacity to zero and ends the trial interval at the exact cancellation instant', () => {
    const before = evaluateSnapshot(cancelledAt - 1);
    expect(before.capacity).toEqual({
      status: 'active',
      eligible: false,
      remaining: 7,
      endsAt: cancelledAt,
    });
    expect(before.entitlement).toEqual(trialInterval);

    const atCancellation = evaluateSnapshot(cancelledAt);
    expect(atCancellation.capacity).toEqual({
      status: 'cancelled',
      eligible: false,
      remaining: 0,
      endsAt: cancelledAt,
    });
    expect(atCancellation.entitlement).toBeUndefined();
  });

  it('keeps the cancelled observation after reinstall and past the natural 14-day expiry', () => {
    for (const at of [
      cancelledAt,
      cancelledAt + DAY_MS,
      naturalEndAt - 1,
      naturalEndAt,
      naturalEndAt + DAY_MS,
    ]) {
      for (const installation of ['install-1', 'install-2']) {
        const snapshot = evaluateSnapshot(at, { installation });
        expect(snapshot.capacity).toEqual({
          status: 'cancelled',
          eligible: false,
          remaining: 0,
          endsAt: cancelledAt,
        });
        expect(snapshot.entitlement).toBeUndefined();
      }
    }
  });

  it('isolates trial eligibility and entitlement selection for another customer or product', () => {
    const otherCustomerInterval: EntitlementInterval<string> = {
      tenantId: 'customer-b',
      key: trialKey,
      effectiveFrom: startedAt,
      effectiveTo: naturalEndAt,
      value: 'trial',
    };
    const otherProductInterval: EntitlementInterval<string> = {
      tenantId: customerId,
      key: 'product-b:trial',
      effectiveFrom: startedAt,
      effectiveTo: naturalEndAt,
      value: 'trial',
    };
    const intervals = [trialInterval, otherCustomerInterval, otherProductInterval];

    const original = evaluateSnapshot(cancelledAt, { intervals });
    expect(original.capacity.status).toBe('cancelled');
    expect(original.capacity.remaining).toBe(0);
    expect(original.entitlement).toBeUndefined();

    const otherCustomer = evaluateSnapshot(cancelledAt, {
      customer: 'customer-b',
      intervals,
    });
    expect(otherCustomer.capacity).toEqual({
      status: 'eligible',
      eligible: true,
      remaining: 0,
      endsAt: null,
    });
    expect(otherCustomer.entitlement).toEqual(otherCustomerInterval);

    const otherProduct = evaluateSnapshot(cancelledAt, {
      product: 'product-b',
      intervals,
    });
    expect(otherProduct.capacity).toEqual({
      status: 'eligible',
      eligible: true,
      remaining: 0,
      endsAt: null,
    });
    expect(otherProduct.entitlement).toEqual(otherProductInterval);
  });

  it('never grants another trial when history is missing, incomplete, or unverified', () => {
    for (const history of [
      null,
      undefined,
      { complete: false, verified: true, trials: [] },
      { complete: true, verified: false, trials: [] },
      { complete: false, verified: true, trials: [cancelledTrial] },
    ]) {
      for (const at of [cancelledAt - 1, cancelledAt, naturalEndAt]) {
        const snapshot = evaluateSnapshot(at, { installation: 'install-2', history });
        expect(snapshot.capacity).toEqual({
          status: 'history_unavailable',
          eligible: false,
          remaining: 0,
          endsAt: null,
        });
      }
      expect(
        selectEntitlementAt([trialInterval], customerId, trialKey, cancelledAt),
      ).toBeUndefined();
    }
  });

  it('distinguishes an independently supplied paid interval from cancelled trial capacity', () => {
    const paidInterval: EntitlementInterval<string> = {
      tenantId: customerId,
      key: paidKey,
      effectiveFrom: cancelledAt,
      effectiveTo: null,
      value: 'paid',
    };
    const intervals = [trialInterval, paidInterval];

    const before = evaluateSnapshot(cancelledAt - 1, { intervals });
    expect(before.capacity.remaining).toBe(7);
    expect(before.entitlement).toEqual(trialInterval);
    expect(selectEntitlementAt(intervals, customerId, paidKey, cancelledAt - 1)).toBeUndefined();

    for (const at of [cancelledAt, naturalEndAt + DAY_MS]) {
      const after = evaluateSnapshot(at, { installation: 'install-2', intervals });
      expect(after.capacity).toEqual({
        status: 'cancelled',
        eligible: false,
        remaining: 0,
        endsAt: cancelledAt,
      });
      expect(after.entitlement).toBeUndefined();
      expect(selectEntitlementAt(intervals, customerId, paidKey, at)).toEqual(paidInterval);
    }
  });
});
