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
  const actorValue = input?.actorId;
  const actorId = validText(actorValue) ? actorValue : '';
  const requested = input?.requestedBinding;
  const current = input?.currentBinding;
  const requestedSnapshot = requested
    ? Object.freeze({
        repository: requested.repository,
        session: requested.session,
        version: requested.version,
        digest: requested.digest,
      })
    : null;
  const currentSnapshot = current
    ? Object.freeze({
        repository: current.repository,
        session: current.session,
        version: current.version,
        digest: current.digest,
      })
    : null;
  const permission = input?.permission;
  const permissionStatus = permission?.status;
  const permissionActorId = permissionStatus === 'available' ? permission.actorId : null;
  const permissionRepository = permissionStatus === 'available' ? permission.repository : null;
  const permissionValue = permissionStatus === 'available' ? permission.permission : null;
  const permissionObservedAtMs = permissionStatus === 'available' ? permission.observedAtMs : null;
  const validObservedAt =
    typeof permissionObservedAtMs === 'number' &&
    Number.isSafeInteger(permissionObservedAtMs) &&
    permissionObservedAtMs >= 0;
  const permissionAvailable =
    permissionStatus === 'available' &&
    validText(permissionActorId) &&
    permissionActorId === actorId &&
    validText(permissionRepository) &&
    requestedSnapshot !== null &&
    validBinding(requestedSnapshot) &&
    permissionRepository === requestedSnapshot.repository &&
    validObservedAt &&
    isLiveWritePermission(permissionValue);
  const bindingMatches =
    requestedSnapshot !== null &&
    validBinding(requestedSnapshot) &&
    currentSnapshot !== null &&
    validBinding(currentSnapshot) &&
    sameBinding(requestedSnapshot, currentSnapshot);
  const outcome = actorId && bindingMatches && permissionAvailable ? 'approved' : 'denied';
  const snapshot = Object.freeze({
    status: permissionStatus === 'available' ? ('available' as const) : ('unavailable' as const),
    actorId:
      permissionStatus === 'available' && validText(permissionActorId) ? permissionActorId : null,
    repository:
      permissionStatus === 'available' && validText(permissionRepository)
        ? permissionRepository
        : null,
    permission:
      permissionStatus === 'available' &&
      typeof permissionValue === 'string' &&
      permissionValue.length <= 256
        ? permissionValue
        : null,
    observedAtMs:
      permissionStatus === 'available' && validObservedAt ? permissionObservedAtMs : null,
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
