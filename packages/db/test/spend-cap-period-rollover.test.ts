import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { evaluateSpendGate } from '@ctr/core';
import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrations.js';
import { readSpendHeadroom, spendCapViolation } from '../src/spend-caps.js';
import { startDisposablePostgres } from './support/disposable-postgres.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

async function seedAccount(
  admin: Pool,
  t: (name: string) => string,
  daily: number,
  monthly: number,
) {
  const tenantId = randomUUID();
  await admin.query(`INSERT INTO ${t('tenants')} (id, slug, name) VALUES ($1, $2, 'Rollover')`, [
    tenantId,
    `rollover-${tenantId}`,
  ]);
  const account = await admin.query<{ id: string }>(
    `INSERT INTO ${t('usage_ledger_accounts')}
       (tenant_id, review_unit_balance, monetary_balance_micros, safety_reserve_units,
        daily_cost_cap_micros, monthly_cost_cap_micros)
     VALUES ($1, 1000, 100000000, 0, $2, $3) RETURNING id`,
    [tenantId, daily, monthly],
  );
  return { tenantId, accountId: account.rows[0]?.id ?? '' };
}

function committedCost(reserved: number, used: number, status: string): number {
  return status === 'reserved' ? Math.max(reserved, used) : used;
}

describe.skipIf(!enabled)('spend cap period rollover', () => {
  it('uses identical UTC day and month accounting across session time zones', async () => {
    const postgres = await startDisposablePostgres();
    const { schema, admin } = postgres;
    const t = (name: string) => `"${schema}"."${name}"`;
    try {
      await runMigrations(postgres.worker, {
        directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
        schema,
      });

      const historical = await seedAccount(admin, t, 10_000, 10_000);
      const reserve = async (
        tenantId: string,
        accountId: string,
        key: string,
        cost: number,
        timezone = 'UTC',
      ) => {
        const client = await admin.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
          await client.query("SELECT set_config('TimeZone', $1, true)", [timezone]);
          if (timezone === 'America/Los_Angeles' || timezone === 'Pacific/Kiritimati') {
            const localDate = await client.query<{ day: string }>(
              `SELECT ('2026-03-16T00:00:00Z'::timestamptz)::date::text AS day`,
            );
            expect(localDate.rows[0]?.day).toBe(
              timezone === 'America/Los_Angeles' ? '2026-03-15' : '2026-03-16',
            );
          }
          const result = await client.query<{ id: string }>(
            `SELECT reserve_usage($1, $2, NULL::uuid, $3, 1, $4) AS id`,
            [tenantId, accountId, key, cost],
          );
          await client.query('COMMIT');
          return result.rows[0]?.id ?? '';
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          client.release();
        }
      };
      const refusal = async (promise: Promise<unknown>) =>
        promise.then(
          () => 'admitted',
          (error: unknown) => {
            const cap = spendCapViolation(error);
            return cap === undefined ? String(error) : `cap:${cap}`;
          },
        );
      const historicalIds: Record<string, string> = {};
      historicalIds['mid-before'] = await reserve(
        historical.tenantId,
        historical.accountId,
        'mid-before',
        700,
      );
      historicalIds['mid-at'] = await reserve(
        historical.tenantId,
        historical.accountId,
        'mid-at',
        700,
      );
      historicalIds['mid-peer'] = await reserve(
        historical.tenantId,
        historical.accountId,
        'mid-peer',
        200,
      );
      historicalIds['month-before'] = await reserve(
        historical.tenantId,
        historical.accountId,
        'month-before',
        800,
      );
      historicalIds['month-at'] = await reserve(
        historical.tenantId,
        historical.accountId,
        'month-at',
        900,
      );
      await admin.query(
        `ALTER TABLE ${t('usage_reservations')}
           DISABLE TRIGGER usage_reservations_admission_time,
           DISABLE TRIGGER usage_reservations_transition_guard`,
      );
      try {
        await admin.query(
          `UPDATE ${t('usage_reservations')}
              SET cap_window_at = CASE id
                WHEN $1::uuid THEN '2026-03-15T23:59:59.999Z'::timestamptz
                WHEN $2::uuid THEN '2026-03-16T00:00:00Z'::timestamptz
                WHEN $3::uuid THEN '2026-03-15T12:00:00Z'::timestamptz
                WHEN $4::uuid THEN '2026-03-31T23:59:59.999Z'::timestamptz
                WHEN $5::uuid THEN '2026-04-01T00:00:00Z'::timestamptz END
            WHERE id = ANY($6::uuid[])`,
          [
            historicalIds['mid-before'],
            historicalIds['mid-at'],
            historicalIds['mid-peer'],
            historicalIds['month-before'],
            historicalIds['month-at'],
            Object.values(historicalIds),
          ],
        );
      } finally {
        await admin.query(
          `ALTER TABLE ${t('usage_reservations')}
             ENABLE TRIGGER usage_reservations_admission_time,
             ENABLE TRIGGER usage_reservations_transition_guard`,
        );
      }
      await admin.query(
        `UPDATE ${t('usage_ledger_accounts')}
            SET daily_cost_cap_micros = 1000, monthly_cost_cap_micros = 3000
          WHERE id = $1`,
        [historical.accountId],
      );

      const historicalReader = await admin.connect();
      try {
        await historicalReader.query(`SET search_path TO "${schema}", pg_catalog`);
        await historicalReader.query("SET TIME ZONE 'Pacific/Honolulu'");
        const beforeMid = await readSpendHeadroom(
          historicalReader,
          historical.tenantId,
          historicalIds['mid-before']!,
        );
        const atMid = await readSpendHeadroom(
          historicalReader,
          historical.tenantId,
          historicalIds['mid-at']!,
        );
        const beforeMonth = await readSpendHeadroom(
          historicalReader,
          historical.tenantId,
          historicalIds['month-before']!,
        );
        const atMonth = await readSpendHeadroom(
          historicalReader,
          historical.tenantId,
          historicalIds['month-at']!,
        );
        // Independent integer totals: day usage resets; March monthly usage persists.
        expect(beforeMid.dailyRemainingMicros).toBe(800);
        expect(beforeMid.monthlyRemainingMicros).toBe(1300);
        expect(atMid.dailyRemainingMicros).toBe(1000);
        expect(atMid.monthlyRemainingMicros).toBe(1300);
        expect(beforeMonth.dailyRemainingMicros).toBe(1000);
        expect(beforeMonth.monthlyRemainingMicros).toBe(1400);
        expect(atMonth.dailyRemainingMicros).toBe(1000);
        expect(atMonth.monthlyRemainingMicros).toBe(3000);
        expect(evaluateSpendGate(atMid, 700).allowed).toBe(true);
        expect(evaluateSpendGate(atMid, 701).reasons).toContain('reservation_exhausted');
      } finally {
        historicalReader.release();
      }

      const live = await seedAccount(admin, t, 1000, 2000);
      const first = await reserve(live.tenantId, live.accountId, 'utc-400', 400, 'UTC');
      const second = await reserve(
        live.tenantId,
        live.accountId,
        'west-600',
        600,
        'America/Los_Angeles',
      );
      expect(
        await refusal(reserve(live.tenantId, live.accountId, 'east-over', 1, 'Pacific/Kiritimati')),
      ).toMatch(/^cap:daily$/);

      const liveReader = await admin.connect();
      try {
        await liveReader.query(`SET search_path TO "${schema}", pg_catalog`);
        const utcHeadroom = await readSpendHeadroom(liveReader, live.tenantId, first);
        await liveReader.query("SET TIME ZONE 'Pacific/Kiritimati'");
        const eastHeadroom = await readSpendHeadroom(liveReader, live.tenantId, second);
        // Current headroom is checked against a separately accumulated integer ledger.
        const currentRows = await admin.query<{ reserved: string; used: string; status: string }>(
          `SELECT reserved_cost_micros::text AS reserved,
                  COALESCE((SELECT SUM(cost_micros) FROM ${t('usage_events')} e
                             WHERE e.reservation_id = r.id), 0)::text AS used, r.status
             FROM ${t('usage_reservations')} r WHERE r.id = ANY($1::uuid[])`,
          [[first, second]],
        );
        const currentCommitted = currentRows.rows.reduce(
          (sum, row) => sum + committedCost(Number(row.reserved), Number(row.used), row.status),
          0,
        );
        expect(currentCommitted).toBe(1000);
        expect(utcHeadroom.dailyRemainingMicros).toBe(400);
        expect(eastHeadroom.dailyRemainingMicros).toBe(600);
        expect(evaluateSpendGate(utcHeadroom, 400).allowed).toBe(true);
        expect(evaluateSpendGate(utcHeadroom, 401).reasons).toContain('daily_cap');

        // A closed reservation contributes actual usage, releases unused reserve,
        // and continues to count toward monthly usage across a later day.
        await admin.query(
          `INSERT INTO ${t('usage_events')}
             (tenant_id, reservation_id, kind, units, cost_micros, idempotency_key)
           VALUES ($1, $2, 'model', 0, 250, 'closed-actual')`,
          [live.tenantId, first],
        );
        await admin.query(
          `INSERT INTO ${t('usage_settlements')} (tenant_id, reservation_id, currency)
           VALUES ($1, $2, 'USD')`,
          [live.tenantId, first],
        );
        const afterClose = await readSpendHeadroom(liveReader, live.tenantId, second);
        expect(afterClose.dailyRemainingMicros).toBe(750);
        expect(afterClose.monthlyRemainingMicros).toBe(1750);
        expect(
          evaluateSpendGate(await readSpendHeadroom(liveReader, live.tenantId, first), 0).reasons,
        ).toContain('reservation_closed');
        const third = await reserve(live.tenantId, live.accountId, 'exact-after-close', 150, 'UTC');
        expect(third).toBeTruthy();
        expect(await refusal(reserve(live.tenantId, live.accountId, 'over-after-close', 1))).toBe(
          'cap:daily',
        );
      } finally {
        liveReader.release();
      }

      const other = await seedAccount(admin, t, 1000, 2000);
      await reserve(other.tenantId, other.accountId, 'other-tenant-same-amounts', 1000);
      expect(await refusal(reserve(live.tenantId, live.accountId, 'still-over', 1))).toBe(
        'cap:daily',
      );
      const tenantTotal = await admin.query<{ total: string }>(
        `SELECT COALESCE(SUM(CASE WHEN r.status = 'reserved'
                                  THEN GREATEST(r.reserved_cost_micros, COALESCE(e.used, 0))
                                  ELSE COALESCE(e.used, 0) END), 0)::text AS total
           FROM ${t('usage_reservations')} r
           LEFT JOIN (SELECT reservation_id, SUM(cost_micros) AS used
                        FROM ${t('usage_events')} WHERE tenant_id = $1 GROUP BY reservation_id) e
             ON e.reservation_id = r.id
          WHERE r.tenant_id = $1`,
        [live.tenantId],
      );
      expect(Number(tenantTotal.rows[0]?.total)).toBe(1000);
      expect(other.tenantId).not.toBe(live.tenantId);
    } finally {
      await postgres.close();
    }
  });
});
