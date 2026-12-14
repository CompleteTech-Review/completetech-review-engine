import { selectEntitlementAt } from '@ctr/core';
import { describe, expect, it } from 'vitest';

import { FIXTURE_SCENARIOS, FIXTURE_TIMELINE } from '../src/fixtures/billing-scenarios.js';

describe('fictional trial entitlement scenario', () => {
  it('selects the fixture caps during the trial and none at or after its expiry', () => {
    const trial = FIXTURE_SCENARIOS.find((scenario) => scenario.key === 'trial');
    expect(trial).toBeDefined();
    if (!trial) throw new Error('Missing trial fixture');

    expect(trial.subscriptions).toHaveLength(1);
    const subscription = trial.subscriptions[0];
    expect(subscription?.status).toBe('trialing');
    expect(subscription?.effectiveTo).toBe(FIXTURE_TIMELINE.trialEnd);
    expect(subscription?.periodEnd).toBe(FIXTURE_TIMELINE.trialEnd);
    expect(trial.entitlements).toHaveLength(2);
    expect(
      trial.entitlements.every(
        (entitlement) =>
          entitlement.subscription === subscription?.key &&
          entitlement.effectiveFrom === subscription.effectiveFrom &&
          entitlement.effectiveTo === subscription.effectiveTo,
      ),
    ).toBe(true);

    const rows = trial.entitlements.map((entitlement) => ({
      tenantId: 'fictional-trial-tenant',
      key: entitlement.key,
      value: entitlement.value,
      effectiveFrom: Date.parse(entitlement.effectiveFrom),
      effectiveTo: entitlement.effectiveTo === null ? null : Date.parse(entitlement.effectiveTo),
    }));
    const expiry = Date.parse(FIXTURE_TIMELINE.trialEnd);
    for (const [key, cap] of [
      ['review_units_per_period', 50],
      ['repository_limit', 3],
    ] as const) {
      const select = (at: number) =>
        selectEntitlementAt(rows, 'fictional-trial-tenant', key, at)?.value;
      expect(select(Date.parse(FIXTURE_TIMELINE.asOf))).toBe(cap);
      expect(select(expiry - 1)).toBe(cap);
      expect(select(expiry)).toBeUndefined();
      expect(select(expiry + 1)).toBeUndefined();
    }
  });
});
