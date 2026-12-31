import {
  resolvePublicPlanChoice,
  type PlanPriceMapping,
  type PlanRow,
  type PlanInterval,
} from './public-plan-selection.js';

export interface TrustedPayerAuthority {
  decision: 'allow' | 'deny';
  payerReference: string;
}

export interface HostedCheckoutProviderRequest {
  purchaseReference: string;
  payerReference: string;
  productReference: string;
  priceReference: string;
  successUrl: string;
  cancelUrl: string;
}

/** Provider implementations must make purchaseReference an idempotency key and reject reuse with changed fields. */
export interface HostedCheckoutProvider {
  createOrGetSession(request: HostedCheckoutProviderRequest): Promise<unknown | null>;
}

export interface HostedCheckoutRequestInput {
  billingMode: string;
  payerAuthority: TrustedPayerAuthority;
  purchaseReference: string;
  productReference: string;
  planCode: string;
  interval: PlanInterval;
  plans: PlanRow[];
  mappings: PlanPriceMapping[];
  destinations: { successUrl: string; cancelUrl: string };
}

export type HostedCheckoutHandoff =
  { status: 'ready'; sessionReference: string; redirectUrl: string } | { status: 'unavailable' };

export class HostedCheckoutRequestError extends Error {
  constructor(
    readonly reason:
      | 'billing_disabled'
      | 'wrong_billing_mode'
      | 'unauthorized'
      | 'invalid_request'
      | 'purchase_conflict',
  ) {
    super(reason);
    this.name = 'HostedCheckoutRequestError';
  }
}

const validRef = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 200 && value.trim() === value;

function trustedDestination(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

function boundedSession(value: unknown): { sessionReference: string; redirectUrl: string } | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (!validRef(record.sessionReference) || !trustedDestination(record.redirectUrl)) return null;
  return { sessionReference: record.sessionReference, redirectUrl: record.redirectUrl };
}

/** Creates a checkout seam with in-process selection binding and coalesced concurrent retries. */
export function createHostedCheckoutRequester(provider: HostedCheckoutProvider) {
  const selections = new Map<string, string>();
  const inFlight = new Map<string, Promise<HostedCheckoutHandoff>>();

  return async function requestHostedCheckout(
    input: HostedCheckoutRequestInput,
  ): Promise<HostedCheckoutHandoff> {
    if (!input || typeof input !== 'object')
      throw new HostedCheckoutRequestError('invalid_request');
    if (input.billingMode === 'disabled') throw new HostedCheckoutRequestError('billing_disabled');
    if (input.billingMode !== 'stripe') throw new HostedCheckoutRequestError('wrong_billing_mode');
    if (
      input.payerAuthority?.decision !== 'allow' ||
      !validRef(input.payerAuthority.payerReference)
    )
      throw new HostedCheckoutRequestError('unauthorized');
    if (
      !validRef(input.purchaseReference) ||
      !validRef(input.productReference) ||
      !trustedDestination(input.destinations?.successUrl) ||
      !trustedDestination(input.destinations?.cancelUrl)
    )
      throw new HostedCheckoutRequestError('invalid_request');

    let selected: ReturnType<typeof resolvePublicPlanChoice>;
    try {
      selected = resolvePublicPlanChoice(
        input.plans,
        input.mappings,
        input.planCode,
        input.interval,
      );
    } catch {
      throw new HostedCheckoutRequestError('invalid_request');
    }
    const fingerprint = JSON.stringify([
      input.payerAuthority.payerReference,
      input.productReference,
      selected.choice.code,
      selected.choice.interval,
      selected.choice.amountMinor,
      selected.choice.currency,
      selected.hostedPriceRef,
    ]);
    const previous = selections.get(input.purchaseReference);
    if (previous !== undefined && previous !== fingerprint)
      throw new HostedCheckoutRequestError('purchase_conflict');
    if (previous === undefined && selections.size >= 10_000)
      throw new HostedCheckoutRequestError('invalid_request');
    selections.set(input.purchaseReference, fingerprint);

    const running = inFlight.get(input.purchaseReference);
    if (running) return running;
    const request: HostedCheckoutProviderRequest = {
      purchaseReference: input.purchaseReference,
      payerReference: input.payerAuthority.payerReference,
      productReference: input.productReference,
      priceReference: selected.hostedPriceRef,
      successUrl: input.destinations.successUrl,
      cancelUrl: input.destinations.cancelUrl,
    };
    const operation = (async (): Promise<HostedCheckoutHandoff> => {
      try {
        const session = boundedSession(await provider.createOrGetSession(request));
        return session ? { status: 'ready', ...session } : { status: 'unavailable' };
      } catch {
        // The provider may have created a session before its response was lost. Keep the
        // selection bound and let a retry use the same purchase idempotency reference.
        return { status: 'unavailable' };
      }
    })();
    inFlight.set(input.purchaseReference, operation);
    try {
      return await operation;
    } finally {
      if (inFlight.get(input.purchaseReference) === operation)
        inFlight.delete(input.purchaseReference);
    }
  };
}
