/** Normalized, verified assignment supplied by a trusted caller. */
export interface BillingClaim {
  readonly channel: string;
  readonly subscriptionId: string;
  readonly payerId: string;
  readonly accountId: string;
  readonly tenantId: string;
}

export interface SubscriptionScope {
  readonly channel: string;
  readonly subscriptionId: string;
  readonly tenantId: string;
}

export type OwnershipDecision =
  | { readonly status: 'unavailable' }
  | { readonly status: 'unambiguous'; readonly reconcile: false }
  | {
      readonly status: 'quarantine';
      readonly reason: 'incomplete_history' | 'conflicting_claims';
      readonly reconcile: true;
    };

const validId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value;

/** Assess one authorized tenant's subscription against a complete cross-tenant snapshot. */
export function assessSubscriptionOwnership(input: {
  readonly scope: SubscriptionScope;
  readonly claims: readonly BillingClaim[];
  readonly complete: boolean;
}): OwnershipDecision {
  const unavailable: OwnershipDecision = { status: 'unavailable' };
  if (
    !input ||
    !input.scope ||
    !validId(input.scope.channel) ||
    !validId(input.scope.subscriptionId) ||
    !validId(input.scope.tenantId) ||
    !Array.isArray(input.claims) ||
    typeof input.complete !== 'boolean'
  )
    return unavailable;

  let first: BillingClaim | undefined;
  let hasScopedClaim = false;
  let conflicting = false;
  for (const claim of input.claims) {
    if (
      !claim ||
      !validId(claim.channel) ||
      !validId(claim.subscriptionId) ||
      !validId(claim.payerId) ||
      !validId(claim.accountId) ||
      !validId(claim.tenantId)
    )
      return unavailable;
    if (
      claim.channel !== input.scope.channel ||
      claim.subscriptionId !== input.scope.subscriptionId
    )
      continue;
    if (claim.tenantId === input.scope.tenantId) hasScopedClaim = true;
    if (!first) first = claim;
    else if (
      first.tenantId !== claim.tenantId ||
      first.accountId !== claim.accountId ||
      first.payerId !== claim.payerId
    )
      conflicting = true;
  }
  if (!hasScopedClaim) return unavailable;
  if (!input.complete)
    return { status: 'quarantine', reason: 'incomplete_history', reconcile: true };
  if (conflicting) return { status: 'quarantine', reason: 'conflicting_claims', reconcile: true };
  return { status: 'unambiguous', reconcile: false };
}
