import type {
  HostedCheckoutHandoff,
  HostedCheckoutRequestInput,
} from './hosted-checkout-request.js';

export interface RecoveryPayerAuthority {
  decision: 'allow' | 'deny';
  payerReference: string;
}

/** Current server-owned billing state. An absent customer reference permits checkout. */
export interface CurrentBillingAccountSnapshot {
  accountReference: string;
  payerReference: string;
  billingMode: string;
  customerReference: string | null;
}

export type PortalPurpose = 'payment-method' | 'invoices';

export interface HostedPortalProviderRequest {
  customerReference: string;
  returnUrl: string;
  purpose: PortalPurpose;
}

export interface HostedPortalProvider {
  createSession(request: HostedPortalProviderRequest): Promise<unknown | null>;
}

export interface HostedPaymentRecoveryInput {
  authority: RecoveryPayerAuthority;
  snapshot: CurrentBillingAccountSnapshot;
  accountReference: string;
  purpose: PortalPurpose;
  returnUrl: string;
  approvedReturnUrls: readonly string[];
  checkout: HostedCheckoutRequestInput;
}

export type HostedPaymentRecoveryHandoff =
  | { status: 'portal'; sessionReference: string; redirectUrl: string; expiresAt: number }
  | { status: 'checkout'; handoff: HostedCheckoutHandoff }
  | { status: 'unavailable' };

export class HostedPaymentRecoveryError extends Error {
  constructor(
    readonly reason: 'unauthorized' | 'wrong_billing_mode' | 'account_mismatch' | 'invalid_request',
  ) {
    super(reason);
    this.name = 'HostedPaymentRecoveryError';
  }
}

const validRef = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 200 && value.trim() === value;

function boundedPortalSession(
  value: unknown,
  now: number,
): { sessionReference: string; redirectUrl: string; expiresAt: number } | null {
  if (!value || typeof value !== 'object') return null;
  const result = value as Record<string, unknown>;
  if (
    !validRef(result.sessionReference) ||
    typeof result.redirectUrl !== 'string' ||
    result.redirectUrl.length > 2048 ||
    !Number.isSafeInteger(result.expiresAt) ||
    (result.expiresAt as number) <= now
  )
    return null;
  try {
    const url = new URL(result.redirectUrl);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
  } catch {
    return null;
  }
  return {
    sessionReference: result.sessionReference,
    redirectUrl: result.redirectUrl,
    expiresAt: result.expiresAt as number,
  };
}

/** Routes an authorized missing-payment action using a trusted current account snapshot. */
export function createHostedPaymentRecovery(
  portalProvider: HostedPortalProvider,
  requestCheckout: (input: HostedCheckoutRequestInput) => Promise<HostedCheckoutHandoff>,
  now: () => number = Date.now,
) {
  return async function recoverMissingPayment(
    input: HostedPaymentRecoveryInput,
  ): Promise<HostedPaymentRecoveryHandoff> {
    if (!input || typeof input !== 'object')
      throw new HostedPaymentRecoveryError('invalid_request');
    if (input.authority?.decision !== 'allow' || !validRef(input.authority.payerReference))
      throw new HostedPaymentRecoveryError('unauthorized');
    if (
      !validRef(input.accountReference) ||
      !input.snapshot ||
      !validRef(input.snapshot.accountReference) ||
      !validRef(input.snapshot.payerReference) ||
      !['payment-method', 'invoices'].includes(input.purpose) ||
      !Array.isArray(input.approvedReturnUrls) ||
      typeof input.returnUrl !== 'string' ||
      !input.approvedReturnUrls.includes(input.returnUrl)
    )
      throw new HostedPaymentRecoveryError('invalid_request');
    if (
      input.snapshot.accountReference !== input.accountReference ||
      input.snapshot.payerReference !== input.authority.payerReference
    )
      throw new HostedPaymentRecoveryError('account_mismatch');
    if (input.snapshot.billingMode !== 'stripe')
      throw new HostedPaymentRecoveryError('wrong_billing_mode');

    if (input.snapshot.customerReference === null) {
      const checkoutInput: HostedCheckoutRequestInput = {
        ...input.checkout,
        billingMode: input.snapshot.billingMode,
        payerAuthority: { decision: 'allow', payerReference: input.authority.payerReference },
      };
      return { status: 'checkout', handoff: await requestCheckout(checkoutInput) };
    }
    if (!validRef(input.snapshot.customerReference))
      throw new HostedPaymentRecoveryError('invalid_request');

    try {
      const session = boundedPortalSession(
        await portalProvider.createSession({
          customerReference: input.snapshot.customerReference,
          returnUrl: input.returnUrl,
          purpose: input.purpose,
        }),
        now(),
      );
      return session ? { status: 'portal', ...session } : { status: 'unavailable' };
    } catch {
      return { status: 'unavailable' };
    }
  };
}
