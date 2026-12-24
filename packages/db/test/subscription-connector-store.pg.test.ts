import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { openSubscriptionConnectorStore } from '../src/subscription-connector-store.js';
import { startSnapshotAdmissionFixture } from './support/snapshot-admission-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
describe.runIf(enabled)('subscription connector authority', () => {
  it('requires current tenant, login and matching reviews on every activation and use', async () => {
    const f = await startSnapshotAdmissionFixture();
    const store = openSubscriptionConnectorStore({
      connectionString: f.serviceConnectionString,
      schema: f.schema,
      transactionTimeoutMs: 60_000,
    });
    try {
      const { tenantId } = await f.seedBinding();
      const other = (await f.seedBinding()).tenantId;
      const admin = f.postgres.admin;
      for (const name of ['subscription_connector_configurations', 'subscription_terms_reviews'])
        await admin.query(`GRANT SELECT ON ${f.table(name)} TO snapshot_admission_service`);
      for (const fn of [
        'subscription_enable_connector(uuid,text,bigint,bigint,text)',
        'subscription_connector_effective(uuid,text)',
      ])
        await admin.query(
          `GRANT EXECUTE ON FUNCTION "${f.schema}".${fn} TO snapshot_admission_service`,
        );
      await admin.query(
        `INSERT INTO ${f.table('subscription_connector_configurations')} VALUES ($1,'c','provider','terms',1)`,
        [tenantId],
      );
      await admin.query(
        `INSERT INTO ${f.table('subscription_terms_reviews')} VALUES ($1,'c','review',1,'provider','terms','approved','reviewer',clock_timestamp()-interval '1 minute',clock_timestamp()+interval '1 hour',1)`,
        [tenantId],
      );
      await admin.query(
        `INSERT INTO ${f.table('subscription_operator_authorizations')} SELECT $1,oid,rolname,true FROM pg_roles WHERE rolname='snapshot_admission_service'`,
        [tenantId],
      );
      expect((await store.readConnector(tenantId, 'c'))?.sourcing).toBe('subscription');
      expect((await store.readTermsReview(tenantId, 'c'))?.decision).toBe('approved');
      expect(await store.readConnector(other, 'c')).toBeNull();
      expect(await store.readEffective(tenantId, 'c')).toBe(false);
      await expect(store.enable(tenantId, 'c', '2', '1', 'key')).rejects.toThrow();
      expect(await store.enable(tenantId, 'c', '1', '1', 'key')).toBe(true);
      expect(await store.enable(tenantId, 'c', '1', '1', 'key')).toBe(true);
      expect(await store.readEffective(tenantId, 'c')).toBe(true);
      // Even accidental DML grants cannot turn the ordinary login into an authority writer.
      await admin.query(
        `GRANT INSERT ON ${f.table('subscription_connector_activations')} TO snapshot_admission_service`,
      );
      const direct = new Pool({ connectionString: f.serviceConnectionString });
      try {
        const client = await direct.connect();
        try {
          await client.query('BEGIN');
          await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
          await expect(
            client.query(
              `INSERT INTO ${f.table('subscription_connector_activations')} VALUES ($1,'forged','c',1,1,1,'fake',1)`,
              [tenantId],
            ),
          ).rejects.toThrow();
          await client.query('ROLLBACK');
          // A caller-controlled temporary relation must not shadow the installed review.
          await client.query('BEGIN');
          await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
          await client.query(
            `CREATE TEMP TABLE subscription_terms_reviews (LIKE ${f.table('subscription_terms_reviews')})`,
          );
          const result = await client.query<{ allowed: boolean }>(
            `SELECT "${f.schema}".subscription_enable_connector($1,'c',1,1,'shadow-test') AS allowed`,
            [tenantId],
          );
          expect(result.rows[0]?.allowed).toBe(true);
          await client.query('ROLLBACK');
        } finally {
          client.release();
        }
      } finally {
        await direct.end();
      }
      await admin.query(
        `UPDATE ${f.table('subscription_terms_reviews')} SET decision='revoked', revision=2 WHERE tenant_id=$1`,
        [tenantId],
      );
      expect(await store.readEffective(tenantId, 'c')).toBe(false);
      await expect(store.enable(tenantId, 'c', '1', '1', 'key')).rejects.toThrow();
      await expect(
        admin.query('TRUNCATE ' + f.table('subscription_terms_reviews')),
      ).rejects.toThrow('retained');
      await expect(
        admin.query('TRUNCATE ' + f.table('subscription_connector_configurations') + ' CASCADE'),
      ).rejects.toThrow('retained');
      await admin.query(
        `UPDATE ${f.table('subscription_terms_reviews')} SET decision='approved', revision=3 WHERE tenant_id=$1`,
        [tenantId],
      );
      await expect(store.enable(tenantId, 'c', '1', '3', 'key')).rejects.toThrow();
      expect(await store.enable(tenantId, 'c', '1', '3', 'new-key')).toBe(true);
      await admin.query(
        `UPDATE ${f.table('subscription_terms_reviews')} SET reviewed_at=clock_timestamp()-interval '2 hours', expires_at=clock_timestamp()-interval '1 hour', revision=4 WHERE tenant_id=$1`,
        [tenantId],
      );
      expect(await store.readEffective(tenantId, 'c')).toBe(false);
      await expect(store.enable(tenantId, 'c', '1', '4', 'expired')).rejects.toThrow();
      await admin.query(
        `UPDATE ${f.table('subscription_terms_reviews')} SET reviewed_at=clock_timestamp()-interval '1 hour', expires_at=clock_timestamp()+interval '1 hour', revision=5 WHERE tenant_id=$1`,
        [tenantId],
      );
      // Wait until the activation is actually blocked, then cancel before COMMIT.
      const blocker = await admin.connect();
      const controller = new AbortController();
      try {
        await blocker.query('BEGIN');
        await blocker.query(
          'SELECT 1 FROM ' +
            f.table('subscription_terms_reviews') +
            ' WHERE tenant_id=$1 FOR UPDATE',
          [tenantId],
        );
        const pending = store.enable(tenantId, 'c', '1', '5', 'cancelled', controller.signal).then(
          () => 'committed',
          () => 'aborted',
        );
        let waiting = false;
        for (let i = 0; i < 40; i++) {
          await blocker.query('SELECT pg_stat_clear_snapshot()');
          const status = await blocker.query<{ waiting: boolean }>(
            "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid)) AND query LIKE '%subscription_enable_connector%') AS waiting",
          );
          if (status.rows[0]?.waiting) {
            waiting = true;
            break;
          }
          await blocker.query('SELECT pg_sleep(0.05)');
        }
        expect(waiting).toBe(true);
        controller.abort();
        await blocker.query('ROLLBACK');
        expect(await pending).toBe('aborted');
      } finally {
        controller.abort();
        await blocker.query('ROLLBACK').catch(() => {});
        blocker.release();
      }
      expect(
        (
          await admin.query(
            'SELECT 1 FROM ' +
              f.table('subscription_connector_activations') +
              " WHERE tenant_id=$1 AND idempotency_key='cancelled'",
            [tenantId],
          )
        ).rowCount,
      ).toBe(0);
      // A committed revocation holding the row lock wins over a queued activation.
      const locker = await admin.connect();
      try {
        await locker.query('BEGIN');
        await locker.query(
          `UPDATE ${f.table('subscription_terms_reviews')} SET decision='revoked', revision=6 WHERE tenant_id=$1`,
          [tenantId],
        );
        const pending = store.enable(tenantId, 'c', '1', '5', 'racing');
        await locker.query('COMMIT');
        await expect(pending).rejects.toThrow();
      } finally {
        locker.release();
      }
      expect(await store.readEffective(tenantId, 'c')).toBe(false);
      await admin.query(
        `UPDATE ${f.table('subscription_terms_reviews')} SET decision='approved', revision=7 WHERE tenant_id=$1`,
        [tenantId],
      );
      expect(await store.enable(tenantId, 'c', '1', '7', 'authorized')).toBe(true);
      await admin.query(
        `UPDATE ${f.table('subscription_operator_authorizations')} SET enabled=false WHERE tenant_id=$1`,
        [tenantId],
      );
      expect(await store.readEffective(tenantId, 'c')).toBe(false);
      await expect(store.enable(tenantId, 'c', '1', '7', 'another')).rejects.toThrow();
      await expect(
        admin.query(
          `DELETE FROM ${f.table('subscription_operator_authorizations')} WHERE tenant_id=$1`,
          [tenantId],
        ),
      ).rejects.toThrow('retained');
      await expect(
        admin.query(`TRUNCATE ${f.table('subscription_operator_authorizations')}`),
      ).rejects.toThrow('retained');
      await admin.query(
        `UPDATE ${f.table('subscription_operator_authorizations')} SET enabled=true, generation=1 WHERE tenant_id=$1`,
        [tenantId],
      );
      expect(
        (
          await admin.query<{ generation: string }>(
            `SELECT generation::text FROM ${f.table('subscription_operator_authorizations')} WHERE tenant_id=$1`,
            [tenantId],
          )
        ).rows[0]?.generation,
      ).toBe('3');
      expect(await store.readEffective(tenantId, 'c')).toBe(false);
      await expect(store.enable(tenantId, 'c', '1', '7', 'authorized')).rejects.toThrow();
      expect(await store.enable(tenantId, 'c', '1', '7', 'reauthorized')).toBe(true);

      // The conflicting transaction holds the idempotency key until the review
      // expires. The queued enable must check the DB clock after that wait.
      await admin.query(
        `UPDATE ${f.table('subscription_terms_reviews')} SET revision=8, reviewed_at=clock_timestamp()-interval '1 minute', expires_at=clock_timestamp()+interval '4 seconds' WHERE tenant_id=$1`,
        [tenantId],
      );
      const conflict = await admin.connect();
      try {
        await conflict.query('BEGIN');
        await conflict.query(
          `INSERT INTO ${f.table('subscription_connector_activations')} (tenant_id,idempotency_key,connector_id,config_revision,review_revision,role_oid,role_name,authorization_generation) SELECT $1,'blocked','c',1,8,oid,rolname,3 FROM pg_roles WHERE rolname='snapshot_admission_service'`,
          [tenantId],
        );
        const pending = store.enable(tenantId, 'c', '1', '8', 'blocked').then(
          () => 'allowed',
          () => 'denied',
        );
        let waiting = false;
        for (let i = 0; i < 30; i++) {
          const status = await admin.query<{ waiting: boolean }>(
            `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%subscription_enable_connector%') AS waiting`,
          );
          if (status.rows[0]?.waiting) {
            waiting = true;
            break;
          }
          await admin.query('SELECT pg_sleep(0.05)');
        }
        expect(waiting).toBe(true);
        await admin.query('SELECT pg_sleep(4.1)');
        await conflict.query('COMMIT');
        expect(await pending).toBe('denied');
      } finally {
        await conflict.query('ROLLBACK').catch(() => {});
        conflict.release();
      }
      expect(await store.readEffective(tenantId, 'c')).toBe(false);
      const down = await readFile(
        new URL('../migrations/0058_subscription_connector_authority.down.sql', import.meta.url),
        'utf8',
      );
      const client = await admin.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SET LOCAL search_path="${f.schema}",pg_catalog`);
        await expect(client.query(down)).rejects.toThrow('deliberately removed');
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    } finally {
      await store.close();
      await f.close();
    }
  }, 120_000);
});
