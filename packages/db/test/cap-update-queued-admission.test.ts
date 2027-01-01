import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { evaluateSpendGate } from '@ctr/core';
import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrations.js';
import { configureSpendCaps } from '../src/spend-cap-configuration.js';
import { readSpendHeadroom, spendCapViolation } from '../src/spend-caps.js';
import type { TenantDatabase } from '../src/tenant-database.js';
import { startDisposablePostgres } from './support/disposable-postgres.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

const OLD_CAPS = { daily: 5000, monthly: 10000, run: 6000 } as const;
const REDUCED_CAPS = { daily: 1500, monthly: 8000, run: 4500 } as const;
const INITIAL_BALANCE = {
  review_unit_balance: '1000',
  monetary_balance_micros: '1000000',
  safety_reserve_units: '0',
  safety_reserve_micros: '0',
} as const;
const PRIOR_RESERVED_COST = 2000;
const PRIOR_USAGE_COST = 1000;
const QUEUED_REQUEST_COST = 2000;

interface SeededFixture {
  tenantId: string;
  accountId: string;
  runId: string;
  priorReservationId: string;
}

/** Synthetic tenant, capped ledger account, review run, and one open reservation with usage. */
async function seedFixture(admin: Pool, t: (name: string) => string): Promise<SeededFixture> {
  const tenantId = randomUUID();
  await admin.query(`INSERT INTO ${t('tenants')} (id, slug, name) VALUES ($1, $2, 'Cap race')`, [
    tenantId,
    `cap-race-${tenantId}`,
  ]);
  const account = await admin.query<{ id: string }>(
    `INSERT INTO ${t('usage_ledger_accounts')}
       (tenant_id, review_unit_balance, monetary_balance_micros, safety_reserve_units,
        safety_reserve_micros, daily_cost_cap_micros, monthly_cost_cap_micros, run_max_cost_micros)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [
      tenantId,
      INITIAL_BALANCE.review_unit_balance,
      INITIAL_BALANCE.monetary_balance_micros,
      INITIAL_BALANCE.safety_reserve_units,
      INITIAL_BALANCE.safety_reserve_micros,
      OLD_CAPS.daily,
      OLD_CAPS.monthly,
      OLD_CAPS.run,
    ],
  );
  const accountId = account.rows[0]?.id ?? '';

  const org = await admin.query<{ id: string }>(
    `INSERT INTO ${t('organizations')} (tenant_id, github_org_id, login)
     VALUES ($1, 9201, 'cap-race') RETURNING id`,
    [tenantId],
  );
  const inst = await admin.query<{ id: string }>(
    `INSERT INTO ${t('installations')} (tenant_id, organization_id, github_installation_id, app_slug)
     VALUES ($1, $2, 9202, 'completetech-review') RETURNING id`,
    [tenantId, org.rows[0]?.id],
  );
  const repo = await admin.query<{ id: string }>(
    `INSERT INTO ${t('repositories')}
       (tenant_id, organization_id, installation_id, github_repo_id, full_name)
     VALUES ($1, $2, $3, 9203, 'cap-race/repo') RETURNING id`,
    [tenantId, org.rows[0]?.id, inst.rows[0]?.id],
  );
  const repositoryId = repo.rows[0]?.id ?? '';
  const pr = await admin.query<{ id: string }>(
    `INSERT INTO ${t('pull_requests')}
       (tenant_id, repository_id, github_pr_number, title, author_login, base_ref, head_ref, state)
     VALUES ($1, $2, 1, 'Cap race', 'author', 'main', 'feature', 'open') RETURNING id`,
    [tenantId, repositoryId],
  );
  const headSha = 'b'.repeat(40);
  const snapshot = await admin.query<{ id: string }>(
    `INSERT INTO ${t('commit_snapshots')}
       (tenant_id, repository_id, pull_request_id, head_sha, base_sha, files)
     VALUES ($1, $2, $3, $4, $5, '[]'::jsonb) RETURNING id`,
    [tenantId, repositoryId, pr.rows[0]?.id, headSha, 'd'.repeat(40)],
  );
  const run = await admin.query<{ id: string }>(
    `INSERT INTO ${t('review_runs')}
       (tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, 'cap-race-run') RETURNING id`,
    [tenantId, repositoryId, pr.rows[0]?.id, snapshot.rows[0]?.id, headSha],
  );
  const runId = run.rows[0]?.id ?? '';

  const prior = await admin.query<{ id: string }>(
    `SELECT ${t('reserve_usage')}($1, $2, $3::uuid, 'prior-open', 1, $4) AS id`,
    [tenantId, accountId, runId, PRIOR_RESERVED_COST],
  );
  const priorReservationId = prior.rows[0]?.id ?? '';

  await admin.query(
    `INSERT INTO ${t('usage_events')}
       (tenant_id, reservation_id, review_run_id, kind, units, cost_micros, idempotency_key)
     VALUES ($1, $2, $3, 'model', 0, $4, 'prior-usage')`,
    [tenantId, priorReservationId, runId, PRIOR_USAGE_COST],
  );

  return { tenantId, accountId, runId, priorReservationId };
}

/** 'admitted', 'cap:<kind>' for a classified cap refusal, otherwise the SQLSTATE. */
function outcome(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => 'admitted',
    (error: unknown) => {
      const cap = spendCapViolation(error);
      if (cap !== undefined) return `cap:${cap}`;
      return String((error as { code?: unknown }).code ?? error);
    },
  );
}

/** Wait until the admission backend is blocked on a PostgreSQL lock, or fail bounded. */
async function waitForLockWait(
  admin: Pool,
  pid: number | undefined,
  isSettled: () => boolean,
  label: string,
): Promise<void> {
  if (pid === undefined) throw new Error(`${label}: missing backend pid`);
  for (let attempt = 0; !isSettled(); attempt += 1) {
    const waiting = await admin.query(
      `SELECT 1 FROM pg_catalog.pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'`,
      [pid],
    );
    if (waiting.rowCount === 1) return;
    if (attempt >= 200) {
      throw new Error(`${label}: timed out waiting for account row lock`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`${label}: admission settled before waiting on account row lock`);
}

async function beginTenantScope(
  client: PoolClient,
  schema: string,
  role: string,
  tenantId: string,
): Promise<void> {
  await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  await client.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
  await client.query(`SET LOCAL ROLE ${role}`);
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
}

async function readAccountState(admin: Pool, t: (name: string) => string, fixture: SeededFixture) {
  const result = await admin.query<{
    review_unit_balance: string;
    monetary_balance_micros: string;
    safety_reserve_units: string;
    safety_reserve_micros: string;
    daily_cost_cap_micros: string | null;
    monthly_cost_cap_micros: string | null;
    run_max_cost_micros: string | null;
  }>(
    `SELECT review_unit_balance::text, monetary_balance_micros::text,
            safety_reserve_units::text, safety_reserve_micros::text,
            daily_cost_cap_micros::text, monthly_cost_cap_micros::text,
            run_max_cost_micros::text
       FROM ${t('usage_ledger_accounts')}
      WHERE tenant_id = $1 AND id = $2`,
    [fixture.tenantId, fixture.accountId],
  );
  return result.rows[0];
}

describe.runIf(enabled)('cap update racing with queued admission on owned PostgreSQL', () => {
  it('refuses a queued admission on commit and admits it on rollback', async () => {
    const postgres = await startDisposablePostgres();
    const { schema, admin } = postgres;
    const t = (name: string) => `"${schema}"."${name}"`;
    const role = `cap_race_${randomUUID().replaceAll('-', '')}`;
    const actorId = 'cap-race-admin';

    try {
      await runMigrations(postgres.worker, {
        directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
        schema,
      });
      await admin.query(
        `CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`,
      );
      await admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO ${role}`);
      await admin.query(
        `GRANT SELECT, INSERT, UPDATE ON ${t('usage_ledger_accounts')}, ${t('usage_reservations')},
           ${t('usage_events')} TO ${role}`,
      );
      await admin.query(`GRANT SELECT, INSERT ON ${t('audit_events')} TO ${role}`);

      const runScenario = async (resolution: 'COMMIT' | 'ROLLBACK') => {
        const fixture = await seedFixture(admin, t);
        const capClient = await admin.connect();
        const admitClient = await admin.connect();
        let capOpen = false;
        let admitOpen = false;
        let admitResult: Promise<string> | undefined;

        const scoped = async <T>(client: PoolClient, use: () => Promise<T>): Promise<T> => {
          await beginTenantScope(client, schema, role, fixture.tenantId);
          try {
            const value = await use();
            await client.query('COMMIT');
            return value;
          } catch (error) {
            await client.query('ROLLBACK');
            throw error;
          }
        };

        try {
          const identity = await scoped(capClient, () =>
            capClient.query(
              'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
            ),
          );
          expect(identity.rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);

          // Hold an authorized cap reduction open under tenant RLS. The adapter
          // keeps the transaction open after configureSpendCaps acquires FOR UPDATE,
          // updates the caps, and inserts the audit event.
          await beginTenantScope(capClient, schema, role, fixture.tenantId);
          capOpen = true;
          const heldDatabase = {
            transaction: async (
              _tenant: string,
              operation: (queries: PoolClient) => Promise<unknown>,
            ) => operation(capClient),
            close: async () => {},
          } as unknown as TenantDatabase;
          await configureSpendCaps(
            heldDatabase,
            async () => ({
              tenantId: fixture.tenantId,
              actor: { type: 'user' as const, id: actorId },
            }),
            {
              tenantId: fixture.tenantId,
              accountId: fixture.accountId,
              caps: REDUCED_CAPS,
            },
          );

          // Queue a new admission on the same account that fits only under OLD_CAPS
          // (2000 prior + 2000 queued = 4000 <= 5000 old daily, > 1500 reduced daily).
          await beginTenantScope(admitClient, schema, role, fixture.tenantId);
          admitOpen = true;
          const admitPid = (
            await admitClient.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
          ).rows[0]?.pid;
          let admitSettled = false;
          admitResult = outcome(
            admitClient.query(`SELECT reserve_usage($1, $2, $3::uuid, $4, 1, $5)`, [
              fixture.tenantId,
              fixture.accountId,
              fixture.runId,
              `queued-${resolution.toLowerCase()}`,
              QUEUED_REQUEST_COST,
            ]),
          ).finally(() => {
            admitSettled = true;
          });

          await waitForLockWait(admin, admitPid, () => admitSettled, resolution);

          await capClient.query(resolution);
          capOpen = false;

          const admitOutcome = await admitResult;
          admitResult = undefined;
          await admitClient.query(admitOutcome === 'admitted' ? 'COMMIT' : 'ROLLBACK');
          admitOpen = false;

          const accountState = await readAccountState(admin, t, fixture);
          const reservations = await admin.query<{
            idempotency_key: string;
            reserved_cost_micros: string;
            reserved_units: string;
          }>(
            `SELECT idempotency_key, reserved_cost_micros::text, reserved_units::text
               FROM ${t('usage_reservations')}
              WHERE tenant_id = $1 AND account_id = $2
              ORDER BY idempotency_key`,
            [fixture.tenantId, fixture.accountId],
          );
          const auditRows = await admin.query<{
            actor_type: string;
            actor_id: string;
            details: {
              old_daily: string;
              old_monthly: string;
              old_run: string;
              new_daily: string;
              new_monthly: string;
              new_run: string;
            };
            same_time: boolean;
          }>(
            `SELECT e.actor_type, e.actor_id, e.details, e.occurred_at = a.updated_at AS same_time
               FROM ${t('audit_events')} e
               JOIN ${t('usage_ledger_accounts')} a ON a.id::text = e.resource_id
              WHERE e.tenant_id = $1
                AND e.action = 'configuration.spend_caps_updated'
                AND e.resource_id = $2`,
            [fixture.tenantId, fixture.accountId],
          );
          const headroom = await scoped(admitClient, () =>
            readSpendHeadroom(admitClient, fixture.tenantId, fixture.priorReservationId),
          );

          if (resolution === 'COMMIT') {
            expect(admitOutcome).toBe('cap:daily');
            expect(accountState).toEqual({
              ...INITIAL_BALANCE,
              daily_cost_cap_micros: String(REDUCED_CAPS.daily),
              monthly_cost_cap_micros: String(REDUCED_CAPS.monthly),
              run_max_cost_micros: String(REDUCED_CAPS.run),
            });
            expect(reservations.rows).toEqual([
              {
                idempotency_key: 'prior-open',
                reserved_cost_micros: String(PRIOR_RESERVED_COST),
                reserved_units: '1',
              },
            ]);
            expect(auditRows.rows).toEqual([
              {
                actor_type: 'user',
                actor_id: actorId,
                details: {
                  old_daily: String(OLD_CAPS.daily),
                  old_monthly: String(OLD_CAPS.monthly),
                  old_run: String(OLD_CAPS.run),
                  new_daily: String(REDUCED_CAPS.daily),
                  new_monthly: String(REDUCED_CAPS.monthly),
                  new_run: String(REDUCED_CAPS.run),
                },
                same_time: true,
              },
            ]);
            expect(headroom).toEqual({
              status: 'reserved',
              reservationRemainingMicros: 1000,
              runRemainingMicros: 3500,
              dailyRemainingMicros: 500,
              monthlyRemainingMicros: 7000,
            });
            expect(evaluateSpendGate(headroom, 500)).toEqual({
              allowed: true,
              remainingMicros: 500,
              reasons: [],
            });
            expect(evaluateSpendGate(headroom, 600)).toEqual({
              allowed: false,
              remainingMicros: 500,
              reasons: ['daily_cap'],
            });
          } else {
            expect(admitOutcome).toBe('admitted');
            expect(accountState).toEqual({
              ...INITIAL_BALANCE,
              daily_cost_cap_micros: String(OLD_CAPS.daily),
              monthly_cost_cap_micros: String(OLD_CAPS.monthly),
              run_max_cost_micros: String(OLD_CAPS.run),
            });
            expect(reservations.rows).toEqual([
              {
                idempotency_key: 'prior-open',
                reserved_cost_micros: String(PRIOR_RESERVED_COST),
                reserved_units: '1',
              },
              {
                idempotency_key: 'queued-rollback',
                reserved_cost_micros: String(QUEUED_REQUEST_COST),
                reserved_units: '1',
              },
            ]);
            expect(auditRows.rows).toEqual([]);
            expect(headroom).toEqual({
              status: 'reserved',
              reservationRemainingMicros: 1000,
              runRemainingMicros: 3000,
              dailyRemainingMicros: 2000,
              monthlyRemainingMicros: 7000,
            });
            expect(evaluateSpendGate(headroom, 600)).toEqual({
              allowed: true,
              remainingMicros: 1000,
              reasons: [],
            });
            expect(evaluateSpendGate(headroom, 1001)).toEqual({
              allowed: false,
              remainingMicros: 1000,
              reasons: ['reservation_exhausted'],
            });
          }
        } finally {
          if (capOpen) await capClient.query('ROLLBACK').catch(() => {});
          if (admitResult) await admitResult.catch(() => {});
          if (admitOpen) await admitClient.query('ROLLBACK').catch(() => {});
          capClient.release();
          admitClient.release();
        }
      };

      await runScenario('COMMIT');
      await runScenario('ROLLBACK');
    } finally {
      await postgres.close();
    }
  }, 60_000);
});
