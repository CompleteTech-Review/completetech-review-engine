import {
  decidePurchaseConfirmation,
  type PurchaseObservation,
  type PurchaseReferences,
} from '@ctr/core';
import {
  createHostedCheckoutRequester,
  type HostedCheckoutProvider,
  type HostedCheckoutRequestInput,
  type HostedCheckoutHandoff,
} from './hosted-checkout-request.js';
import {
  linkInstallationToPayer,
  type InstallationLinkRequest,
  type InstallationPayerLinkPorts,
  type InstallationPayerLinkProposal,
} from './installation-payer-link.js';

export interface InstallCheckoutContinuityInput {
  readonly checkout: HostedCheckoutRequestInput;
  readonly purchase: PurchaseReferences;
}

export interface InstallCheckoutContinuityPorts {
  readonly provider: HostedCheckoutProvider;
  readonly linkPorts: InstallationPayerLinkPorts;
  /** Persist an idempotent audit proposal before exposing it for entitlement evaluation. */
  readonly recordProposal: (record: InstallCheckoutProposalAudit) => Promise<void>;
}

export interface InstallCheckoutProposalAudit {
  readonly purchase: PurchaseReferences;
  readonly confirmation: ReturnType<typeof decidePurchaseConfirmation>['audit'];
  readonly installationLink: InstallationPayerLinkProposal;
}

export interface InstallCheckoutCompletionInput {
  readonly purchaseReference: string;
  readonly redirect: 'success' | 'cancel' | 'none';
  /** Caller must authenticate, attribute and freshness-check these observations. */
  readonly observations: readonly PurchaseObservation[];
  readonly installation: InstallationLinkRequest;
}

export type InstallCheckoutCompletion =
  | { readonly status: 'not_started' }
  | {
      readonly status: 'pending' | 'cancelled' | 'confirmation_rejected';
      readonly confirmation: ReturnType<typeof decidePurchaseConfirmation>;
    }
  | {
      readonly status: 'link_refused';
      readonly reason: string;
      readonly confirmation: ReturnType<typeof decidePurchaseConfirmation>;
    }
  | {
      readonly status: 'quarantined';
      readonly reason: string;
      readonly confirmation: ReturnType<typeof decidePurchaseConfirmation>;
    }
  | {
      readonly status: 'audit_failed';
      readonly confirmation: ReturnType<typeof decidePurchaseConfirmation>;
    }
  | {
      readonly status: 'proposal_recorded';
      readonly proposal: InstallationPayerLinkProposal;
      readonly confirmation: ReturnType<typeof decidePurchaseConfirmation>;
    };

interface StartedPurchase {
  readonly purchase: PurchaseReferences;
  readonly handoff: HostedCheckoutHandoff;
}

const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value;

function samePurchase(a: PurchaseReferences, b: PurchaseReferences): boolean {
  return (
    a.tenant === b.tenant &&
    a.payer === b.payer &&
    a.product === b.product &&
    a.purchase === b.purchase
  );
}

function linkMatches(
  proposal: InstallationPayerLinkProposal,
  request: InstallationLinkRequest,
): boolean {
  return (
    proposal.tenantId === request.tenantId &&
    proposal.accountId === request.accountId &&
    proposal.installationId === request.installationId &&
    proposal.channel === request.channel &&
    proposal.subscriptionId === request.subscriptionId &&
    proposal.payerId === request.payerId
  );
}

/** Offline coordinator. It stores only process-local scenario state and never grants access. */
export function createInstallCheckoutContinuity(ports: InstallCheckoutContinuityPorts) {
  const requestCheckout = createHostedCheckoutRequester(ports.provider);
  const started = new Map<string, StartedPurchase>();
  const completions = new Map<string, Promise<InstallCheckoutCompletion>>();

  return {
    async start(input: InstallCheckoutContinuityInput): Promise<HostedCheckoutHandoff> {
      if (
        !input ||
        !input.checkout ||
        !input.purchase ||
        ![
          input.purchase.tenant,
          input.purchase.payer,
          input.purchase.product,
          input.purchase.purchase,
        ].every(validId) ||
        input.purchase.payer !== input.checkout.payerAuthority?.payerReference ||
        input.purchase.product !== input.checkout.productReference ||
        input.purchase.purchase !== input.checkout.purchaseReference
      ) {
        throw new Error('invalid_continuity_context');
      }
      const prior = started.get(input.purchase.purchase);
      if (prior && !samePurchase(prior.purchase, input.purchase))
        throw new Error('purchase_context_conflict');
      const handoff = await requestCheckout(input.checkout);
      if (!prior && started.size >= 10_000) throw new Error('scenario_store_full');
      started.set(input.purchase.purchase, { purchase: { ...input.purchase }, handoff });
      return handoff;
    },

    async complete(input: InstallCheckoutCompletionInput): Promise<InstallCheckoutCompletion> {
      if (!input || !validId(input.purchaseReference)) return { status: 'not_started' };
      const scenario = started.get(input.purchaseReference);
      if (!scenario || scenario.handoff.status !== 'ready') return { status: 'not_started' };
      const previous = completions.get(input.purchaseReference);
      if (previous) return previous;
      const operation = (async (): Promise<InstallCheckoutCompletion> => {
        const confirmation = decidePurchaseConfirmation({
          purchase: scenario.purchase,
          redirect: input.redirect,
          observations: input.observations,
        });
        if (confirmation.decision === 'reject')
          return { status: 'confirmation_rejected', confirmation };
        if (confirmation.decision === 'pending') return { status: 'pending', confirmation };
        if (confirmation.decision === 'cancelled') return { status: 'cancelled', confirmation };
        const linkRequest = input.installation;
        if (
          !linkRequest ||
          linkRequest.tenantId !== scenario.purchase.tenant ||
          linkRequest.payerId !== scenario.purchase.payer
        )
          return { status: 'link_refused', reason: 'purchase_context_mismatch', confirmation };
        const linked = await linkInstallationToPayer(linkRequest, ports.linkPorts);
        if (linked.status === 'quarantined')
          return { status: 'quarantined', reason: linked.reason, confirmation };
        if (linked.status === 'refused')
          return { status: 'link_refused', reason: linked.reason, confirmation };
        if (!linkMatches(linked.proposal, linkRequest))
          return { status: 'quarantined', reason: 'link_context_mismatch', confirmation };
        try {
          await ports.recordProposal({
            purchase: scenario.purchase,
            confirmation: confirmation.audit,
            installationLink: linked.proposal,
          });
        } catch {
          return { status: 'audit_failed', confirmation };
        }
        return { status: 'proposal_recorded', proposal: linked.proposal, confirmation };
      })();
      completions.set(input.purchaseReference, operation);
      return operation;
    },
  };
}
