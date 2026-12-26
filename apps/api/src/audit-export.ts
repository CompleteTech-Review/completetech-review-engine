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
  range: { readonly from: string; readonly to: string },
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
  const scanLimit = limits.scanLimit ?? MAX_SCAN;
  const outputLimit = limits.outputLimit ?? MAX_OUTPUT;
  if (
    !Number.isFinite(from) ||
    !Number.isFinite(to) ||
    from >= to ||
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
      const page = await read(tenantId, cursor === undefined ? { limit } : { limit, cursor });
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
      for (const event of page.events) {
        const at = timestamp(event.occurredAt);
        if (event.tenantId !== tenantId || !Number.isFinite(at)) throw new Error();
        scanned++;
        if (at >= from && at < to) {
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
