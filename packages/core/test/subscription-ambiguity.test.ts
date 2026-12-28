import { describe, expect, it } from 'vitest';
import type { BillingClaim, OwnershipDecision, SubscriptionScope } from '../src/index.js';
import { assessSubscriptionOwnership } from '../src/subscription-ambiguity.js';

const claim: BillingClaim = {
  channel: 'stripe',
  subscriptionId: 'sub-1',
  payerId: 'payer-a',
  accountId: 'account-a',
  tenantId: 'tenant-a',
};
const scope: SubscriptionScope = {
  channel: 'stripe',
  subscriptionId: 'sub-1',
  tenantId: 'tenant-a',
};
const assess = (claims: readonly BillingClaim[], complete = true): OwnershipDecision =>
  assessSubscriptionOwnership({ scope, claims, complete });

describe('subscription ownership assessment', () => {
  it('quarantines both tenant views of conflicting ownership without leaking details', () => {
    const other = {
      ...claim,
      tenantId: 'tenant-b',
      payerId: 'secret-payer',
      accountId: 'secret-account',
    };
    const expected = { status: 'quarantine', reason: 'conflicting_claims', reconcile: true };
    expect(assess([claim, other])).toEqual(expected);
    expect(
      assessSubscriptionOwnership({
        scope: { ...scope, tenantId: 'tenant-b' },
        claims: [claim, other],
        complete: true,
      }),
    ).toEqual(expected);
    expect(JSON.stringify(assess([claim, other]))).not.toMatch(/tenant-b|secret/);
  });

  it.each(['payerId', 'accountId', 'tenantId'] as const)('quarantines a changed %s', (key) => {
    expect(assess([claim, { ...claim, [key]: 'different' }]).status).toBe('quarantine');
  });

  it('treats identical replays as one assignment and separates channels and subscription identities', () => {
    expect(
      assess([
        claim,
        { ...claim },
        { ...claim, channel: 'marketplace', tenantId: 'other' },
        { ...claim, subscriptionId: 'sub-2', tenantId: 'other' },
      ]),
    ).toEqual({ status: 'unambiguous', reconcile: false });
  });

  it('is independent of order and duplicate claims', () => {
    const other = { ...claim, payerId: 'other' };
    expect(assess([claim, other, claim])).toEqual(assess([other, claim, other]));
  });

  it('quarantines incomplete history even when observed claims agree or conflict', () => {
    const expected = { status: 'quarantine', reason: 'incomplete_history', reconcile: true };
    expect(assess([claim], false)).toEqual(expected);
    expect(assess([claim, { ...claim, payerId: 'other' }], false)).toEqual(expected);
  });

  it('does not disclose another tenant’s claims when the requested tenant has no claim', () => {
    const expected = { status: 'unavailable' };
    expect(assess([])).toEqual(expected);
    expect(assess([{ ...claim, tenantId: 'other' }])).toEqual(expected);
    expect(assess([{ ...claim, tenantId: 'other' }], false)).toEqual(expected);
  });

  it('fails closed on malformed claims or completeness without exposing input', () => {
    expect(assess([claim, { ...claim, payerId: '' }])).toEqual({ status: 'unavailable' });
    expect(
      assessSubscriptionOwnership({
        scope,
        claims: [claim],
        complete: undefined as unknown as boolean,
      }),
    ).toEqual({ status: 'unavailable' });
    expect(
      assessSubscriptionOwnership({
        scope: { ...scope, tenantId: '' },
        claims: [claim],
        complete: true,
      }),
    ).toEqual({ status: 'unavailable' });
  });
});
