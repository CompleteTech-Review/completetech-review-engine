import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { settleSupersededReservations } from '../src/superseded-reservations.js';
import type { TenantDatabase } from '../src/tenant-database.js';
import { withMigrationFixture } from './support/migration-fixture.js';
import { insertStep, matrixSteps } from './support/tenant-table-matrix-fixtures.js';

const directory = fileURLToPath(new URL('../migrations/', import.meta.url));
const enabled = Boolean(process.env['CTR_FIXTURE_TESTS']);

it('requires an explicit confirmation before opening a transaction', async () => {
  let called = false;
  const db = {
    transaction: () => {
      called = true;
      throw new Error('unexpected');
    },
  } as unknown as TenantDatabase;
  await expect(
    settleSupersededReservations(db, {
      tenantId: randomUUID(),
      runId: randomUUID(),
      headSha: 'a'.repeat(40),
      usageComplete: false,
    }),
  ).rejects.toThrow();
  expect(called).toBe(false);
});

describe.runIf(enabled)('superseded reservation settlement on PostgreSQL', () => {
  it('settles drained usage once, isolates runs and tenants, and refuses invalid requests', async () => {
    await withMigrationFixture(directory, async (f) => {
      await f.up();
      const tenant = randomUUID();
      const foreign = randomUUID();
      const graph = matrixSteps(tenant, 81231);
      const row = (table: string) => graph.find((step) => step.table === table)!.row;
      const client = await f.admin.connect();
      try {
        await client.query(`SET search_path TO "${f.schema}", public`);
        for (const table of [
          'tenants',
          'organizations',
          'installations',
          'repositories',
          'pull_requests',
          'commit_snapshots',
          'review_runs',
        ]) {
          await client.query(insertStep(graph.find((step) => step.table === table)!));
        }
        await client.query(insertStep(matrixSteps(foreign, 81232)[0]!));
        const run = String(row('review_runs')['id']);
        const head = String(row('review_runs')['head_sha']);
        const snapshot = randomUUID();
        const otherRun = randomUUID();
        const otherHead = 'b'.repeat(40);
        await client.query(
          insertStep({
            table: 'commit_snapshots',
            row: { ...row('commit_snapshots'), id: snapshot, head_sha: otherHead },
          }),
        );
        await client.query(
          insertStep({
            table: 'review_runs',
            row: {
              ...row('review_runs'),
              id: otherRun,
              commit_snapshot_id: snapshot,
              head_sha: otherHead,
            },
          }),
        );
        await client.query("UPDATE review_runs SET status='cancelled' WHERE id=$1", [run]);
        const account = (
          await client.query<{ id: string }>(
            `INSERT INTO usage_ledger_accounts (tenant_id,review_unit_balance,monetary_balance_micros,safety_reserve_units) VALUES ($1,100,1000,0) RETURNING id`,
            [tenant],
          )
        ).rows[0]!.id;
        const reserve = async (r: string, key: string) =>
          (
            await client.query<{ id: string }>(`SELECT reserve_usage($1,$2,$3,$4,10,100) AS id`, [
              tenant,
              account,
              r,
              key,
            ])
          ).rows[0]!.id;
        const unused = await reserve(run, 'unused');
        const partial = await reserve(run, 'partial');
        const closed = await reserve(run, 'closed');
        const other = await reserve(otherRun, 'other');
        await client.query(
          `INSERT INTO usage_events (tenant_id,reservation_id,review_run_id,kind,units,cost_micros,idempotency_key) VALUES ($1,$2,$3,'model',3,30,'usage')`,
          [tenant, partial, run],
        );
        await client.query(
          `INSERT INTO usage_settlements (tenant_id,reservation_id,currency) VALUES ($1,$2,'USD')`,
          [tenant, closed],
        );
        const db: TenantDatabase = {
          async transaction<T>(
            _tenant: string,
            operation: Parameters<TenantDatabase['transaction']>[1],
          ): Promise<T> {
            const c = await f.admin.connect();
            try {
              await c.query('BEGIN');
              await c.query(`SET LOCAL search_path TO "${f.schema}", public`);
              const result = await operation(c);
              await c.query('COMMIT');
              return result as T;
            } catch (error) {
              await c.query('ROLLBACK');
              throw error;
            } finally {
              c.release();
            }
          },
          async close() {},
        };
        const input = { tenantId: tenant, runId: run, headSha: head, usageComplete: true };
        for (const invalid of [
          { ...input, tenantId: foreign },
          { ...input, headSha: otherHead },
          { ...input, runId: otherRun, headSha: otherHead },
        ]) {
          await expect(settleSupersededReservations(db, invalid)).rejects.toThrow();
        }
        expect(
          (await client.query(`SELECT count(*)::int AS n FROM usage_settlements`)).rows[0].n,
        ).toBe(1);
        const failingDb: TenantDatabase = {
          ...db,
          transaction: (tenantId, operation) =>
            db.transaction(tenantId, async (queries) => {
              await operation(queries);
              throw new Error('injected failure');
            }),
        };
        await expect(settleSupersededReservations(failingDb, input)).rejects.toThrow(
          'injected failure',
        );
        expect(
          (await client.query(`SELECT count(*)::int AS n FROM usage_settlements`)).rows[0].n,
        ).toBe(1);
        const retries = await Promise.all([
          settleSupersededReservations(db, input),
          settleSupersededReservations(db, input),
        ]);
        expect(retries.flat().filter((r) => r.action === 'settled')).toHaveLength(2);
        for (const result of retries) {
          expect(result).toContainEqual(
            expect.objectContaining({
              reservationId: closed,
              status: 'settled',
              action: 'already_closed',
              settlementId: expect.any(String),
            }),
          );
        }
        const settlements = await client.query(
          `SELECT reservation_id,settled_units::text,released_units::text,settled_cost_micros::text,released_cost_micros::text FROM usage_settlements WHERE tenant_id=$1`,
          [tenant],
        );
        expect(settlements.rows).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              reservation_id: unused,
              settled_units: '0.0000',
              released_units: '10.0000',
              settled_cost_micros: '0',
              released_cost_micros: '100',
            }),
            expect.objectContaining({
              reservation_id: partial,
              settled_units: '3.0000',
              released_units: '7.0000',
              settled_cost_micros: '30',
              released_cost_micros: '70',
            }),
          ]),
        );
        expect(settlements.rowCount).toBe(3);
        expect(
          (await client.query(`SELECT status FROM usage_reservations WHERE id=$1`, [other])).rows[0]
            .status,
        ).toBe('reserved');
        expect(
          (
            await client.query(
              `SELECT review_unit_balance::text,monetary_balance_micros::text FROM usage_ledger_accounts WHERE id=$1`,
              [account],
            )
          ).rows[0],
        ).toEqual({ review_unit_balance: '97.0000', monetary_balance_micros: '970' });
      } finally {
        client.release();
      }
    });
  }, 120_000);
});
