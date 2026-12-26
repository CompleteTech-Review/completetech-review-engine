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
  if (!request || typeof request !== 'object') {
    throw new Error('Invalid spend cap configuration');
  }
  const tenantId = request.tenantId;
  if (typeof tenantId !== 'string' || !uuid.test(tenantId)) {
    throw new Error('Invalid spend cap configuration');
  }
  const accountId = request.accountId;
  if (typeof accountId !== 'string' || !uuid.test(accountId)) {
    throw new Error('Invalid spend cap configuration');
  }
  const rawCaps = request.caps;
  if (!rawCaps || typeof rawCaps !== 'object') {
    throw new Error('Invalid spend cap configuration');
  }
  const daily = rawCaps.daily;
  const monthly = rawCaps.monthly;
  const run = rawCaps.run;
  if (!validCap(daily) || !validCap(monthly) || !validCap(run)) {
    throw new Error('Invalid spend cap configuration');
  }
  const principal = await authorize(tenantId);
  if (!principal || typeof principal !== 'object' || principal.tenantId !== tenantId) {
    throw new Error('Spend cap configuration denied');
  }
  const principalActor = principal.actor;
  if (!principalActor || typeof principalActor !== 'object') {
    throw new Error('Spend cap configuration denied');
  }
  const actorType = principalActor.type;
  const actor = principalActor.id;
  if (actorType !== 'user' || typeof actor !== 'string' || !actorId.test(actor)) {
    throw new Error('Spend cap configuration denied');
  }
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
    const rows = result.rows;
    if (rows.length !== 1) throw new Error('Spend cap account unavailable');
    const row = rows[0]!;
    const before = [
      row.daily_cost_cap_micros,
      row.monthly_cost_cap_micros,
      row.run_max_cost_micros,
    ];
    if (before.some((v) => v !== null && (typeof v !== 'string' || !/^(0|[1-9][0-9]*)$/.test(v))))
      throw new Error('Invalid stored spend caps');
    const after = [daily, monthly, run].map((v) => (v === null ? null : String(v)));
    if (before.every((v, i) => v === after[i])) return;
    // Settlement can overwrite updated_at with its transaction start time.
    // Keep the last cap event as a floor even if the account clock regressed.
    await queries.query(
      `UPDATE usage_ledger_accounts SET daily_cost_cap_micros = $3,
      monthly_cost_cap_micros = $4, run_max_cost_micros = $5,
      updated_at = GREATEST(
        clock_timestamp(),
        updated_at + interval '1 microsecond',
        (SELECT max(e.occurred_at) FROM audit_events e
          WHERE e.tenant_id = usage_ledger_accounts.tenant_id
            AND e.action = 'configuration.spend_caps_updated'
            AND e.resource_type = 'ledger_account'
            AND e.resource_id = usage_ledger_accounts.id::text) + interval '1 microsecond'
      )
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
      (id, tenant_id, actor_type, actor_id, action, scope, resource_type, resource_id, details, occurred_at)
      SELECT $1, $2, 'user', $3, 'configuration.spend_caps_updated', 'tenant', 'ledger_account', id::text, $5::jsonb, updated_at
      FROM usage_ledger_accounts WHERE tenant_id = $2 AND id = $4`,
      [randomUUID(), tenantId, actor, accountId, details],
    );
  });
}
