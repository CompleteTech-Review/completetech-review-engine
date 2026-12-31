import { describe, expect, it } from 'vitest';
import {
  createHostedPaymentRecovery,
  type HostedPaymentRecoveryInput,
  type HostedPortalProvider,
  type HostedPortalProviderRequest,
} from '../src/hosted-payment-recovery.js';

const base: HostedPaymentRecoveryInput = {
  authority: { decision: 'allow', payerReference: 'payer-1' },
  snapshot: {
    accountReference: 'account-1',
    payerReference: 'payer-1',
    billingMode: 'stripe',
    customerReference: 'cus-1',
  },
  accountReference: 'account-1',
  purpose: 'payment-method',
  returnUrl: 'https://app.example/billing',
  approvedReturnUrls: ['https://app.example/billing'],
  checkout: {
    billingMode: 'stripe',
    payerAuthority: { decision: 'allow', payerReference: 'payer-1' },
    purchaseReference: 'purchase-1',
    productReference: 'product-1',
    planCode: 'basic',
    interval: 'monthly',
    plans: [],
    mappings: [],
    destinations: {
      successUrl: 'https://app.example/paid',
      cancelUrl: 'https://app.example/cancel',
    },
  },
};

function portalFake() {
  const calls: HostedPortalProviderRequest[] = [];
  let result: unknown = {
    sessionReference: 'portal-1',
    redirectUrl: 'https://billing.example/session/opaque',
    expiresAt: 2000,
    providerSecret: 'never-return',
  };
  const provider: HostedPortalProvider = {
    async createSession(request) {
      calls.push(structuredClone(request));
      if (result instanceof Error) throw result;
      return result;
    },
  };
  return {
    provider,
    calls,
    setResult(value: unknown) {
      result = value;
    },
  };
}

describe('hosted payment recovery', () => {
  it('uses the portal for a linked Stripe payer and supports invoice management', async () => {
    const fake = portalFake();
    let checkoutCalls = 0;
    const recover = createHostedPaymentRecovery(
      fake.provider,
      async () => {
        checkoutCalls += 1;
        return { status: 'unavailable' };
      },
      () => 1000,
    );
    const result = await recover({ ...base, purpose: 'invoices' });
    expect(result).toEqual({
      status: 'portal',
      sessionReference: 'portal-1',
      redirectUrl: 'https://billing.example/session/opaque',
      expiresAt: 2000,
    });
    expect(fake.calls).toEqual([
      { customerReference: 'cus-1', returnUrl: base.returnUrl, purpose: 'invoices' },
    ]);
    expect(checkoutCalls).toBe(0);
    expect(JSON.stringify(result)).not.toContain('never-return');
  });

  it('uses the existing checkout seam only when the trusted snapshot has no linked customer', async () => {
    const fake = portalFake();
    const checkoutCalls: unknown[] = [];
    const recover = createHostedPaymentRecovery(fake.provider, async (request) => {
      checkoutCalls.push(request);
      return {
        status: 'ready',
        sessionReference: 'checkout-1',
        redirectUrl: 'https://checkout.example/s',
      };
    });
    const result = await recover({
      ...base,
      snapshot: { ...base.snapshot, customerReference: null },
    });
    expect(result).toMatchObject({ status: 'checkout', handoff: { status: 'ready' } });
    expect(checkoutCalls).toHaveLength(1);
    expect((checkoutCalls[0] as { payerAuthority: unknown }).payerAuthority).toEqual({
      decision: 'allow',
      payerReference: 'payer-1',
    });
    expect(fake.calls).toHaveLength(0);
  });

  it('rejects expired, malformed and provider-failed portal handoffs as unavailable', async () => {
    const fake = portalFake();
    const recover = createHostedPaymentRecovery(
      fake.provider,
      async () => ({ status: 'unavailable' }),
      () => 1000,
    );
    for (const result of [
      { sessionReference: 'old', redirectUrl: 'https://billing.example/s', expiresAt: 1000 },
      { sessionReference: 'bad', redirectUrl: 'javascript:alert(1)', expiresAt: 2000 },
      new Error('provider diagnostic must not escape'),
    ]) {
      fake.setResult(result);
      expect(await recover(base)).toEqual({ status: 'unavailable' });
    }
  });

  it('fails closed for unauthorized, mismatched, non-Stripe and unapproved-return requests', async () => {
    const fake = portalFake();
    let checkoutCalls = 0;
    const recover = createHostedPaymentRecovery(fake.provider, async () => {
      checkoutCalls += 1;
      return { status: 'unavailable' };
    });
    await expect(
      recover({ ...base, authority: { decision: 'deny', payerReference: 'payer-1' } }),
    ).rejects.toMatchObject({ reason: 'unauthorized' });
    await expect(
      recover({ ...base, snapshot: { ...base.snapshot, payerReference: 'payer-2' } }),
    ).rejects.toMatchObject({ reason: 'account_mismatch' });
    await expect(recover({ ...base, accountReference: 'account-2' })).rejects.toMatchObject({
      reason: 'account_mismatch',
    });
    await expect(
      recover({ ...base, snapshot: { ...base.snapshot, billingMode: 'invoice' } }),
    ).rejects.toMatchObject({ reason: 'wrong_billing_mode' });
    await expect(
      recover({ ...base, returnUrl: 'https://evil.example/return' }),
    ).rejects.toMatchObject({ reason: 'invalid_request' });
    expect(fake.calls).toHaveLength(0);
    expect(checkoutCalls).toBe(0);
  });

  it('does not accept, retain or emit card fields in the contract or handoff', async () => {
    const fake = portalFake();
    const logs: string[] = [];
    const recover = createHostedPaymentRecovery(
      fake.provider,
      async () => ({ status: 'unavailable' }),
      () => 1000,
    );
    const result = await recover(base);
    const observed = JSON.stringify({ request: base, calls: fake.calls, result, logs });
    for (const field of ['cardNumber', 'cvc', 'expiryMonth', 'expiryYear'])
      expect(observed).not.toContain(field);
    expect(observed).not.toContain('never-return');
  });
});
