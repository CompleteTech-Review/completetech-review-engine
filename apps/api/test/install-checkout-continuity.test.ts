import { describe, expect, it, vi } from 'vitest';
import {
  createInstallCheckoutContinuity,
  type InstallCheckoutContinuityInput,
  type InstallCheckoutContinuityPorts,
} from '../src/install-checkout-continuity.js';
import type { HostedCheckoutProvider } from '../src/hosted-checkout-request.js';
import type { InstallationPayerLinkPorts } from '../src/installation-payer-link.js';

const base: InstallCheckoutContinuityInput = {
  checkout: {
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
      { planCode: 'basic', interval: 'monthly', hostedPriceRef: 'price-basic' },
      { planCode: 'basic', interval: 'annual', hostedPriceRef: 'price-basic-year' },
    ],
    destinations: {
      successUrl: 'https://app.example/paid',
      cancelUrl: 'https://app.example/cancel',
    },
  },
  purchase: { tenant: 'tenant-1', payer: 'payer-1', product: 'product-1', purchase: 'purchase-1' },
};

const installation = {
  channel: 'stripe:test',
  subscriptionId: 'sub-1',
  tenantId: 'tenant-1',
  accountId: 'account-1',
  installationId: 'install-1',
  installerActorId: 'actor-1',
  payerId: 'payer-1',
};
const confirmed = [
  {
    ...base.purchase,
    id: 'event-1',
    source: 'verified_event' as const,
    status: 'confirmed' as const,
  },
];

function harness(overrides: Partial<InstallCheckoutContinuityPorts> = {}) {
  const provider: HostedCheckoutProvider = {
    createOrGetSession: vi.fn(async () => ({
      sessionReference: 'session-1',
      redirectUrl: 'https://checkout.example/s/1',
    })),
  };
  const linkPorts: InstallationPayerLinkPorts = {
    currentInstallerAuthorization: vi.fn(async () => ({
      trusted: true,
      current: true,
      actorId: 'actor-1',
      accountId: 'account-1',
      installationId: 'install-1',
    })),
    verifyPayerAuthority: vi.fn(async () => ({
      verified: true,
      accountId: 'account-1',
      payerId: 'payer-1',
    })),
    subscriptionClaims: vi.fn(async () => ({ claims: [], complete: true })),
    persistAtomically: vi.fn(async () => 'inserted' as const),
  };
  const recordProposal = vi.fn(async () => undefined);
  const continuity = createInstallCheckoutContinuity({
    provider,
    linkPorts,
    recordProposal,
    ...overrides,
  });
  return { continuity, provider, linkPorts, recordProposal };
}

