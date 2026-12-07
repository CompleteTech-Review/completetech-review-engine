import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateSpendGate } from '@ctr/core';
import type { Pool, PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { discoverMigrations, runMigrations } from '../src/migrations.js';
import { readSpendHeadroom, spendCapViolation } from '../src/spend-caps.js';
import { startDisposablePostgres } from './support/disposable-postgres.js';
import { withMigrationFixture } from './support/migration-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

type CapColumn = 'daily_cost_cap_micros' | 'monthly_cost_cap_micros' | 'run_max_cost_micros';

async function seedAccount(
  admin: Pool,
  t: (name: string) => string,
  cap: CapColumn,
  micros: number,
) {
  const tenantId = randomUUID();
  await admin.query(`INSERT INTO ${t('tenants')} (id, slug, name) VALUES ($1, $2, 'Caps')`, [
    tenantId,
    `caps-${tenantId}`,
  ]);
  const account = await admin.query<{ id: string }>(
    `INSERT INTO ${t('usage_ledger_accounts')}
       (tenant_id, review_unit_balance, monetary_balance_micros, safety_reserve_units, ${cap})
     VALUES ($1, 1000, 1000000, 0, $2) RETURNING id`,
    [tenantId, micros],
  );
  return { tenantId, accountId: account.rows[0]?.id ?? '' };
}

/** Synthetic organization -> repository -> pull request -> snapshot -> review runs. */
async function seedReviewRuns(
  admin: Pool,
  t: (name: string) => string,
  tenantId: string,
  count: number,
) {
  const org = await admin.query<{ id: string }>(
    `INSERT INTO ${t('organizations')} (tenant_id, github_org_id, login)
     VALUES ($1, 9101, 'caps') RETURNING id`,
    [tenantId],
  );
  const inst = await admin.query<{ id: string }>(
    `INSERT INTO ${t('installations')} (tenant_id, organization_id, github_installation_id, app_slug)
     VALUES ($1, $2, 9102, 'completetech-review') RETURNING id`,
    [tenantId, org.rows[0]?.id],
  );
  const repo = await admin.query<{ id: string }>(
    `INSERT INTO ${t('repositories')}
       (tenant_id, organization_id, installation_id, github_repo_id, full_name)
     VALUES ($1, $2, $3, 9103, 'caps/repo') RETURNING id`,
    [tenantId, org.rows[0]?.id, inst.rows[0]?.id],
  );
  const repositoryId = repo.rows[0]?.id ?? '';
  const pr = await admin.query<{ id: string }>(
    `INSERT INTO ${t('pull_requests')}
       (tenant_id, repository_id, github_pr_number, title, author_login, base_ref, head_ref, state)
     VALUES ($1, $2, 1, 'A change', 'author', 'main', 'feature', 'open') RETURNING id`,
    [tenantId, repositoryId],
  );
  const headSha = 'a'.repeat(40);
  const snapshot = await admin.query<{ id: string }>(
    `INSERT INTO ${t('commit_snapshots')}
       (tenant_id, repository_id, pull_request_id, head_sha, base_sha, files)
     VALUES ($1, $2, $3, $4, $5, '[]'::jsonb) RETURNING id`,
    [tenantId, repositoryId, pr.rows[0]?.id, headSha, 'c'.repeat(40)],
  );
  const runs: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const run = await admin.query<{ id: string }>(
      `INSERT INTO ${t('review_runs')}
         (tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [tenantId, repositoryId, pr.rows[0]?.id, snapshot.rows[0]?.id, headSha, `caps-run-${index}`],
    );
    runs.push(run.rows[0]?.id ?? '');
  }
  return runs;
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

it('classifies only spend cap refusals', () => {
  const refusal = (cap: string) => ({
    code: '53400',
    message: `spend cap exceeded: ${cap} cap 10 committed 5 requested 6`,
  });
  expect(spendCapViolation(refusal('daily'))).toBe('daily');
  expect(spendCapViolation(refusal('monthly'))).toBe('monthly');
  expect(spendCapViolation(refusal('run'))).toBe('run');
  expect(spendCapViolation({ ...refusal('daily'), code: 'P0001' })).toBeUndefined();
  expect(spendCapViolation({ code: '53400', message: 'too many connections' })).toBeUndefined();
  expect(spendCapViolation(new Error('insufficient monetary budget'))).toBeUndefined();
  expect(spendCapViolation(null)).toBeUndefined();
});

it('rejects a malformed headroom request before querying', async () => {
  const queries = { query: () => Promise.reject(new Error('must not query')) };
  await expect(readSpendHeadroom(queries, 'not-a-uuid', randomUUID())).rejects.toThrow(
    'Invalid spend headroom request',
  );
});

describe.runIf(enabled)('spend caps on PostgreSQL', () => {
  it('enforces admission caps, reads headroom, and refuses destructive reversal', async () => {
    const postgres = await startDisposablePostgres();
    const { schema, admin } = postgres;
    const t = (name: string) => `"${schema}"."${name}"`;
    try {
      await runMigrations(postgres.worker, {
        directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
        schema,
      });
      const tenantId = randomUUID();
      await admin.query(`INSERT INTO ${t('tenants')} (id, slug, name) VALUES ($1, $2, 'Caps')`, [
        tenantId,
        `caps-${tenantId}`,
      ]);
      const account = await admin.query<{ id: string }>(
        `INSERT INTO ${t('usage_ledger_accounts')}
           (tenant_id, review_unit_balance, monetary_balance_micros, safety_reserve_units,
            daily_cost_cap_micros, monthly_cost_cap_micros, run_max_cost_micros)
         VALUES ($1, 1000, 1000000, 0, 5000, 8000, 3000) RETURNING id`,
        [tenantId],
      );
      const accountId = account.rows[0]?.id ?? '';
      const [runId = ''] = await seedReviewRuns(admin, t, tenantId, 1);

      const reserve = (key: string, cost: number, reviewRunId: string | null = null) =>
        admin
          .query<{ id: string }>(
            `SELECT ${t('reserve_usage')}($1, $2, $3::uuid, $4, 1, $5) AS id`,
            [tenantId, accountId, reviewRunId, key, cost],
          )
          .then((result) => result.rows[0]?.id ?? '');
      const refusal = (promise: Promise<unknown>) =>
        promise.then(
          () => 'admitted',
          (error: unknown) => spendCapViolation(error) ?? String(error),
        );
      const spend = (reservationId: string, key: string, cost: number) =>
        admin.query(
          `INSERT INTO ${t('usage_events')}
             (tenant_id, reservation_id, kind, units, cost_micros, idempotency_key)
           VALUES ($1, $2, 'model', 0, $3, $4)`,
          [tenantId, reservationId, cost, key],
        );
      const settle = (reservationId: string) =>
        admin.query(
          `INSERT INTO ${t('usage_settlements')} (tenant_id, reservation_id, currency)
           VALUES ($1, $2, 'USD')`,
          [tenantId, reservationId],
        );
      const client = await admin.connect();
      await client.query(`SET search_path TO "${schema}", pg_catalog`);
      const headroom = (reservationId: string) =>
        readSpendHeadroom(client, tenantId, reservationId);

      try {
        // Per-run maximum: one reservation, then the run total across reservations.
        expect(await refusal(reserve('too-big', 3001))).toBe('run');
        const first = await reserve('run-1', 2000, runId);
        expect(await refusal(reserve('run-2', 1001, runId))).toBe('run');
        expect(await headroom(first)).toEqual({
          status: 'reserved',
          reservationRemainingMicros: 2000,
          runRemainingMicros: 3000,
          dailyRemainingMicros: 5000,
          monthlyRemainingMicros: 8000,
        });

        // Recorded usage shrinks the headroom snapshot; this is not a paid-call claim.
        await spend(first, 'e1', 1500);
        let room = await headroom(first);
        expect(room).toMatchObject({
          reservationRemainingMicros: 500,
          runRemainingMicros: 1500,
          dailyRemainingMicros: 3500,
        });
        expect(evaluateSpendGate(room, 500).allowed).toBe(true);
        expect(evaluateSpendGate(room, 501).reasons).toEqual(['reservation_exhausted']);

        // Lowering a cap is reflected in the next headroom snapshot.
        await admin.query(
          `UPDATE ${t('usage_ledger_accounts')} SET daily_cost_cap_micros = 1600 WHERE id = $1`,
          [accountId],
        );
        room = await headroom(first);
        expect(room.dailyRemainingMicros).toBe(100);
        expect(evaluateSpendGate(room, 200)).toMatchObject({
          allowed: false,
          reasons: ['daily_cap'],
        });
        // A full reservation still counts against the day while it is open.
        expect(await refusal(reserve('day-1', 1))).toBe('daily');

        // Settlement releases unused reserve back to the window at actual cost.
        await settle(first);
        expect((await headroom(first)).status).toBe('settled');
        expect(evaluateSpendGate(await headroom(first), 0).reasons).toEqual(['reservation_closed']);
        await admin.query(
          `UPDATE ${t('usage_ledger_accounts')} SET daily_cost_cap_micros = 5000 WHERE id = $1`,
          [accountId],
        );
        const second = await reserve('run-2b', 1500, runId);
        expect((await headroom(second)).runRemainingMicros).toBe(1500);
        expect(await refusal(reserve('day-2', 2001))).toBe('daily');
        const third = await reserve('day-3', 2000);

        // Monthly cap: the month counts every reservation admitted this month.
        await admin.query(
          `UPDATE ${t('usage_ledger_accounts')}
              SET daily_cost_cap_micros = NULL, monthly_cost_cap_micros = 5000 WHERE id = $1`,
          [accountId],
        );
        expect(await refusal(reserve('month-1', 1))).toBe('monthly');
        expect((await headroom(third)).monthlyRemainingMicros).toBe(2000);
        expect((await headroom(third)).dailyRemainingMicros).toBeNull();

        // Uncapped accounts keep balance-only admission; balance refusals are not caps.
        await admin.query(
          `UPDATE ${t('usage_ledger_accounts')}
              SET monthly_cost_cap_micros = NULL, run_max_cost_micros = NULL WHERE id = $1`,
          [accountId],
        );
        expect(await refusal(reserve('free-1', 10000))).toBe('admitted');
        expect(await refusal(reserve('broke', 10_000_000))).toContain(
          'insufficient monetary budget',
        );
        // Idempotent retries still return the original reservation.
        expect(await reserve('run-1', 1)).toBe(first);
        await expect(
          admin.query(
            `UPDATE ${t('usage_ledger_accounts')} SET run_max_cost_micros = -1 WHERE id = $1`,
            [accountId],
          ),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(headroom(randomUUID())).rejects.toMatchObject({ code: '23503' });

        // Historical/display metadata stays intact. Only the accounting window is
        // assigned by admission, even when a caller forges its past or future value.
        for (const [key, forgedWindow] of [
          ['caller-supplied-past', '2000-01-01T00:00:00Z'],
          ['caller-supplied-future', '2100-01-01T00:00:00Z'],
        ]) {
          const assignedTime = await admin.query<{
            current_window: boolean;
            created_at_preserved: boolean;
          }>(
            `INSERT INTO ${t('usage_reservations')}
               (tenant_id, account_id, idempotency_key, requested_units,
                requested_cost_micros, created_at, cap_window_at)
             VALUES ($1, $2, $3, 1, 1, '2000-01-01T00:00:00Z', $4)
             RETURNING cap_window_at BETWEEN now() - interval '1 minute'
                          AND now() + interval '1 minute' AS current_window,
                       created_at = '2000-01-01T00:00:00Z'::timestamptz AS created_at_preserved`,
            [tenantId, accountId, key, forgedWindow],
          );
          expect(assignedTime.rows).toEqual([{ current_window: true, created_at_preserved: true }]);
        }
        await expect(
          admin.query(
            `UPDATE ${t('usage_reservations')}
                SET cap_window_at = '2000-01-01T00:00:00Z' WHERE id = $1`,
            [second],
          ),
        ).rejects.toMatchObject({
          code: '23514',
          message: 'reservation admission time is immutable',
        });
        await expect(
          admin.query(
            `UPDATE ${t('usage_reservations')}
                SET created_at = '2000-01-01T00:00:00Z' WHERE id = $1`,
            [second],
          ),
        ).rejects.toMatchObject({
          code: '23514',
          message: 'reservation admission time is immutable',
        });

        // Synthetic historical setup in this owned disposable database only.
        // Disable the two named timestamp/transition guards for this fixture edit;
        // all other triggers stay active, and both guards are restored in finally.
        // Current-window commitments must not reduce an earlier window's headroom.
        const historicalPeer = await reserve('historical-peer', 200);
        await admin.query(
          `ALTER TABLE ${t('usage_reservations')}
             DISABLE TRIGGER usage_reservations_admission_time,
             DISABLE TRIGGER usage_reservations_transition_guard`,
        );
        try {
          await admin.query(
            `UPDATE ${t('usage_reservations')}
                SET cap_window_at = date_trunc('month', now() AT TIME ZONE 'UTC')
                      AT TIME ZONE 'UTC' - interval '1 day'
              WHERE id = ANY($1::uuid[])`,
            [[second, historicalPeer]],
          );
        } finally {
          await admin.query(
            `ALTER TABLE ${t('usage_reservations')}
               ENABLE TRIGGER usage_reservations_admission_time,
               ENABLE TRIGGER usage_reservations_transition_guard`,
          );
        }
        await spend(second, 'historical-usage', 400);
        await admin.query(
          `UPDATE ${t('usage_ledger_accounts')}
              SET daily_cost_cap_micros = 1000, monthly_cost_cap_micros = 2000
            WHERE id = $1`,
          [accountId],
        );
        expect(await headroom(second)).toEqual({
          status: 'reserved',
          reservationRemainingMicros: 1100,
          runRemainingMicros: null,
          dailyRemainingMicros: 400,
          monthlyRemainingMicros: 1400,
        });
        // Current-window admission still sees the current commitments.
        expect(await refusal(reserve('current-window-over-cap', 1))).toBe('daily');
      } finally {
        client.release();
      }

      // Neither configured caps nor retained accounting windows can be silently
      // removed by rollback. Clearing caps alone does not make rollback safe.
      const down = await readFile(
        new URL('../migrations/0049_spend_caps.down.sql', import.meta.url),
        'utf8',
      );
      const owner = await postgres.worker.connect();
      try {
        await owner.query('BEGIN');
        await owner.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
        await expect(owner.query(down)).rejects.toMatchObject({
          code: '23514',
          message: 'cannot discard configured spend caps',
        });
        await owner.query('ROLLBACK');
        const configured = await admin.query<{ daily_cost_cap_micros: string }>(
          `SELECT daily_cost_cap_micros FROM ${t('usage_ledger_accounts')} WHERE id = $1`,
          [accountId],
        );
        expect(configured.rows[0]?.daily_cost_cap_micros).toBe('1000');
        await admin.query(
          `UPDATE ${t('usage_ledger_accounts')}
              SET daily_cost_cap_micros = NULL, monthly_cost_cap_micros = NULL,
                  run_max_cost_micros = NULL WHERE id = $1`,
          [accountId],
        );
        await owner.query('BEGIN');
        await owner.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
        await expect(owner.query(down)).rejects.toMatchObject({
          code: '23514',
          message: 'cannot discard reservation cap windows',
        });
        await owner.query('ROLLBACK');
        const retained = await admin.query<{ count: string }>(
          `SELECT count(*) FROM ${t('usage_reservations')} WHERE cap_window_at IS NOT NULL`,
        );
        expect(Number(retained.rows[0]?.count)).toBeGreaterThan(0);
      } finally {
        owner.release();
      }
    } finally {
      await postgres.close();
    }
  });

  it('never admits two concurrent reservations over a cap at any isolation level', async () => {
    const postgres = await startDisposablePostgres();
    const { schema, admin } = postgres;
    const t = (name: string) => `"${schema}"."${name}"`;
    try {
      await runMigrations(postgres.worker, {
        directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
        schema,
      });
      const outcomes: Record<string, [string, string]> = {};
      for (const isolation of ['READ COMMITTED', 'REPEATABLE READ', 'SERIALIZABLE']) {
        const { tenantId, accountId } = await seedAccount(admin, t, 'daily_cost_cap_micros', 5000);
        const first = await admin.connect();
        const second = await admin.connect();
        try {
          for (const client of [first, second]) {
            await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);
            await client.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
          }
          const secondPid = (await second.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
            .rows[0]?.pid;
          const admit = (client: PoolClient, key: string) =>
            client.query(`SELECT reserve_usage($1, $2, NULL::uuid, $3, 1, 3000)`, [
              tenantId,
              accountId,
              key,
            ]);
          const firstOutcome = await outcome(admit(first, 'concurrent-1'));
          let secondSettled = false;
          const secondResult = outcome(admit(second, 'concurrent-2')).finally(() => {
            secondSettled = true;
          });
          // Hold the first transaction open until the second either finishes or
          // waits on the account row lock the first one still holds.
          for (let attempt = 0; !secondSettled; attempt += 1) {
            const waiting = await admin.query(
              `SELECT 1 FROM pg_catalog.pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'`,
              [secondPid],
            );
            if (waiting.rowCount === 1) break;
            if (attempt > 200) throw new Error('second admission neither settled nor waited');
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          await first.query(firstOutcome === 'admitted' ? 'COMMIT' : 'ROLLBACK');
          const secondOutcome = await secondResult;
          await second.query(secondOutcome === 'admitted' ? 'COMMIT' : 'ROLLBACK');
          outcomes[isolation] = [firstOutcome, secondOutcome];
        } finally {
          first.release();
          second.release();
        }
        const committed = await admin.query<{ admitted: string; cost: string }>(
          `SELECT count(*) AS admitted, COALESCE(SUM(reserved_cost_micros), 0) AS cost
             FROM ${t('usage_reservations')} WHERE tenant_id = $1`,
          [tenantId],
        );
        expect(Number(committed.rows[0]?.cost), isolation).toBeLessThanOrEqual(5000);
        expect(Number(committed.rows[0]?.admitted), isolation).toBeLessThanOrEqual(1);
      }
      // READ COMMITTED re-reads committed spend after the account lock and refuses
      // the second admission as a cap. Snapshot isolation levels would keep a stale
      // view of the window, so capped admission there fails closed for every caller.
      expect(outcomes).toEqual({
        'READ COMMITTED': ['admitted', 'cap:daily'],
        'REPEATABLE READ': ['55000', '55000'],
        SERIALIZABLE: ['55000', '55000'],
      });
    } finally {
      await postgres.close();
    }
  });

  it('isolates headroom and admission for a restricted tenant role', async () => {
    const postgres = await startDisposablePostgres();
    const { schema, admin } = postgres;
    const t = (name: string) => `"${schema}"."${name}"`;
    const role = `spend_tenant_${randomUUID().replaceAll('-', '')}`;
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
      const own = await seedAccount(admin, t, 'daily_cost_cap_micros', 5000);
      const other = await seedAccount(admin, t, 'daily_cost_cap_micros', 5000);
      const otherReservation = (
        await admin.query<{ id: string }>(
          `SELECT ${t('reserve_usage')}($1, $2, NULL::uuid, 'other-1', 1, 1000) AS id`,
          [other.tenantId, other.accountId],
        )
      ).rows[0]?.id;
      const client = await admin.connect();
      const scoped = async <T>(tenant: string | null, use: () => Promise<T>) => {
        await client.query('BEGIN');
        try {
          await client.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
          await client.query(`SET LOCAL ROLE ${role}`);
          if (tenant !== null)
            await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
          const result = await use();
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      };
      const reserve = (tenant: string, account: string, key: string, cost: number) =>
        client
          .query<{ id: string }>(`SELECT reserve_usage($1, $2, NULL::uuid, $3, 1, $4) AS id`, [
            tenant,
            account,
            key,
            cost,
          ])
          .then((result) => result.rows[0]?.id ?? '');
      try {
        const identity = await scoped(own.tenantId, () =>
          client.query('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user'),
        );
        expect(identity.rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);

        // Own tenant: capped admission, cap refusal and headroom all work under RLS.
        const mine = await scoped(own.tenantId, () =>
          reserve(own.tenantId, own.accountId, 'own-1', 3000),
        );
        expect(
          await outcome(
            scoped(own.tenantId, () => reserve(own.tenantId, own.accountId, 'own-2', 2001)),
          ),
        ).toBe('cap:daily');
        expect(
          await scoped(own.tenantId, () => readSpendHeadroom(client, own.tenantId, mine)),
        ).toEqual({
          status: 'reserved',
          reservationRemainingMicros: 3000,
          runRemainingMicros: null,
          dailyRemainingMicros: 5000,
          monthlyRemainingMicros: null,
        });
        // Another tenant's committed spend is invisible and never counted here.
        expect(
          await outcome(
            scoped(own.tenantId, () => reserve(own.tenantId, own.accountId, 'own-3', 2000)),
          ),
        ).toBe('admitted');
        expect(
          (await scoped(own.tenantId, () => readSpendHeadroom(client, own.tenantId, mine)))
            .dailyRemainingMicros,
        ).toBe(3000);

        // Another tenant's account or reservation is refused, whichever tenant id
        // the caller claims, and without a tenant context nothing is reachable.
        expect(
          await outcome(
            scoped(own.tenantId, () => reserve(other.tenantId, other.accountId, 'x-1', 1)),
          ),
        ).toBe('23503');
        expect(
          await outcome(
            scoped(own.tenantId, () => reserve(own.tenantId, other.accountId, 'x-2', 1)),
          ),
        ).toBe('23503');
        expect(
          await outcome(
            scoped(own.tenantId, () =>
              readSpendHeadroom(client, other.tenantId, otherReservation ?? ''),
            ),
          ),
        ).toBe('23503');
        expect(
          await outcome(
            scoped(own.tenantId, () =>
              readSpendHeadroom(client, own.tenantId, otherReservation ?? ''),
            ),
          ),
        ).toBe('23503');
        expect(
          await outcome(scoped(null, () => readSpendHeadroom(client, own.tenantId, mine))),
        ).toBe('42501');
        expect(
          await outcome(scoped(null, () => reserve(own.tenantId, own.accountId, 'no-context', 1))),
        ).toBe('42501');
      } finally {
        client.release();
      }
      const totals = await admin.query<{ tenant_id: string; cost: string }>(
        `SELECT tenant_id, SUM(reserved_cost_micros) AS cost FROM ${t('usage_reservations')}
          GROUP BY tenant_id`,
      );
      expect(Object.fromEntries(totals.rows.map((row) => [row.tenant_id, row.cost]))).toEqual({
        [own.tenantId]: '5000',
        [other.tenantId]: '1000',
      });
    } finally {
      await postgres.close();
    }
  });

  it('matches the reference cap accounting on a mixed multi-tenant dataset', async () => {
    const postgres = await startDisposablePostgres();
    const { schema, admin } = postgres;
    const t = (name: string) => `"${schema}"."${name}"`;
    try {
      await runMigrations(postgres.worker, {
        directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
        schema,
      });
      const big = 1_000_000_000;
      const a = await seedAccount(admin, t, 'daily_cost_cap_micros', big);
      const b = await seedAccount(admin, t, 'daily_cost_cap_micros', big);
      const [runA = '', runB = ''] = await seedReviewRuns(admin, t, a.tenantId, 2);
      const setCaps = (daily: number | null, monthly: number | null, run: number | null) =>
        admin.query(
          `UPDATE ${t('usage_ledger_accounts')}
              SET daily_cost_cap_micros = $2, monthly_cost_cap_micros = $3,
                  run_max_cost_micros = $4 WHERE id = $1`,
          [a.accountId, daily, monthly, run],
        );
      await setCaps(big, big, big);

      type Close = 'open' | 'settle' | 'release';
      type Shift = 'now' | 'day' | 'month';
      const plan: [string, number, string | null, number[], Close, Shift][] = [
        ['open-empty', 300, runA, [], 'open', 'now'],
        ['open-partial', 500, runA, [120, 30], 'open', 'now'],
        ['open-full', 200, null, [200], 'open', 'now'],
        ['settled-run', 400, runA, [250], 'settle', 'now'],
        ['settled-free', 350, null, [], 'settle', 'now'],
        ['released-run', 600, runB, [100], 'release', 'now'],
        ['open-run-b', 700, runB, [70], 'open', 'now'],
        ['day-open', 800, runA, [40], 'open', 'day'],
        ['day-settled', 900, null, [600], 'settle', 'day'],
        ['month-open', 1000, runA, [10], 'open', 'month'],
        ['month-released', 1100, runB, [500], 'release', 'month'],
      ];
      const ids: Record<string, string> = {};
      for (const [key, cost, run, events, close] of plan) {
        const id = (
          await admin.query<{ id: string }>(
            `SELECT ${t('reserve_usage')}($1, $2, $3::uuid, $4, 1, $5) AS id`,
            [a.tenantId, a.accountId, run, key, cost],
          )
        ).rows[0]?.id;
        ids[key] = id ?? '';
        for (const [index, micros] of events.entries()) {
          await admin.query(
            `INSERT INTO ${t('usage_events')}
               (tenant_id, reservation_id, review_run_id, kind, units, cost_micros, idempotency_key)
             VALUES ($1, $2, $3, 'model', 0, $4, $5)`,
            [a.tenantId, id, run, micros, `${key}-event-${index}`],
          );
        }
        if (close === 'settle') {
          await admin.query(
            `INSERT INTO ${t('usage_settlements')} (tenant_id, reservation_id, currency)
             VALUES ($1, $2, 'USD')`,
            [a.tenantId, id],
          );
        } else if (close === 'release') {
          await admin.query(
            `UPDATE ${t('usage_reservations')} SET status = 'released', closed_at = now()
              WHERE id = $1`,
            [id],
          );
        }
      }
      // Another tenant's reservations and events share no accounting with tenant A.
      for (const [key, cost, used] of [
        ['b-open', 5000, 4000],
        ['b-other', 6000, 0],
      ] as const) {
        const id = (
          await admin.query<{ id: string }>(
            `SELECT ${t('reserve_usage')}($1, $2, NULL::uuid, $3, 1, $4) AS id`,
            [b.tenantId, b.accountId, key, cost],
          )
        ).rows[0]?.id;
        if (used > 0)
          await admin.query(
            `INSERT INTO ${t('usage_events')}
               (tenant_id, reservation_id, kind, units, cost_micros, idempotency_key)
             VALUES ($1, $2, 'model', 0, $3, $4)`,
            [b.tenantId, id, used, `${key}-event`],
          );
      }
      // Synthetic historical windows in this owned disposable database only.
      await admin.query(
        `ALTER TABLE ${t('usage_reservations')}
           DISABLE TRIGGER usage_reservations_admission_time,
           DISABLE TRIGGER usage_reservations_transition_guard`,
      );
      try {
        for (const [key, , , , , shift] of plan) {
          if (shift === 'now') continue;
          await admin.query(
            `UPDATE ${t('usage_reservations')}
                SET cap_window_at = date_trunc($2, now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
                                    - interval '1 hour'
              WHERE id = $1`,
            [ids[key], shift],
          );
        }
      } finally {
        await admin.query(
          `ALTER TABLE ${t('usage_reservations')}
             ENABLE TRIGGER usage_reservations_admission_time,
             ENABLE TRIGGER usage_reservations_transition_guard`,
        );
      }

      // The pre-index formulation: aggregate every tenant event, then join.
      const reference = async (
        since: string | null,
        until: string | null,
        run: string | null,
        exclude: string | null,
      ) =>
        Number(
          (
            await admin.query<{ committed: string }>(
              `SELECT COALESCE(SUM(CASE WHEN r.status = 'reserved'
                                        THEN GREATEST(r.reserved_cost_micros, COALESCE(e.cost, 0))
                                        ELSE COALESCE(e.cost, 0) END), 0)::bigint AS committed
                 FROM ${t('usage_reservations')} r
                 LEFT JOIN (SELECT reservation_id, SUM(cost_micros) AS cost
                              FROM ${t('usage_events')} WHERE tenant_id = $1
                             GROUP BY reservation_id) e ON e.reservation_id = r.id
                WHERE r.tenant_id = $1 AND r.account_id = $2
                  AND ($3::timestamptz IS NULL OR r.cap_window_at >= $3)
                  AND ($4::timestamptz IS NULL OR r.cap_window_at < $4)
                  AND ($5::uuid IS NULL OR r.review_run_id = $5)
                  AND ($6::uuid IS NULL OR r.id <> $6)`,
              [a.tenantId, a.accountId, since, until, run, exclude],
            )
          ).rows[0]?.committed,
        );
      const windows = async (at: string | null) =>
        (
          await admin.query<{ d0: string; d1: string; m0: string; m1: string }>(
            `SELECT (date_trunc('day', w AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::text AS d0,
                    ((date_trunc('day', w AT TIME ZONE 'UTC') + interval '1 day')
                       AT TIME ZONE 'UTC')::text AS d1,
                    (date_trunc('month', w AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')::text AS m0,
                    ((date_trunc('month', w AT TIME ZONE 'UTC') + interval '1 month')
                       AT TIME ZONE 'UTC')::text AS m1
               FROM (SELECT COALESCE($1::timestamptz, now()) AS w) s`,
            [at],
          )
        ).rows[0] ?? { d0: '', d1: '', m0: '', m1: '' };

      const client = await admin.connect();
      await client.query(`SET search_path TO "${schema}", pg_catalog`);
      try {
        const caps = { daily: 50_000, monthly: 60_000, run: 70_000 };
        await setCaps(caps.daily, caps.monthly, caps.run);
        const reservations = await admin.query<{
          id: string;
          status: string;
          review_run_id: string | null;
          cap_window_at: string;
          reserved: string;
          used: string;
        }>(
          `SELECT r.id, r.status, r.review_run_id, r.cap_window_at::text,
                  r.reserved_cost_micros AS reserved,
                  (SELECT COALESCE(SUM(cost_micros), 0) FROM ${t('usage_events')} e
                    WHERE e.reservation_id = r.id) AS used
             FROM ${t('usage_reservations')} r WHERE r.tenant_id = $1`,
          [a.tenantId],
        );
        expect(reservations.rowCount).toBe(plan.length);
        let compared = 0;
        for (const row of reservations.rows) {
          const actual = await readSpendHeadroom(client, a.tenantId, row.id);
          if (row.status !== 'reserved') {
            expect(actual.reservationRemainingMicros).toBe(0);
            continue;
          }
          const w = await windows(row.cap_window_at);
          const used = Number(row.used);
          const runCommitted =
            row.review_run_id === null ? 0 : await reference(null, null, row.review_run_id, row.id);
          expect(actual, row.id).toEqual({
            status: 'reserved',
            reservationRemainingMicros: Math.max(Number(row.reserved) - used, 0),
            runRemainingMicros: Math.max(caps.run - used - runCommitted, 0),
            dailyRemainingMicros: Math.max(
              caps.daily - (await reference(w.d0, w.d1, null, row.id)) - used,
              0,
            ),
            monthlyRemainingMicros: Math.max(
              caps.monthly - (await reference(w.m0, w.m1, null, row.id)) - used,
              0,
            ),
          });
          compared += 1;
        }
        expect(compared).toBe(6);

        // Admission: each cap admits exactly the reference headroom and not one micro more.
        const now = await windows(null);
        const probe = async (key: string, cost: number, run: string | null) => {
          await client.query('BEGIN');
          try {
            return await outcome(
              client.query(`SELECT reserve_usage($1, $2, $3::uuid, $4, 1, $5)`, [
                a.tenantId,
                a.accountId,
                run,
                key,
                cost,
              ]),
            );
          } finally {
            await client.query('ROLLBACK');
          }
        };
        const day = await reference(now.d0, now.d1, null, null);
        const month = await reference(now.m0, now.m1, null, null);
        const run = await reference(null, null, runA, null);
        // On the first UTC day of a month the "previous day" rows fall in the previous month.
        expect([day, month, run]).toEqual([2050, now.d0 === now.m0 ? 2050 : 3450, 2850]);
        for (const [daily, monthly, runCap, room, kind, runId] of [
          [day + 10, null, null, 10, 'daily', null],
          [null, month + 10, null, 10, 'monthly', null],
          [day + 10, month + 20, null, 10, 'daily', null],
          [day + 30, month + 20, null, 20, 'monthly', null],
          [null, null, run + 10, 10, 'run', runA],
        ] as const) {
          await setCaps(daily, monthly, runCap);
          expect(await probe(`fits-${kind}`, room, runId)).toBe('admitted');
          expect(await probe(`over-${kind}`, room + 1, runId)).toBe(`cap:${kind}`);
        }
      } finally {
        client.release();
      }
    } finally {
      await postgres.close();
    }
  });

  it('preserves legacy created_at and assigns one migration-time accounting anchor', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ctr-spend-legacy-'));
    const source = fileURLToPath(new URL('../migrations/', import.meta.url));
    try {
      for (const migration of discoverMigrations(source).filter((item) => item.version < '0049')) {
        await copyFile(join(source, migration.name), join(directory, migration.name));
      }
      const postgres = await startDisposablePostgres();
      const { schema, admin } = postgres;
      const t = (name: string) => `"${schema}"."${name}"`;
      try {
        await runMigrations(postgres.worker, { directory, schema });
        const tenantId = randomUUID();
        await admin.query(
          `INSERT INTO ${t('tenants')} (id, slug, name) VALUES ($1, $2, 'Legacy')`,
          [tenantId, `legacy-${tenantId}`],
        );
        const account = await admin.query<{ id: string }>(
          `INSERT INTO ${t('usage_ledger_accounts')}
             (tenant_id, review_unit_balance, monetary_balance_micros, safety_reserve_units)
           VALUES ($1, 1000, 1000000, 0) RETURNING id`,
          [tenantId],
        );
        await admin.query(
          `INSERT INTO ${t('usage_reservations')}
             (tenant_id, account_id, idempotency_key, requested_units,
              requested_cost_micros, created_at)
           VALUES ($1, $2, 'legacy-past', 1, 10, '2000-01-01T00:00:00Z'),
                  ($1, $2, 'legacy-future', 1, 20, '2100-01-01T00:00:00Z')`,
          [tenantId, account.rows[0]?.id],
        );
        await admin.query(
          `UPDATE ${t('usage_reservations')} SET status = 'released', closed_at = now()
            WHERE idempotency_key = 'legacy-past'`,
        );
        await runMigrations(postgres.worker, { directory: source, schema });
        const transitionGuard = await admin.query<{ tgenabled: string }>(
          `SELECT tgenabled FROM pg_catalog.pg_trigger
            WHERE tgrelid = $1::regclass AND tgname = 'usage_reservations_transition_guard'`,
          [t('usage_reservations')],
        );
        expect(transitionGuard.rows).toEqual([{ tgenabled: 'O' }]);
        const anchorCatalog = await admin.query<{
          atthasmissing: boolean;
          missing_value: string | null;
          relforcerowsecurity: boolean;
        }>(
          `SELECT a.atthasmissing, a.attmissingval::text AS missing_value,
                  c.relforcerowsecurity
             FROM pg_catalog.pg_attribute a
             JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
            WHERE a.attrelid = $1::regclass AND a.attname = 'cap_window_at'`,
          [t('usage_reservations')],
        );
        expect(anchorCatalog.rows).toEqual([
          { atthasmissing: false, missing_value: null, relforcerowsecurity: true },
        ]);
        const preserved = await admin.query<{
          idempotency_key: string;
          created_at_preserved: boolean;
          migration_anchor: boolean;
          status: string;
        }>(
          `SELECT idempotency_key, status,
                  created_at = CASE idempotency_key
                    WHEN 'legacy-past' THEN '2000-01-01T00:00:00Z'::timestamptz
                    ELSE '2100-01-01T00:00:00Z'::timestamptz END AS created_at_preserved,
                  cap_window_at = (SELECT applied_at FROM ${t('schema_migrations')}
                                    WHERE version = '0049') AS migration_anchor
             FROM ${t('usage_reservations')} ORDER BY idempotency_key`,
        );
        expect(preserved.rows).toEqual([
          {
            idempotency_key: 'legacy-future',
            created_at_preserved: true,
            migration_anchor: true,
            status: 'reserved',
          },
          {
            idempotency_key: 'legacy-past',
            created_at_preserved: true,
            migration_anchor: true,
            status: 'released',
          },
        ]);
      } finally {
        await postgres.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('reverses the exact catalog only with an empty reservation and cap fixture', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ctr-spend-empty-inverse-'));
    const source = fileURLToPath(new URL('../migrations/', import.meta.url));
    try {
      for (const migration of discoverMigrations(source).filter((item) => item.version < '0049')) {
        for (const name of [migration.name, migration.name.replace(/\.sql$/, '.down.sql')]) {
          await copyFile(join(source, name), join(directory, name));
        }
      }
      await withMigrationFixture(directory, async (fixture) => {
        await fixture.up();
        const previous = await fixture.catalog();
        for (const name of ['0049_spend_caps.sql', '0049_spend_caps.down.sql']) {
          await copyFile(join(source, name), join(directory, name));
        }
        await fixture.up();
        const applied = await fixture.catalog();
        await fixture.down(1);
        expect(await fixture.catalog()).toEqual(previous);
        await fixture.up();
        expect(await fixture.catalog()).toEqual(applied);
        await fixture.down(1);
        expect(await fixture.catalog()).toEqual(previous);
        const columns = await fixture.admin.query(
          `SELECT 1 FROM information_schema.columns
            WHERE table_schema = $1 AND table_name = 'usage_ledger_accounts'
              AND column_name LIKE '%cap%'`,
          [fixture.schema],
        );
        expect(columns.rowCount).toBe(0);

        // Balance-only admission still works after the successful empty inverse.
        const t = (name: string) => `"${fixture.schema}"."${name}"`;
        const tenantId = randomUUID();
        await fixture.admin.query(
          `INSERT INTO ${t('tenants')} (id, slug, name) VALUES ($1, $2, 'After down')`,
          [tenantId, `after-down-${tenantId}`],
        );
        const account = await fixture.admin.query<{ id: string }>(
          `INSERT INTO ${t('usage_ledger_accounts')}
             (tenant_id, review_unit_balance, monetary_balance_micros, safety_reserve_units)
           VALUES ($1, 1000, 1000000, 0) RETURNING id`,
          [tenantId],
        );
        const admitted = await fixture.admin.query<{ id: string }>(
          `SELECT ${t('reserve_usage')}($1, $2, NULL::uuid, 'after-down', 1, 1) AS id`,
          [tenantId, account.rows[0]?.id],
        );
        expect(admitted.rows[0]?.id).toMatch(/^[0-9a-f-]{36}$/);
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
