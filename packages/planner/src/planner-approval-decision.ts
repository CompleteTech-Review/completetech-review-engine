import { isLiveWritePermission } from './contract.js';
import type { ReceiptBinding } from './partial-write-receipt.js';

export type PlannerApprovalPermission =
  | Readonly<{
      status: 'available';
      actorId: string;
      repository: string;
      permission: unknown;
      observedAtMs: number;
    }>
  | Readonly<{ status: 'unavailable' }>;

export type PlannerApprovalAuditRecord = Readonly<{
  actorId: string;
  binding: ReceiptBinding | null;
  permission: Readonly<{
    status: 'available' | 'unavailable';
    actorId: string | null;
    repository: string | null;
    permission: string | null;
    observedAtMs: number | null;
  }>;
  outcome: 'approved' | 'denied';
}>;

export type PlannerApprovalDecision =
  | Readonly<{ status: 'approved'; actorId: string; binding: ReceiptBinding }>
  | Readonly<{ status: 'denied' | 'unavailable'; approval: null }>;

export type PlannerApprovalInput = Readonly<{
  actorId: string;
  requestedBinding: ReceiptBinding;
  currentBinding: ReceiptBinding;
  permission: PlannerApprovalPermission;
  recordAudit: (record: PlannerApprovalAuditRecord) => Promise<void>;
}>;

const validText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.trim() === value && value.length <= 256;

function validBinding(value: ReceiptBinding): boolean {
  return (
    !!value &&
    validText(value.repository) &&
    validText(value.session) &&
    Number.isSafeInteger(value.version) &&
    value.version >= 0 &&
    /^[a-f0-9]{64}$/u.test(value.digest)
  );
}

function sameBinding(a: ReceiptBinding, b: ReceiptBinding): boolean {
  return (
    a.repository === b.repository &&
    a.session === b.session &&
    a.version === b.version &&
    a.digest === b.digest
  );
}

/** Internal offline approval gate. A successful result is issued only after audit persistence. */
export async function decidePlannerApproval(
  input: PlannerApprovalInput,
): Promise<PlannerApprovalDecision> {
  const actorId = validText(input?.actorId) ? input.actorId : '';
  const requested = input?.requestedBinding;
  const current = input?.currentBinding;
  const permission = input?.permission;
  const requestedSnapshot = requested
    ? Object.freeze({
        repository: requested.repository,
        session: requested.session,
        version: requested.version,
        digest: requested.digest,
      })
    : null;
  const permissionAvailable =
    permission?.status === 'available' &&
    validText(permission.actorId) &&
    permission.actorId === actorId &&
    validText(permission.repository) &&
    requestedSnapshot !== null &&
    validBinding(requestedSnapshot) &&
    permission.repository === requestedSnapshot.repository &&
    Number.isSafeInteger(permission.observedAtMs) &&
    permission.observedAtMs >= 0 &&
    isLiveWritePermission(permission.permission);
  const bindingMatches =
    requestedSnapshot !== null &&
    validBinding(requestedSnapshot) &&
    validBinding(current) &&
    sameBinding(requestedSnapshot, current);
  const outcome = actorId && bindingMatches && permissionAvailable ? 'approved' : 'denied';
  const snapshot = Object.freeze({
    status: permission?.status === 'available' ? ('available' as const) : ('unavailable' as const),
    actorId:
      permission?.status === 'available' && validText(permission.actorId)
        ? permission.actorId
        : null,
    repository:
      permission?.status === 'available' && validText(permission.repository)
        ? permission.repository
        : null,
    permission:
      permission?.status === 'available' && typeof permission.permission === 'string'
        ? permission.permission
        : null,
    observedAtMs:
      permission?.status === 'available' && Number.isSafeInteger(permission.observedAtMs)
        ? permission.observedAtMs
        : null,
  });
  const auditRecord: PlannerApprovalAuditRecord = Object.freeze({
    actorId: actorId || 'unknown',
    binding: requestedSnapshot && validBinding(requestedSnapshot) ? requestedSnapshot : null,
    permission: snapshot,
    outcome,
  });
  try {
    await input.recordAudit(auditRecord);
  } catch {
    return Object.freeze({ status: 'unavailable', approval: null });
  }
  if (outcome !== 'approved') return Object.freeze({ status: 'denied', approval: null });
  return Object.freeze({
    status: 'approved',
    actorId,
    binding: requestedSnapshot!,
  });
}
