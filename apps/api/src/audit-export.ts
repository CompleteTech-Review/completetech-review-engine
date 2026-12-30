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
      if (
        !page ||
        !Array.isArray(page.events) ||
        page.events.length > limit ||
        (page.nextCursor !== null &&
          (typeof page.nextCursor !== 'string' ||
            !page.nextCursor ||
            cursors.has(page.nextCursor) ||
            page.events.length === 0))
      )
        throw new Error();
      const pageTimestamps: number[] = [];
      for (const event of page.events) {
        const at = timestamp(event.occurredAt);
        if (event.tenantId !== tenantId || !Number.isFinite(at)) throw new Error();
        pageTimestamps.push(at);
      }
      for (const [index, event] of page.events.entries()) {
        const at = pageTimestamps[index]!;
        scanned++;
        if (
          at >= from &&
          at < to &&
          (actorId === undefined || event.actor?.id === actorId) &&
          (action === undefined || event.action === action) &&
          (repositoryId === undefined ||
            (event.resource?.type === 'repository' && event.resource.id === repositoryId))
        ) {
          if (events.length === outputLimit) return { status: 'truncated', events };
          events.push({
            id: event.id,
            tenantId: event.tenantId,
            actor: { type: event.actor.type, id: event.actor.id, login: event.actor.login },
            action: event.action,
            scope: event.scope,
            resource: { type: event.resource.type, id: event.resource.id },
            headSha: event.headSha,
            requestId: event.requestId,
            occurredAt: event.occurredAt,
          });
        }
      }
      if (page.nextCursor === null) return { status: 'complete', events };
      if (scanned === scanLimit) return { status: 'truncated', events };
      cursor = page.nextCursor;
      cursors.add(cursor);
    }
  } catch {
    return { status: 'unavailable' };
  }
}
