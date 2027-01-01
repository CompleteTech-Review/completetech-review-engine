import type { EntitlementInterval } from './entitlement-interval.js';
import {
  proposeEnterpriseGrant,
  type EnterpriseGrantProposal,
  type EnterpriseGrantRequest,
} from './enterprise-grant-proposal.js';

export interface EnterpriseGrantAuthority {
  readonly tenantId: string;
  readonly billingMode: string;
  readonly approval: {
    readonly tenantId: string;
    readonly reference: string;
    readonly approved: boolean;
  };
  /** The current authenticated administrator decision, read inside the transaction. */
  readonly decision: EnterpriseGrantRequest['decision'];
  /** Complete authoritative set, including future and open-ended intervals. */
  readonly intervals: readonly EntitlementInterval<unknown>[];
}

export interface EnterpriseGrantCommitRecord extends EnterpriseGrantProposal {
  readonly requestId: string;
}

export interface EnterpriseGrantTransaction {
  readAuthority(): Promise<EnterpriseGrantAuthority>;
  findRequest(requestId: string): Promise<EnterpriseGrantCommitRecord | undefined>;
  /** Atomically persists this grant, its matching audit, and its request identity. */
  commit(record: EnterpriseGrantCommitRecord, claimsFingerprint: string): Promise<void>;
  findClaimsFingerprint(requestId: string): Promise<string | undefined>;
}

/**
 * Storage must serialize transactions for a tenant and make commit all-or-nothing.
 * The callback and clock are invoked while that transaction is held.
 */
export interface EnterpriseGrantStorage {
  transact<T>(
    tenantId: string,
    operation: (transaction: EnterpriseGrantTransaction) => Promise<T>,
  ): Promise<T>;
}

export interface EnterpriseGrantCommitRequest extends Omit<
  EnterpriseGrantRequest,
  'billingMode' | 'decision' | 'existing' | 'now'
> {
  readonly requestId: string;
}

export type EnterpriseGrantCommitResult = EnterpriseGrantCommitRecord & {
  readonly replayed: boolean;
};

const nonblank = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

function fingerprint(request: EnterpriseGrantCommitRequest): string {
  const limits = Object.fromEntries(
    Object.entries(request.limits ?? {}).sort(([a], [b]) => a.localeCompare(b)),
  );
  return JSON.stringify({
    tenantId: request.tenantId,
    key: request.key,
    actorId: request.actorId,
    approvalReference: request.approvalReference,
    limits,
    effectiveFrom: request.effectiveFrom,
    effectiveTo: request.effectiveTo,
  });
}

/** Rechecks current authority and commits a grant with its audit as one local transaction. */
export async function commitEnterpriseGrant(
  request: EnterpriseGrantCommitRequest,
  storage: EnterpriseGrantStorage,
  clock: () => number,
): Promise<EnterpriseGrantCommitResult> {
  if (!nonblank(request.requestId) || !nonblank(request.tenantId)) {
    throw new Error('Expected a request identity and tenant');
  }
  const claimsFingerprint = fingerprint(request);
  return storage.transact(request.tenantId, async (transaction) => {
    const previous = await transaction.findRequest(request.requestId);
    if (previous) {
      if ((await transaction.findClaimsFingerprint(request.requestId)) !== claimsFingerprint) {
        throw new Error('Request identity was already used with different claims');
      }
      return { ...previous, replayed: true };
    }

    const authority = await transaction.readAuthority();
    const now = clock();
    if (
      authority.tenantId !== request.tenantId ||
      authority.approval.tenantId !== request.tenantId ||
      authority.approval.reference !== request.approvalReference ||
      authority.approval.approved !== true
    ) {
      throw new Error('Current tenant or approval authority does not permit this grant');
    }
    const proposal = proposeEnterpriseGrant({
      ...request,
      billingMode: authority.billingMode,
      decision: authority.decision,
      existing: authority.intervals,
      now,
    });
    const record = { ...proposal, requestId: request.requestId };
    await transaction.commit(record, claimsFingerprint);
    return { ...record, replayed: false };
  });
}
