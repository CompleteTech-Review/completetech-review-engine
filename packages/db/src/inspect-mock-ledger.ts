import type { PoolClient } from 'pg';
import { fixtureId } from './fixtures/billing-scenarios.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseRunId(args: readonly string[]): string {
  const run = args[0];
  if (args.length !== 1 || run === undefined || !UUID.test(run)) {
    throw new Error('usage: inspect-mock-ledger <run-uuid>');
  }
  return run;
}

/** Read only the fixed synthetic developer tenant. Database permissions still apply. */
export async function inspectMockLedger(
  client: Pick<PoolClient, 'query'>,
  run: string,
): Promise<unknown[]> {
  parseRunId([run]);
  const tenant = fixtureId('tenant:developer');
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
    const result = await client.query(
      `SELECT id, tenant_id, reservation_id, review_run_id, kind, units,
              cost_micros, idempotency_key, details, occurred_at
         FROM usage_events
        WHERE tenant_id = $1 AND review_run_id = $2
        ORDER BY occurred_at, id`,
      [tenant, run],
    );
    await client.query('COMMIT');
    return result.rows;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}
