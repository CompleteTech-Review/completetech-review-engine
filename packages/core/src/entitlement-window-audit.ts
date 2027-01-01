import type { EntitlementInterval } from './entitlement-interval.js';

export interface EntitlementWindowSpan {
  readonly from: number;
  readonly to: number;
}

export interface EntitlementOverlapSpan extends EntitlementWindowSpan {
  readonly multiplicity: number;
}

export interface EntitlementWindowAudit {
  readonly gaps: readonly EntitlementWindowSpan[];
  readonly overlaps: readonly EntitlementOverlapSpan[];
}

/**
 * Audits coverage for one tenant/key over the half-open observation window
 * [windowFrom, windowTo). Values are not returned or inspected. Gaps describe
 * uncovered time and overlaps describe ambiguous coverage; neither decides
 * whether a gap is an error or grants access.
 */
export function auditEntitlementWindow<T>(
  intervals: readonly EntitlementInterval<T>[],
  tenantId: string,
  key: string,
  windowFrom: number,
  windowTo: number,
): EntitlementWindowAudit {
  if (
    !tenantId ||
    !key ||
    !Number.isSafeInteger(windowFrom) ||
    !Number.isSafeInteger(windowTo) ||
    windowTo <= windowFrom
  ) {
    throw new Error('Expected a tenant, key, and non-empty integer epoch millisecond window');
  }

  const scoped: EntitlementInterval<T>[] = [];
  for (const interval of intervals) {
    if (interval.tenantId !== tenantId || interval.key !== key) continue;
    if (
      !Number.isSafeInteger(interval.effectiveFrom) ||
      (interval.effectiveTo !== null &&
        (!Number.isSafeInteger(interval.effectiveTo) ||
          interval.effectiveTo <= interval.effectiveFrom))
    ) {
      throw new Error('Invalid entitlement interval');
    }
    scoped.push(interval);
  }

  const events = new Map<number, number>();
  let active = 0;
  for (const interval of scoped) {
    const end = interval.effectiveTo ?? Number.POSITIVE_INFINITY;
    if (interval.effectiveFrom <= windowFrom && end > windowFrom) active += 1;
    if (interval.effectiveFrom > windowFrom && interval.effectiveFrom < windowTo) {
      events.set(interval.effectiveFrom, (events.get(interval.effectiveFrom) ?? 0) + 1);
    }
    if (end > windowFrom && end < windowTo) {
      events.set(end, (events.get(end) ?? 0) - 1);
    }
  }

  const gaps: EntitlementWindowSpan[] = [];
  const overlaps: EntitlementOverlapSpan[] = [];
  const boundaries = [...events.keys()].sort((a, b) => a - b);
  let cursor = windowFrom;

  const append = (from: number, to: number, multiplicity: number) => {
    if (from >= to) return;
    if (multiplicity === 0) {
      const previous = gaps[gaps.length - 1];
      if (previous?.to === from) gaps[gaps.length - 1] = { from: previous.from, to };
      else gaps.push({ from, to });
    } else if (multiplicity > 1) {
      const previous = overlaps[overlaps.length - 1];
      if (previous?.to === from && previous.multiplicity === multiplicity) {
        overlaps[overlaps.length - 1] = { from: previous.from, to, multiplicity };
      } else overlaps.push({ from, to, multiplicity });
    }
  };

  for (const boundary of boundaries) {
    append(cursor, boundary, active);
    active += events.get(boundary)!;
    cursor = boundary;
  }
  append(cursor, windowTo, active);

  return { gaps, overlaps };
}
