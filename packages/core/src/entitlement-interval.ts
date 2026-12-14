/** A single tenant/key entitlement interval, expressed as epoch milliseconds. */
export interface EntitlementInterval<T> {
  readonly tenantId: string;
  readonly key: string;
  readonly effectiveFrom: number;
  readonly effectiveTo: number | null;
  readonly value: T;
}

/**
 * Select the entitlement active at an instant. Intervals are half-open, matching
 * the database's [effective_from, effective_to) constraint. Callers supply the
 * tenant and key explicitly; no entitlement is inferred when none is active.
 * Invalid intervals or ambiguous active rows fail instead of choosing a winner.
 * This function does not load data, grant access, or schedule plan changes.
 */
export function selectEntitlementAt<T>(
  intervals: readonly EntitlementInterval<T>[],
  tenantId: string,
  key: string,
  at: number,
): EntitlementInterval<T> | undefined {
  if (!tenantId || !key || !Number.isSafeInteger(at)) {
    throw new Error('Expected a tenant, key, and integer epoch millisecond instant');
  }
  let selected: EntitlementInterval<T> | undefined;
  for (const interval of intervals) {
    if (interval.tenantId !== tenantId || interval.key !== key) continue;
    const { effectiveFrom, effectiveTo } = interval;
    if (
      !Number.isSafeInteger(effectiveFrom) ||
      (effectiveTo !== null && (!Number.isSafeInteger(effectiveTo) || effectiveTo <= effectiveFrom))
    ) {
      throw new Error('Invalid entitlement interval');
    }
    if (effectiveFrom <= at && (effectiveTo === null || at < effectiveTo)) {
      if (selected !== undefined) throw new Error('Ambiguous active entitlement intervals');
      selected = interval;
    }
  }
  return selected;
}
