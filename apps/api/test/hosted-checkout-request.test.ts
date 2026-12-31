import { describe, expect, it } from 'vitest';
import { decidePurchaseConfirmation } from '../../../packages/core/src/purchase-confirmation-decision.js';
import {
  createHostedCheckoutRequester,
  type HostedCheckoutProvider,
  type HostedCheckoutProviderRequest,
  type HostedCheckoutRequestInput,
} from '../src/hosted-checkout-request.js';

const base: HostedCheckoutRequestInput = {
  billingMode: 'stripe',
  payerAuthority: { decision: 'allow', payerReference: 'payer-1' },
  purchaseReference: 'purchase-1',
  productReference: 'product-1',
  planCode: 'basic',
  interval: 'monthly',
  plans: [
    {
      id: 'plan-basic',
      code: 'basic',
      name: 'Basic',
      tier: 'paid',
      monthly_price_cents: 1200,
      annual_price_cents: 12000,
      currency: 'USD',
      is_public: true,
    },
  ],
  mappings: [
    { planCode: 'basic', interval: 'monthly', hostedPriceRef: 'price_basic_month' },
    { planCode: 'basic', interval: 'annual', hostedPriceRef: 'price_basic_year' },
  ],
  destinations: { successUrl: 'https://app.example/paid', cancelUrl: 'https://app.example/cancel' },
};

function memoryProvider() {
  const calls: HostedCheckoutProviderRequest[] = [];
  const sessions = new Map<
    string,
    { selection: string; sessionReference: string; redirectUrl: string }
  >();
  let unavailable = false;
  let ambiguousOnce = false;
  const provider: HostedCheckoutProvider = {
    async createOrGetSession(request) {
      calls.push(structuredClone(request));
      if (unavailable) return null;
      const selection = JSON.stringify([
        request.payerReference,
        request.productReference,
        request.priceReference,
      ]);
      const prior = sessions.get(request.purchaseReference);
      if (prior && prior.selection !== selection) throw new Error('conflicting idempotency key');
      const session = prior ?? {
        selection,
        sessionReference: `session-${request.purchaseReference}`,
        redirectUrl: 'https://checkout.example/session/opaque',
      };
      sessions.set(request.purchaseReference, session);
      if (ambiguousOnce) {
        ambiguousOnce = false;
        throw new Error('response lost after creation');
      }
      return { ...session, rawProviderObject: { secret: 'must-not-escape' } };
    },
  };
  return {
    provider,
    calls,
    sessions,
    setUnavailable(value: boolean) {
      unavailable = value;
    },
    setAmbiguousOnce() {
      ambiguousOnce = true;
    },
  };
}

describe('hosted checkout request', () => {
  it('creates once and returns only a bounded handoff on repeated submissions', async () => {
    const memory = memoryProvider();
    const request = createHostedCheckoutRequester(memory.provider);
    const [first, retry] = await Promise.all([request(base), request(structuredClone(base))]);
    expect(first).toEqual({
      status: 'ready',
      sessionReference: 'session-purchase-1',
      redirectUrl: 'https://checkout.example/session/opaque',
    });
    expect(retry).toEqual(first);
    expect(memory.calls).toHaveLength(1);
    expect(JSON.stringify(first)).not.toContain('secret');
  });

  it('binds retries to the same selection, including after an ambiguous provider result', async () => {
    const memory = memoryProvider();
    memory.setAmbiguousOnce();
    const request = createHostedCheckoutRequester(memory.provider);
    expect(await request(base)).toEqual({ status: 'unavailable' });
    await expect(request({ ...base, interval: 'annual' })).rejects.toMatchObject({
      reason: 'purchase_conflict',
    });
    expect(await request(base)).toMatchObject({ status: 'ready' });
    expect(memory.calls.map((call) => call.purchaseReference)).toEqual([
      'purchase-1',
      'purchase-1',
    ]);
    expect(memory.sessions.size).toBe(1);
  });

  it('reports unavailable sessions and retries with the same purchase reference', async () => {
    const memory = memoryProvider();
    memory.setUnavailable(true);
    const request = createHostedCheckoutRequester(memory.provider);
    expect(await request(base)).toEqual({ status: 'unavailable' });
    memory.setUnavailable(false);
    expect(await request(base)).toMatchObject({ status: 'ready' });
    expect(memory.calls.map((call) => call.purchaseReference)).toEqual([
      'purchase-1',
      'purchase-1',
    ]);
  });

  it('requires Stripe mode and trusted payer authority without provider side effects', async () => {
    const memory = memoryProvider();
    const request = createHostedCheckoutRequester(memory.provider);
    await expect(request({ ...base, billingMode: 'disabled' })).rejects.toMatchObject({
      reason: 'billing_disabled',
    });
    for (const billingMode of ['marketplace', 'invoice'])
      await expect(request({ ...base, billingMode })).rejects.toMatchObject({
        reason: 'wrong_billing_mode',
      });
    await expect(
      request({ ...base, payerAuthority: { decision: 'deny', payerReference: 'payer-1' } }),
    ).rejects.toMatchObject({ reason: 'unauthorized' });
    await expect(
      request({ ...base, payerAuthority: { decision: 'allow', payerReference: '' } }),
    ).rejects.toMatchObject({ reason: 'unauthorized' });
    expect(memory.calls).toHaveLength(0);
  });

  it('uses only the current server selection and trusted configured destinations', async () => {
    const memory = memoryProvider();
    const request = createHostedCheckoutRequester(memory.provider);
    await expect(request({ ...base, planCode: 'private' })).rejects.toMatchObject({
      reason: 'invalid_request',
    });
    await expect(
      request({
        ...base,
        destinations: { ...base.destinations, successUrl: 'javascript:alert(1)' },
      }),
    ).rejects.toMatchObject({ reason: 'invalid_request' });
    expect(memory.calls).toHaveLength(0);
    await request({ ...base, interval: 'annual' });
    expect(memory.calls[0]).toMatchObject({
      priceReference: 'price_basic_year',
      successUrl: 'https://app.example/paid',
    });
  });

  it('keeps a successful redirect pending when no verified observations exist', async () => {
    const memory = memoryProvider();
    const request = createHostedCheckoutRequester(memory.provider);
    const handoff = await request(base);
    expect(handoff.status).toBe('ready');
    expect(
      decidePurchaseConfirmation({
        purchase: {
          tenant: 'tenant-1',
          payer: 'payer-1',
          product: 'product-1',
          purchase: 'purchase-1',
        },
        redirect: 'success',
        observations: [],
      }),
    ).toEqual({ decision: 'pending', audit: { reason: 'no_confirmation', observationIds: [] } });
  });
});
