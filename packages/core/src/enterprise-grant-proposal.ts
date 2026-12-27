import type { EntitlementInterval } from './entitlement-interval.js';

export interface EnterpriseGrantRequest {
  readonly tenantId: string;
  readonly key: string;
  readonly billingMode: string;
  readonly actorId: string;
  readonly approvalReference: string;
  /** An upstream authenticated and authorized billing administrator decision. */
  readonly decision: {
    readonly allowed: boolean;
    readonly tenantId: string;
    readonly actorId: string;
  };
  readonly limits: Record<string, number>;
  readonly effectiveFrom: number;
  readonly effectiveTo: number;
  readonly now: number;
  readonly existing: readonly EntitlementInterval<unknown>[];
}

export interface EnterpriseGrantProposal {
  readonly grant: EntitlementInterval<Readonly<Record<string, number>>>;
  readonly audit: {
    readonly action: 'enterprise_grant_proposed';
    readonly tenantId: string;
    readonly key: string;
    readonly actorId: string;
    readonly approvalReference: string;
    readonly effectiveFrom: number;
    readonly effectiveTo: number;
    readonly limits: Readonly<Record<string, number>>;
  };
}

const nonblank = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

/** Pure proposal only: the caller verifies authority and atomically persists both records. */
export function proposeEnterpriseGrant(input: EnterpriseGrantRequest): EnterpriseGrantProposal {
  const { tenantId, key, actorId, approvalReference, decision, effectiveFrom, effectiveTo, now } =
    input;
  if (
    !nonblank(tenantId) ||
    !nonblank(key) ||
    !nonblank(actorId) ||
    !nonblank(approvalReference) ||
    input.billingMode !== 'enterprise_invoice' ||
    decision?.allowed !== true ||
    decision.tenantId !== tenantId ||
    decision.actorId !== actorId
  )
    throw new Error('Invalid or unauthorized grant decision');

  if (
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(effectiveFrom) ||
    !Number.isSafeInteger(effectiveTo) ||
    effectiveTo <= effectiveFrom ||
    effectiveTo <= now
  ) {
    throw new Error('Invalid or expired grant interval');
  }
  if (!input.limits || typeof input.limits !== 'object' || Array.isArray(input.limits)) {
    throw new Error('Invalid grant limits');
  }
  const entries = Object.entries(input.limits);
  if (
    entries.length === 0 ||
    entries.some(([name, value]) => !nonblank(name) || !Number.isSafeInteger(value) || value < 0)
  )
    throw new Error('Invalid grant limits');

  for (const row of input.existing) {
    if (row.tenantId !== tenantId || row.key !== key) continue;
    if (
      !Number.isSafeInteger(row.effectiveFrom) ||
      (row.effectiveTo !== null &&
        (!Number.isSafeInteger(row.effectiveTo) || row.effectiveTo <= row.effectiveFrom))
    ) {
      throw new Error('Invalid existing entitlement interval');
    }
    if (
      row.effectiveFrom < effectiveTo &&
      (row.effectiveTo === null || effectiveFrom < row.effectiveTo)
    ) {
      throw new Error('Overlapping entitlement interval');
    }
  }
  const limits = Object.fromEntries(entries);
  return {
    grant: { tenantId, key, effectiveFrom, effectiveTo, value: { ...limits } },
    audit: {
      action: 'enterprise_grant_proposed',
      tenantId,
      key,
      actorId,
      approvalReference,
      effectiveFrom,
      effectiveTo,
      limits: { ...limits },
    },
  };
}
