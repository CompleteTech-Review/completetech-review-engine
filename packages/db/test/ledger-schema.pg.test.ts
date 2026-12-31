import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isOperationalArchiveCandidate, type HistoryRetentionRow } from '@ctr/core';
import {
  inventoryReferences,
  runLedgerEvidence,
  runReservationReference,
} from './support/retention-rehearsal.js';
import { discoverMigrations } from '../src/migrations.js';
import { withMigrationFixture } from './support/migration-fixture.js';

const enabled = Boolean(process.env['CTR_FIXTURE_TESTS']);
const directory = fileURLToPath(new URL('../migrations/', import.meta.url));

describe.runIf(enabled)('billing ledger schema on PostgreSQL', () => {
  it('rehearses a catalog-backed ledger reference without mutating during assessment', async () => {
    await withMigrationFixture(directory, async (f) => {
      await f.up();
      const t = (name: string) => `"${f.schema}"."${name}"`;
      const [tenant, org, installation, repo, pr, snapshot, run] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];
      await f.admin.query(
        `INSERT INTO ${t('tenants')}(id,slug,name) VALUES($1,'retention-fixture','Fixture')`,
        [tenant],
      );
      await f.admin.query(
        `INSERT INTO ${t('organizations')}(id,tenant_id,github_org_id,login) VALUES($1,$2,1,'fixture')`,
        [org, tenant],
      );
      await f.admin.query(
        `INSERT INTO ${t('installations')}(id,tenant_id,organization_id,github_installation_id,app_slug) VALUES($1,$2,$3,1,'fixture')`,
        [installation, tenant, org],
      );
      await f.admin.query(
        `INSERT INTO ${t('repositories')}(id,tenant_id,organization_id,installation_id,github_repo_id,full_name) VALUES($1,$2,$3,$4,1,'fixture/repo')`,
        [repo, tenant, org, installation],
      );
      await f.admin.query(
        `INSERT INTO ${t('pull_requests')}(id,tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state) VALUES($1,$2,$3,1,'Fixture','fixture','main','branch','closed')`,
        [pr, tenant, repo],
      );
      const sha = 'a'.repeat(40);
      await f.admin.query(
        `INSERT INTO ${t('commit_snapshots')}(id,tenant_id,repository_id,pull_request_id,head_sha) VALUES($1,$2,$3,$4,$5)`,
        [snapshot, tenant, repo, pr, sha],
      );
      await f.admin.query(
        `INSERT INTO ${t('review_runs')}(id,tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha,status) VALUES($1,$2,$3,$4,$5,$6,'completed')`,
        [run, tenant, repo, pr, snapshot, sha],
      );
      const account = await f.admin.query<{ id: string }>(
        `INSERT INTO ${t('usage_ledger_accounts')}(tenant_id,review_unit_balance,monetary_balance_micros,safety_reserve_units) VALUES($1,100,1000,0) RETURNING id`,
        [tenant],
      );
      const reservation = await f.admin.query<{ id: string }>(
        `SELECT ${t('reserve_usage')}($1,$2,$3,'retention-fixture',5,100) AS id`,
        [tenant, account.rows[0]!.id, run],
      );
      const reservationId = reservation.rows[0]!.id;
      await f.admin.query(
        `INSERT INTO ${t('usage_events')}(tenant_id,reservation_id,review_run_id,kind,units,cost_micros,idempotency_key) VALUES($1,$2,$3,'review',1,10,'retention-event')`,
        [tenant, reservationId, run],
      );
      const settlement = await f.admin.query<{ id: string }>(
        `INSERT INTO ${t('usage_settlements')}(tenant_id,reservation_id,currency,settled_units,settled_cost_micros) VALUES($1,$2,'USD',1,10) RETURNING id`,
        [tenant, reservationId],
      );
      const unrelatedRun = randomUUID();
      await f.admin.query(
        `INSERT INTO ${t('review_runs')}(id,tenant_id,repository_id,pull_request_id,commit_snapshot_id,head_sha,status,idempotency_key) VALUES($1,$2,$3,$4,$5,$6,'completed','retention-unrelated-run')`,
        [unrelatedRun, tenant, repo, pr, snapshot, sha],
      );
      const unrelatedReservation = await f.admin.query<{ id: string }>(
        `SELECT ${t('reserve_usage')}($1,$2,$3,'retention-unrelated',2,20) AS id`,
        [tenant, account.rows[0]!.id, unrelatedRun],
      );
      const otherTenant = randomUUID();
      await f.admin.query(
        `INSERT INTO ${t('tenants')}(id,slug,name) VALUES($1,$1::text,'Other fixture tenant')`,
        [otherTenant],
      );
      const otherAccount = await f.admin.query<{ id: string }>(
        `INSERT INTO ${t('usage_ledger_accounts')}(tenant_id,review_unit_balance,monetary_balance_micros,safety_reserve_units) VALUES($1,100,1000,0) RETURNING id`,
        [otherTenant],
      );
      await f.admin.query(
        `SELECT ${t('reserve_usage')}($1,$2,NULL,'retention-other-tenant',2,20)`,
        [otherTenant, otherAccount.rows[0]!.id],
      );
      const client = await f.admin.connect();
      try {
        await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const before = await client.query(
          `SELECT (SELECT row_to_json(r) FROM ${t('review_runs')} r WHERE id=$1) AS run, (SELECT row_to_json(r) FROM ${t('usage_reservations')} r WHERE id=$2) AS reservation, (SELECT row_to_json(e) FROM ${t('usage_events')} e WHERE reservation_id=$2 AND tenant_id=$3) AS event, (SELECT row_to_json(s) FROM ${t('usage_settlements')} s WHERE reservation_id=$2 AND tenant_id=$3) AS settlement`,
          [run, reservationId, tenant],
        );
        const proof = await runReservationReference(client, f.schema, tenant, run);
        expect(proof.constraints).toContainEqual({
          child_columns: ['review_run_id', 'tenant_id'],
          parent_columns: ['id', 'tenant_id'],
          delete_action: 'c',
        });
        expect(proof.reservationIds).toEqual([reservation.rows[0]!.id]);
        const ledger = await runLedgerEvidence(client, f.schema, tenant, run);
        expect(ledger.events).toHaveLength(1);
        expect(ledger.events[0]!.reservation_id).toBe(reservationId);
        expect(ledger.settlements).toEqual([
          { id: settlement.rows[0]!.id, reservation_id: reservationId },
        ]);
        expect(await runLedgerEvidence(client, f.schema, tenant, unrelatedRun)).toEqual({
          reservationIds: [unrelatedReservation.rows[0]!.id],
          events: [],
          settlements: [],
        });
        expect(await runLedgerEvidence(client, f.schema, otherTenant, run)).toEqual({
          reservationIds: [],
          events: [],
          settlements: [],
        });
        const ledgerEdges = await inventoryReferences(client, f.schema, 'review_runs');
        expect(ledgerEdges).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              parent_table: 'review_runs',
              child_table: 'usage_reservations',
              parent_columns: ['id', 'tenant_id'],
              child_columns: ['review_run_id', 'tenant_id'],
              delete_action: 'c',
            }),
            expect.objectContaining({
              parent_table: 'review_runs',
              child_table: 'usage_events',
              parent_columns: ['id', 'tenant_id'],
              child_columns: ['review_run_id', 'tenant_id'],
              delete_action: 'c',
            }),
            expect.objectContaining({
              parent_table: 'usage_reservations',
              child_table: 'usage_events',
              parent_columns: ['id', 'tenant_id'],
              child_columns: ['reservation_id', 'tenant_id'],
              delete_action: 'c',
            }),
            expect.objectContaining({
              parent_table: 'usage_reservations',
              child_table: 'usage_settlements',
              parent_columns: ['id', 'tenant_id'],
              child_columns: ['reservation_id', 'tenant_id'],
              delete_action: 'r',
            }),
          ]),
        );
        const at = 200 * 86400000;
        const rootId = `review_runs:${tenant}:${run}`;
        const childId = `usage_reservations:${tenant}:${reservationId}`;
        const row = (id: string): HistoryRetentionRow => ({
          id,
          tier: 'operational',
          state: 'terminal',
          terminalAt: 0,
          tenantHold: 'clear',
          recordHold: 'clear',
          additionalRetentionUntil: 'none',
          dependenciesComplete: true,
          referencingIds: [],
        });
        // Observed row relationships are classified as retained ledger history under ADR-0013.
        const eventId = `usage_events:${tenant}:${ledger.events[0]!.id}`;
        const settlementId = `usage_settlements:${tenant}:${ledger.settlements[0]!.id}`;
        const parent = { ...row(rootId), referencingIds: [childId, eventId] };
        const child = { ...row(childId), referencingIds: [eventId, settlementId] };
        const event = { ...row(eventId), tier: 'other' as const };
        const settled = { ...row(settlementId), tier: 'other' as const };
        const assess = (rows: HistoryRetentionRow[]) =>
          isOperationalArchiveCandidate({ rows, rootId, at });
        expect(assess([parent, child, event, settled])).toBe(false);
        // Synthetic all-operational control isolates the hold and completeness behavior.
        const operationalGraph = [
          parent,
          child,
          { ...event, tier: 'operational' as const },
          { ...settled, tier: 'operational' as const },
        ];
        expect(assess(operationalGraph)).toBe(true);
        expect(
          assess([
            parent,
            child,
            { ...event, tier: 'operational' as const, recordHold: 'held' },
            { ...settled, tier: 'operational' as const },
          ]),
        ).toBe(false);
        expect(assess([parent, child, event])).toBe(false); // Missing settlement visibility is inconclusive.
        expect(assess([{ ...parent, dependenciesComplete: false }, child, event, settled])).toBe(
          false,
        );
        expect(assess([parent, { ...child, referencingIds: [eventId] }, event])).toBe(false);
        const after = await client.query(
          `SELECT (SELECT row_to_json(r) FROM ${t('review_runs')} r WHERE id=$1) AS run, (SELECT row_to_json(r) FROM ${t('usage_reservations')} r WHERE id=$2) AS reservation, (SELECT row_to_json(e) FROM ${t('usage_events')} e WHERE reservation_id=$2 AND tenant_id=$3) AS event, (SELECT row_to_json(s) FROM ${t('usage_settlements')} s WHERE reservation_id=$2 AND tenant_id=$3) AS settlement`,
          [run, reservationId, tenant],
        );
        expect(after.rows).toEqual(before.rows);
      } finally {
        try {
          await client.query('ROLLBACK');
        } finally {
          client.release();
        }
      }
    });
  }, 120_000);

  it('inventories transitive references and cycles without changing the catalog', async () => {
    await withMigrationFixture(directory, async (f) => {
      await f.up();
      const t = (name: string) => `"${f.schema}"."${name}"`;
      const childSchema = 'retention_other';
      const childTable = `"${childSchema}"."retention_child"`;
      await f.admin.query(`CREATE SCHEMA "${childSchema}"`);
      await f.admin.query(
        `CREATE TABLE ${t('retention_parent')} (a integer, b integer, PRIMARY KEY (a,b))`,
      );
      await f.admin.query(
        `CREATE TABLE ${childTable} (a integer, b integer, id integer PRIMARY KEY, FOREIGN KEY (a,b) REFERENCES ${t('retention_parent')}(a,b) ON DELETE CASCADE)`,
      );
      await f.admin.query(
        `CREATE TABLE ${t('retention_leaf')} (id integer PRIMARY KEY, child integer REFERENCES ${childTable}(id) ON DELETE SET NULL)`,
      );
      await f.admin.query(
        `ALTER TABLE ${t('retention_parent')} ADD COLUMN leaf integer REFERENCES ${t('retention_leaf')}(id) ON DELETE RESTRICT`,
      );
      const client = await f.admin.connect();
      try {
        await client.query('BEGIN READ ONLY');
        const edges = await inventoryReferences(client, f.schema, 'retention_parent');
        expect(edges).toHaveLength(3);
        expect(edges).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              parent_schema: f.schema,
              parent_table: 'retention_parent',
              child_schema: childSchema,
              child_table: 'retention_child',
              parent_columns: ['a', 'b'],
              child_columns: ['a', 'b'],
              delete_action: 'c',
            }),
            expect.objectContaining({
              parent_schema: childSchema,
              parent_table: 'retention_child',
              child_schema: f.schema,
              child_table: 'retention_leaf',
              delete_action: 'n',
            }),
            expect.objectContaining({
              parent_table: 'retention_leaf',
              child_table: 'retention_parent',
              delete_action: 'r',
            }),
          ]),
        );
        const ledger = await inventoryReferences(client, f.schema, 'review_runs');
        expect(ledger).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              parent_table: 'review_runs',
              child_table: 'usage_reservations',
              parent_columns: ['id', 'tenant_id'],
              child_columns: ['review_run_id', 'tenant_id'],
              delete_action: 'c',
            }),
            expect.objectContaining({
              parent_table: 'usage_reservations',
              child_table: 'usage_settlements',
            }),
          ]),
        );
        await expect(inventoryReferences(client, f.schema, 'missing_table')).rejects.toThrow(
          'root table not found',
        );
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    });
  }, 120_000);

  it('retains all four entities, enforces tenant-scoped identities and refuses history mutation', async () => {
    await withMigrationFixture(directory, async (f) => {
      const migrations = discoverMigrations(directory);
      const migrationIndex = migrations.findIndex((migration) => migration.version === '0052');
      expect(migrationIndex).toBeGreaterThanOrEqual(0);
      const suffix = migrations.length - migrationIndex;
      await f.up();
      const applied = await f.catalog();
      await f.down(suffix);
      const prior = await f.catalog();
      await f.up();
      expect(await f.catalog()).toEqual(applied);
      await f.down(suffix);
      expect(await f.catalog()).toEqual(prior);
      await f.up();
      const t = (name: string) => `"${f.schema}"."${name}"`;
      const tenant = randomUUID();
      const other = randomUUID();
      await f.admin.query(
        `INSERT INTO ${t('tenants')} (id, slug, name) VALUES ($1::uuid,$1::uuid::text,'A'),($2::uuid,$2::uuid::text,'B')`,
        [tenant, other],
      );
      const account = await f.admin.query<{ id: string; tenant_id: string }>(
        `INSERT INTO ${t('usage_ledger_accounts')} (tenant_id,review_unit_balance,monetary_balance_micros,safety_reserve_units)
         VALUES ($1,100,1000,0),($2,100,1000,0) RETURNING id,tenant_id`,
        [tenant, other],
      );
      const a = account.rows.find((row) => row.tenant_id === tenant)!.id;
      const b = account.rows.find((row) => row.tenant_id === other)!.id;
      const reservation = (
        await f.admin.query<{ id: string }>(
          `SELECT ${t('reserve_usage')}($1,$2,NULL,'reservation',5,100) AS id`,
          [tenant, a],
        )
      ).rows[0]!.id;
      const retry = (
        await f.admin.query<{ id: string }>(
          `SELECT ${t('reserve_usage')}($1,$2,NULL,'reservation',5,100) AS id`,
          [tenant, a],
        )
      ).rows[0]!.id;
      expect(retry).toBe(reservation);
      const usage = `INSERT INTO ${t('usage_events')} (tenant_id,reservation_id,kind,units,cost_micros,idempotency_key) VALUES ($1,$2,'model',1,10,'event')`;
      await f.admin.query(usage, [tenant, reservation]);
      await expect(f.admin.query(usage, [tenant, reservation])).rejects.toMatchObject({
        code: '23505',
      });
      const quote = `INSERT INTO ${t('review_unit_quotes')} (tenant_id,account_id,idempotency_key,quoted_units,quoted_cost_micros,formula_version) VALUES ($1,$2,$3,5,100,'v1')`;
      const entry = `INSERT INTO ${t('credit_ledger_entries')} (tenant_id,account_id,idempotency_key,units_delta,reason) VALUES ($1,$2,$3,2,'grant')`;
      for (const insert of [quote, entry]) {
        await f.admin.query(insert, [tenant, a, 'shared-key']);
        await expect(f.admin.query(insert, [tenant, a, 'shared-key'])).rejects.toMatchObject({
          code: '23505',
        });
        await f.admin.query(insert, [other, b, 'shared-key']);
        await expect(f.admin.query(insert, [tenant, a, null])).rejects.toMatchObject({
          code: '23502',
        });
        for (const invalidKey of [
          '',
          ' ',
          '\t\r\n',
          ' '.repeat(513),
          'a'.repeat(513),
          'é'.repeat(257),
        ]) {
          await expect(f.admin.query(insert, [tenant, a, invalidKey])).rejects.toMatchObject({
            code: '23514',
          });
        }
        await f.admin.query(insert, [tenant, a, 'é'.repeat(256)]);
        await expect(f.admin.query(insert, [tenant, b, 'cross-account'])).rejects.toMatchObject({
          code: '23503',
        });
      }
      await expect(
        f.admin.query(
          `INSERT INTO ${t('credit_ledger_entries')} (tenant_id,account_id,reservation_id,idempotency_key,units_delta,reason) VALUES ($1,$2,$3,'wrong-reservation',1,'test')`,
          [other, b, reservation],
        ),
      ).rejects.toMatchObject({ code: '23503' });
      for (const table of ['usage_events', 'review_unit_quotes', 'credit_ledger_entries']) {
        for (const statement of [
          `UPDATE ${t(table)} SET tenant_id=tenant_id`,
          `DELETE FROM ${t(table)}`,
          `TRUNCATE ${t(table)}`,
        ]) {
          await expect(f.admin.query(statement)).rejects.toThrow('append-only');
        }
      }
      await f.admin.query(
        `INSERT INTO ${t('usage_settlements')} (tenant_id,reservation_id,currency) VALUES ($1,$2,'USD')`,
        [tenant, reservation],
      );
      for (const statement of [
        `UPDATE ${t('usage_settlements')} SET currency=currency`,
        `DELETE FROM ${t('usage_settlements')}`,
        `TRUNCATE ${t('usage_settlements')}`,
      ]) {
        await expect(f.admin.query(statement)).rejects.toThrow('append-only');
      }
      const down = await readFile(
        new URL('../migrations/0052_billing_quote_credit_ledger.down.sql', import.meta.url),
        'utf8',
      );
      const owner = await f.worker.connect();
      try {
        await owner.query('BEGIN');
        await owner.query(`SET LOCAL search_path TO "${f.schema}", pg_catalog`);
        await expect(owner.query(down)).rejects.toMatchObject({
          code: '23514',
          message: 'cannot discard retained billing quotes or credit entries',
        });
        await owner.query('ROLLBACK');
      } finally {
        owner.release();
      }

      expect(await f.catalog()).toEqual(applied);
      // Non-bypass role sees only its tenant even when granted broad table privileges.
      const role = `ledger_test_${randomUUID().replaceAll('-', '')}`;
      await f.admin.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
      try {
        await f.admin.query(`GRANT USAGE ON SCHEMA "${f.schema}" TO ${role}`);
        await f.admin.query(
          `GRANT SELECT,INSERT,UPDATE,DELETE ON ${t('review_unit_quotes')},${t('credit_ledger_entries')} TO ${role}`,
        );
        const client = await f.admin.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL ROLE ${role}`);
          await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
          for (const table of ['review_unit_quotes', 'credit_ledger_entries']) {
            const rows = await client.query<{ tenant_id: string }>(
              `SELECT tenant_id FROM ${t(table)}`,
            );
            expect(rows.rows).toEqual([{ tenant_id: tenant }, { tenant_id: tenant }]);
          }
          await client.query('COMMIT');
          for (const insert of [quote, entry]) {
            await client.query('BEGIN');
            await client.query(`SET LOCAL ROLE ${role}`);
            await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
            await client.query(insert, [tenant, a, 'own-tenant']);
            await expect(client.query(insert, [other, b, 'forged-tenant'])).rejects.toMatchObject({
              code: '42501',
            });
            await client.query('ROLLBACK');
            await client.query('BEGIN');
            await client.query(`SET LOCAL ROLE ${role}`);
            await expect(client.query(insert, [tenant, a, 'no-context'])).rejects.toMatchObject({
              code: '42501',
            });
            await client.query('ROLLBACK');
          }
        } finally {
          client.release();
        }
      } finally {
        await f.admin.query(`DROP OWNED BY ${role}`);
        await f.admin.query(`DROP ROLE ${role}`);
      }
    });
  }, 120_000);
});
