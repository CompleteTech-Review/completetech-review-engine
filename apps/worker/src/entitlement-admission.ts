import { selectEntitlementAt, type EntitlementInterval } from '@ctr/core';

export interface ReviewUnitQuoteV1 {
  readonly formulaVersion: 1;
  readonly additions: number;
  readonly deletions: number;
  readonly presetDepthFactor: number;
  readonly reviewUnits: number;
}

export interface EntitlementAdmissionInput {
  readonly tenantId: string;
  readonly key: string;
  readonly at: number;
  readonly intervals: readonly EntitlementInterval<number>[];
  readonly quote: ReviewUnitQuoteV1;
  readonly usedUnits: number;
}

export type EntitlementAdmissionDecision =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly reason: 'entitlement_missing' | 'insufficient_capacity' | 'invalid_data';
    };

function isUnits(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
}

/** An offline decision on a caller-supplied snapshot, not a reservation or authorization. */
export function decideEntitlementAdmission(
  input: EntitlementAdmissionInput,
): EntitlementAdmissionDecision {
  try {
    if (!isUnits(input.usedUnits) || input.quote.formulaVersion !== 1) {
      return { allowed: false, reason: 'invalid_data' };
    }
    const quote = input.quote;
    if (
      !isUnits(quote.additions) ||
      !isUnits(quote.deletions) ||
      !Number.isSafeInteger(quote.presetDepthFactor) ||
      quote.presetDepthFactor <= 0 ||
      !isUnits(quote.reviewUnits) ||
      (quote.additions + quote.deletions) * quote.presetDepthFactor !== quote.reviewUnits
    ) {
      return { allowed: false, reason: 'invalid_data' };
    }
    for (const interval of input.intervals) {
      if (
        interval.tenantId === input.tenantId &&
        interval.key === input.key &&
        !isUnits(interval.value)
      ) {
        return { allowed: false, reason: 'invalid_data' };
      }
    }
    const entitlement = selectEntitlementAt(input.intervals, input.tenantId, input.key, input.at);
    if (!entitlement) return { allowed: false, reason: 'entitlement_missing' };
    if (
      input.usedUnits > entitlement.value ||
      quote.reviewUnits > entitlement.value - input.usedUnits
    ) {
      return { allowed: false, reason: 'insufficient_capacity' };
    }
    return { allowed: true };
  } catch {
    return { allowed: false, reason: 'invalid_data' };
  }
}