describe('install checkout continuity', () => {
  it('carries original references through checkout, confirmation and authorized link into audit', async () => {
    const h = harness();
    const started = await h.continuity.start(base);
    expect(started.status).toBe('ready');
    expect(
      await h.continuity.complete({
        purchaseReference: 'purchase-1',
        redirect: 'success',
        observations: confirmed,
        installation,
      }),
    ).toEqual({
      status: 'proposal_recorded',
      proposal: {
        tenantId: 'tenant-1',
        accountId: 'account-1',
        installationId: 'install-1',
        channel: 'stripe:test',
        subscriptionId: 'sub-1',
        payerId: 'payer-1',
      },
      confirmation: {
        decision: 'evaluate',
        audit: { reason: 'confirmed', observationIds: ['event-1'] },
      },
    });
    expect(h.provider.createOrGetSession).toHaveBeenCalledWith(
      expect.objectContaining({
        purchaseReference: 'purchase-1',
        payerReference: 'payer-1',
        productReference: 'product-1',
      }),
    );
    expect(h.recordProposal).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['abandoned before checkout', 'not_started'],
    ['return without verification', 'pending'],
    ['cancelled purchase', 'cancelled'],
  ] as const)('creates no link or proposal for %s', async (_label, scenario) => {
    const h = harness();
    if (scenario !== 'not_started') await h.continuity.start(base);
    if (scenario === 'not_started') {
      await expect(
        h.continuity.complete({
          purchaseReference: 'purchase-1',
          redirect: 'success',
          observations: confirmed,
          installation,
        }),
      ).resolves.toMatchObject({ status: 'not_started' });
    } else {
      const observations =
        scenario === 'pending' ? [] : [{ ...confirmed[0]!, status: 'cancelled' as const }];
      const result = await h.continuity.complete({
        purchaseReference: 'purchase-1',
        redirect: scenario === 'cancelled' ? 'cancel' : 'success',
        observations,
        installation,
      });
      expect(result.status).toBe(scenario);
    }
    expect(h.linkPorts.persistAtomically).not.toHaveBeenCalled();
    expect(h.recordProposal).not.toHaveBeenCalled();
  });

  it('allows verified confirmation before the browser returns, independently of the redirect', async () => {
    const h = harness();
    await h.continuity.start(base);
    const result = await h.continuity.complete({
      purchaseReference: 'purchase-1',
      redirect: 'none',
      observations: confirmed,
      installation,
    });
    expect(result.status).toBe('proposal_recorded');
  });

  it('rejects installer substitution and never reads subscription claims', async () => {
    const h = harness();
    await h.continuity.start(base);
    const result = await h.continuity.complete({
      purchaseReference: 'purchase-1',
      redirect: 'success',
      observations: confirmed,
      installation: { ...installation, installerActorId: 'other-actor' },
    });
    expect(result).toMatchObject({ status: 'link_refused' });
    expect(h.linkPorts.subscriptionClaims).not.toHaveBeenCalled();
    expect(h.recordProposal).not.toHaveBeenCalled();
  });

  it('returns the prior completion on duplicate completion without repeating side effects', async () => {
    const h = harness();
    await h.continuity.start(base);
    const input = {
      purchaseReference: 'purchase-1',
      redirect: 'success' as const,
      observations: confirmed,
      installation,
    };
    const first = await h.continuity.complete(input);
    expect(await h.continuity.complete(input)).toEqual(first);
    expect(h.linkPorts.persistAtomically).toHaveBeenCalledTimes(1);
    expect(h.recordProposal).toHaveBeenCalledTimes(1);
  });

  it('does not emit a proposal for a quarantined link or failed audit', async () => {
    const quarantined = harness({
      linkPorts: {
        currentInstallerAuthorization: vi.fn(async () => ({
          trusted: true,
          current: true,
          actorId: 'actor-1',
          accountId: 'account-1',
          installationId: 'install-1',
        })),
        verifyPayerAuthority: vi.fn(async () => ({
          verified: true,
          accountId: 'account-1',
          payerId: 'payer-1',
        })),
        subscriptionClaims: vi.fn(async () => ({
          claims: [
            {
              channel: 'stripe:test',
              subscriptionId: 'sub-1',
              tenantId: 'tenant-other',
              accountId: 'account-other',
              payerId: 'payer-other',
            },
          ],
          complete: true,
        })),
        persistAtomically: vi.fn(async () => 'inserted' as const),
      },
    });
    await quarantined.continuity.start(base);
    expect(
      (
        await quarantined.continuity.complete({
          purchaseReference: 'purchase-1',
          redirect: 'success',
          observations: confirmed,
          installation,
        })
      ).status,
    ).toBe('quarantined');
    expect(quarantined.recordProposal).not.toHaveBeenCalled();

    const auditFailure = harness({
      recordProposal: vi.fn(async () => {
        throw new Error('audit unavailable');
      }),
    });
    await auditFailure.continuity.start(base);
    expect(
      (
        await auditFailure.continuity.complete({
          purchaseReference: 'purchase-1',
          redirect: 'success',
          observations: confirmed,
          installation,
        })
      ).status,
    ).toBe('audit_failed');
  });

  it('rejects a completion that substitutes purchase context', async () => {
    const h = harness();
    await h.continuity.start(base);
    const result = await h.continuity.complete({
      purchaseReference: 'purchase-1',
      redirect: 'success',
      observations: [{ ...confirmed[0]!, payer: 'payer-other' }],
      installation,
    });
    expect(result).toMatchObject({ status: 'confirmation_rejected' });
    expect(h.linkPorts.persistAtomically).not.toHaveBeenCalled();
  });
});
