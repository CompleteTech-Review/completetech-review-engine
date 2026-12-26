import { randomUUID } from 'node:crypto';
import type { TenantDatabase } from './tenant-database.js';

export interface SpendCapConfiguration {
  readonly daily: number | null;
  readonly monthly: number | null;
  readonly run: number | null;
}

/** Supplied by trusted server authentication and current administrator authorization. */
export interface SpendCapAdministrator {
  readonly tenantId: string;
  readonly actor: { readonly type: 'user'; readonly id: string };
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const actorId = /^[A-Za-z0-9_.:@-]{1,128}$/;
const validCap = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);

/**
 * Configure one account. The server-owned authorizer must authenticate the caller,
 * check current administrator rights for the requested tenant, and return null on
 * denial. It must not take identity or rights from client assertions. Authorization
 * and this operation are not a single transaction; callers must account for revocation.
 */
export async function configureSpendCaps(
  database: TenantDatabase,
  authorize: (tenantId: string) => Promise<SpendCapAdministrator | null>,
  request: {
    readonly tenantId: string;
    readonly accountId: string;
    readonly caps: SpendCapConfiguration;
  },
): Promise<void> {
  if (
    !request ||
    typeof request.tenantId !== 'string' ||
    !uuid.test(request.tenantId) ||
    typeof request.accountId !== 'string' ||
    !uuid.test(request.accountId) ||
    !request.caps ||
    !validCap(request.caps.daily) ||
    !validCap(request.caps.monthly) ||
    !validCap(request.caps.run)
  ) {
    throw new Error('Invalid spend cap configuration');
  }
  const { tenantId, accountId } = request;
  const caps = { daily: request.caps.daily, monthly: request.caps.monthly, run: request.caps.run };
  const principal = await authorize(tenantId);
  if (
    !principal ||
    principal.tenantId !== tenantId ||
    principal.actor?.type !== 'user' ||
    typeof principal.actor.id !== 'string' ||
    !actorId.test(principal.actor.id)
  ) {
    throw new Error('Spend cap configuration denied');
  }
  const actor = principal.actor.id;
  await database.transaction(tenantId, async (queries) => {
    const result = await queries.query<{
      daily_cost_cap_micros: string | null;
      monthly_cost_cap_micros: string | null;
      run_max_cost_micros: string | null;
    }>(
      `SELECT daily_cost_cap_micros, monthly_cost_cap_micros, run_max_cost_micros
        FROM usage_ledger_accounts WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
      [tenantId, accountId],
    );
    if (result.rows.length !== 1) throw new Error('Spend cap account unavailable');
    const row = result.rows[0]!;
    const before = [
      row.daily_cost_cap_micros,
      row.monthly_cost_cap_micros,
      row.run_max_cost_micros,
    ];
    if (before.some((v) => v !== null && (typeof v !== 'string' || !/^(0|[1-9][0-9]*)$/.test(v))))
      throw new Error('Invalid stored spend caps');
    const after = [caps.daily, caps.monthly, caps.run].map((v) => (v === null ? null : String(v)));
    if (before.every((v, i) => v === after[i])) return;
    await queries.query(
      `UPDATE usage_ledger_accounts SET daily_cost_cap_micros = $3,
      monthly_cost_cap_micros = $4, run_max_cost_micros = $5, updated_at = now()
      WHERE tenant_id = $1 AND id = $2`,
      [tenantId, accountId, ...after],
    );
    const details = JSON.stringify({
      old_daily: before[0],
      old_monthly: before[1],
      old_run: before[2],
      new_daily: after[0],
      new_monthly: after[1],
      new_run: after[2],
    });
    await queries.query(
      `INSERT INTO audit_events
      (id, tenant_id, actor_type, actor_id, action, scope, resource_type, resource_id, details)
      VALUES ($1, $2, 'user', $3, 'configuration.spend_caps_updated', 'tenant', 'ledger_account', $4, $5::jsonb)`,
      [randomUUID(), tenantId, actor, accountId, details],
    );
  });
}
