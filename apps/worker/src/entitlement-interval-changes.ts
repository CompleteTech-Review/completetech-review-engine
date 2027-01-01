import type { EntitlementInterval } from '@ctr/core';

export interface FictionalPlan {
  readonly planId: string;
  readonly reviewUnitAllowance: number;
}

export type EntitlementPlanChange =
  | {
      readonly kind: 'upgrade';
      readonly tenantId: string;
      readonly key: string;
      readonly effectiveAt: number;
      readonly planId: string;
    }
  | {
      readonly kind: 'scheduled_downgrade';
      readonly tenantId: string;
      readonly key: string;
      readonly effectiveAt: number;
      readonly planId: string;
    }
  | {
      readonly kind: 'cancellation';
      readonly tenantId: string;
      readonly key: string;
      readonly effectiveAt: number;
    };

export interface ApplyEntitlementPlanChangeInput {
  readonly intervals: readonly EntitlementInterval<number>[];
  readonly catalog: readonly FictionalPlan[];
  readonly change: EntitlementPlanChange;
}

const validId = (value: string): boolean => typeof value === 'string' && value.trim().length > 0;
const validAllowance = (value: number): boolean =>
  Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);

/** Proposes a half-open interval timeline from a trusted, explicitly classified plan change. */
export function applyEntitlementPlanChange(
  input: ApplyEntitlementPlanChangeInput,
): EntitlementInterval<number>[] {
  const { change } = input;
  if (
    !validId(change.tenantId) ||
    !validId(change.key) ||
    !Number.isSafeInteger(change.effectiveAt) ||
    !Array.isArray(input.intervals) ||
    !Array.isArray(input.catalog)
  ) {
    throw new Error('Invalid entitlement change input');
  }

  const plans = new Map<string, number>();
  for (const plan of input.catalog) {
    if (
      !validId(plan.planId) ||
      !validAllowance(plan.reviewUnitAllowance) ||
      plans.has(plan.planId)
    ) {
      throw new Error('Invalid or duplicate catalog plan');
    }
    plans.set(plan.planId, plan.reviewUnitAllowance);
  }

  let nextAllowance: number | undefined;
  if (change.kind !== 'cancellation') {
    nextAllowance = plans.get(change.planId);
    if (nextAllowance === undefined) throw new Error('Unknown plan');
  }

  const scoped = input.intervals
    .filter((row) => row.tenantId === change.tenantId && row.key === change.key)
    .map((row) => ({ ...row }))
    .sort(
      (a, b) =>
        a.effectiveFrom - b.effectiveFrom ||
        (a.effectiveTo ?? Infinity) - (b.effectiveTo ?? Infinity),
    );

  for (let index = 0; index < scoped.length; index += 1) {
    const row = scoped[index]!;
    if (
      !Number.isSafeInteger(row.effectiveFrom) ||
      (row.effectiveTo !== null &&
        (!Number.isSafeInteger(row.effectiveTo) || row.effectiveTo <= row.effectiveFrom)) ||
      !validAllowance(row.value)
    ) {
      throw new Error('Invalid starting interval');
    }
    const prior = scoped[index - 1];
    if (prior && (prior.effectiveTo === null || prior.effectiveTo > row.effectiveFrom)) {
      throw new Error('Ambiguous starting intervals');
    }
  }

  const at = change.effectiveAt;
  const matchingStarts = scoped.filter((row) => row.effectiveFrom === at);
  const active = scoped.filter(
    (row) => row.effectiveFrom <= at && (row.effectiveTo === null || at < row.effectiveTo),
  );

  // Recognize a replay before treating the already-created successor as a schedule conflict.
  if (change.kind === 'cancellation') {
    if (
      matchingStarts.length === 0 &&
      active.length === 0 &&
      scoped.some((row) => row.effectiveTo === at)
    ) {
      return [...input.intervals];
    }
  } else if (
    matchingStarts.length === 1 &&
    matchingStarts[0]!.value === nextAllowance &&
    active.length === 1 &&
    active[0]!.effectiveFrom === at
  ) {
    const prior = scoped.find((row) => row.effectiveTo === at);
    const expectedDirection = prior
      ? change.kind === 'upgrade'
        ? nextAllowance! > prior.value
        : nextAllowance! < prior.value
      : false;
    if (expectedDirection) return [...input.intervals];
  }

  if (active.length !== 1) throw new Error('Expected one unambiguous active starting interval');
  if (scoped.some((row) => row.effectiveFrom > at)) throw new Error('Conflicting future schedule');
  const current = active[0]!;
  if (
    (change.kind === 'upgrade' && nextAllowance! <= current.value) ||
    (change.kind === 'scheduled_downgrade' && nextAllowance! >= current.value)
  ) {
    throw new Error('Plan allowance does not match classified change');
  }

  const updated: EntitlementInterval<number>[] = [];
  for (const row of input.intervals) {
    if (
      row.tenantId === change.tenantId &&
      row.key === change.key &&
      row.effectiveFrom === current.effectiveFrom &&
      row.effectiveTo === current.effectiveTo &&
      row.value === current.value
    ) {
      updated.push({ ...row, effectiveTo: at });
    } else {
      updated.push(row);
    }
  }
  if (change.kind !== 'cancellation') {
    updated.push({
      tenantId: change.tenantId,
      key: change.key,
      effectiveFrom: at,
      effectiveTo: current.effectiveTo,
      value: nextAllowance!,
    });
  }
  return updated;
}
