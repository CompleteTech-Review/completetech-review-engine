import type { TenantDatabase } from './tenant-database.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface SupersededSettlementRequest {
  /** The tenant is established by server authorization. */
  tenantId: string;
  runId: string;
  headSha: string;
  /** Trusted caller confirms all calls and usage recording have drained. */
  usageComplete: boolean;
}

export interface SupersededReservationResult {
  reservationId: string;
  status: string;
  settlementId: string | null;
  action: 'settled' | 'already_closed';
}

/** Settle only a confirmed cancelled run, atomically within the tenant boundary. */
export async function settleSupersededReservations(
  db: TenantDatabase,
  request: SupersededSettlementRequest,
): Promise<SupersededReservationResult[]> {
  const { tenantId, runId, headSha, usageComplete } = request;
  if (
    !UUID.test(tenantId) ||
    !UUID.test(runId) ||
    !/^[0-9a-f]{40}$/.test(headSha) ||
    usageComplete !== true
  ) {
    throw new Error('Invalid superseded settlement request');
  }
  return db.transaction(tenantId, async (queries) => {
    const run = await queries.query<{ status: string; head_sha: string }>(
      'SELECT status, head_sha FROM review_runs WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
      [tenantId, runId],
    );
    if (
      run.rows.length !== 1 ||
      run.rows[0]?.status !== 'cancelled' ||
      run.rows[0]?.head_sha !== headSha
    ) {
      throw new Error('Cancelled run unavailable or changed');
    }
    const reservations = await queries.query<{ id: string; status: string; currency: string }>(
      `SELECT r.id, r.status, a.currency FROM usage_reservations r
       JOIN usage_ledger_accounts a ON a.id=r.account_id AND a.tenant_id=r.tenant_id
       WHERE r.tenant_id=$1 AND r.review_run_id=$2 ORDER BY r.id FOR UPDATE OF r`,
      [tenantId, runId],
    );
    const results: SupersededReservationResult[] = [];
    for (const reservation of reservations.rows) {
      if (reservation.status === 'reserved') {
        const inserted = await queries.query<{ id: string }>(
          `INSERT INTO usage_settlements (tenant_id, reservation_id, currency)
           VALUES ($1,$2,$3) RETURNING id`,
          [tenantId, reservation.id, reservation.currency],
        );
        results.push({
          reservationId: reservation.id,
          status: 'settled',
          settlementId: inserted.rows[0]!.id,
          action: 'settled',
        });
      } else {
        const existing = await queries.query<{ id: string }>(
          'SELECT id FROM usage_settlements WHERE tenant_id=$1 AND reservation_id=$2',
          [tenantId, reservation.id],
        );
        results.push({
          reservationId: reservation.id,
          status: reservation.status,
          settlementId: existing.rows[0]?.id ?? null,
          action: 'already_closed',
        });
      }
    }
    return results;
  });
}
