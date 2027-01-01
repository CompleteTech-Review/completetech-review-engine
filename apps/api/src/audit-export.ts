import type { TenantAuditPage, TenantAuditQuery, TenantAuditRecord } from '@ctr/db';

/** Trusted server context, established by the caller before invoking this seam. */
export interface AuditExportContext {
  readonly verified: true;
  readonly tenantAdmin: true;
  readonly tenantId: string;
}
export type AuditExportEvent = Omit<TenantAuditRecord, 'details'>;
export type AuditExportResult =
  | { readonly status: 'complete' | 'truncated'; readonly events: readonly AuditExportEvent[] }
  | { readonly status: 'unavailable' };
export type AuditPageReader = (
  tenantId: string,
  query: TenantAuditQuery,
) => Promise<TenantAuditPage>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ACTOR_ID = /^[A-Za-z0-9_.:@-]{1,128}$/;
const ACTION = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*){1,3}$/;
const RESOURCE_ID = /^[A-Za-z0-9_.:@/-]{1,200}$/;
const MAX_SCAN = 10_000;
const MAX_OUTPUT = 1_000;
type CapturedAuditRow = AuditExportEvent & { readonly timestamp: number };
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isNullableString = (value: unknown): value is string | null =>
  value === null || typeof value === 'string';
const isActorType = (value: unknown): value is TenantAuditRecord['actor']['type'] =>
  value === 'user' || value === 'github_app' || value === 'system';
const timestamp = (value: unknown): number => {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value))
    return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : NaN;
};

/** No route or authentication is supplied here. The reader is trusted server composition. */
export async function exportTenantAudit(
  context: AuditExportContext,
  range: {
    readonly from: string;
    readonly to: string;
    readonly actorId?: TenantAuditQuery['actorId'];
    readonly action?: TenantAuditQuery['action'];
    readonly repositoryId?: string;
  },
  read: AuditPageReader,
  limits: { readonly scanLimit?: number; readonly outputLimit?: number } = {},
): Promise<AuditExportResult> {
  const tenantId = context?.tenantId;
  if (
    context?.verified !== true ||
    context.tenantAdmin !== true ||
    typeof tenantId !== 'string' ||
    !UUID.test(tenantId)
  )
    throw new Error('Audit export unauthorized');
  const from = timestamp(range?.from);
  const to = timestamp(range?.to);
  const { actorId, action, repositoryId } = range ?? {};
  const scanLimit = limits.scanLimit ?? MAX_SCAN;
  const outputLimit = limits.outputLimit ?? MAX_OUTPUT;
  if (
    !Number.isFinite(from) ||
    !Number.isFinite(to) ||
    from >= to ||
    (actorId !== undefined && (typeof actorId !== 'string' || !ACTOR_ID.test(actorId))) ||
    (action !== undefined && (typeof action !== 'string' || !ACTION.test(action))) ||
    (repositoryId !== undefined &&
      (typeof repositoryId !== 'string' || !RESOURCE_ID.test(repositoryId))) ||
    !Number.isSafeInteger(scanLimit) ||
    scanLimit < 1 ||
    scanLimit > MAX_SCAN ||
    !Number.isSafeInteger(outputLimit) ||
    outputLimit < 1 ||
    outputLimit > MAX_OUTPUT
  )
    throw new Error('Invalid audit export');
  const events: AuditExportEvent[] = [];
  const cursors = new Set<string>();
  const seenEventIds = new Set<string>();
  let cursor: string | undefined;
  let scanned = 0;
  try {
    for (;;) {
      const limit = Math.min(200, scanLimit - scanned);
      const page = await read(tenantId, {
        limit,
        ...(cursor === undefined ? {} : { cursor }),
        ...(actorId === undefined ? {} : { actorId }),
        ...(action === undefined ? {} : { action }),
      });
      const pageEvents = page?.events;
      const nextCursor = page?.nextCursor;
      const pageLength = Array.isArray(pageEvents) ? pageEvents.length : -1;
      if (
        !page ||
        !Array.isArray(pageEvents) ||
        pageLength > limit ||
        (nextCursor !== null &&
          (typeof nextCursor !== 'string' ||
            !nextCursor ||
            cursors.has(nextCursor) ||
            pageLength === 0))
      )
        throw new Error();
      const rows: CapturedAuditRow[] = [];
      for (let index = 0; index < pageLength; index++) {
        const event = pageEvents[index];
        if (!isRecord(event)) throw new Error();
        const id = event.id;
        const rowTenantId = event.tenantId;
        const actorValue = event.actor;
        if (!isRecord(actorValue)) throw new Error();
        const actorType = actorValue.type;
        const actorIdValue = actorValue.id;
        const actorLogin = actorValue.login;
        const actionValue = event.action;
        const scope = event.scope;
        const resourceValue = event.resource;
        if (!isRecord(resourceValue)) throw new Error();
        const resourceType = resourceValue.type;
        const resourceId = resourceValue.id;
        const headSha = event.headSha;
        const requestId = event.requestId;
        const occurredAt = event.occurredAt;
        const at = timestamp(occurredAt);
        if (
          typeof id !== 'string' ||
          rowTenantId !== tenantId ||
          !isActorType(actorType) ||
          typeof actorIdValue !== 'string' ||
          !isNullableString(actorLogin) ||
          typeof actionValue !== 'string' ||
          typeof scope !== 'string' ||
          !isNullableString(resourceType) ||
          !isNullableString(resourceId) ||
          !isNullableString(headSha) ||
          !isNullableString(requestId) ||
          typeof occurredAt !== 'string' ||
          !Number.isFinite(at)
        )
          throw new Error();
        if (seenEventIds.has(id)) throw new Error();
        seenEventIds.add(id);
        rows.push({
          id,
          tenantId: rowTenantId,
          actor: { type: actorType, id: actorIdValue, login: actorLogin },
          action: actionValue,
          scope,
          resource: { type: resourceType, id: resourceId },
          headSha,
          requestId,
          occurredAt,
          timestamp: at,
        });
      }
      for (const row of rows) {
        scanned++;
        if (
          row.timestamp >= from &&
          row.timestamp < to &&
          (actorId === undefined || row.actor.id === actorId) &&
          (action === undefined || row.action === action) &&
          (repositoryId === undefined ||
            (row.resource.type === 'repository' && row.resource.id === repositoryId))
        ) {
          if (events.length === outputLimit) return { status: 'truncated', events };
          const { timestamp: _timestamp, ...projected } = row;
          events.push(projected);
        }
      }
      if (nextCursor === null) return { status: 'complete', events };
      if (scanned === scanLimit) return { status: 'truncated', events };
      cursor = nextCursor;
      cursors.add(cursor);
    }
  } catch {
    return { status: 'unavailable' };
  }
}
