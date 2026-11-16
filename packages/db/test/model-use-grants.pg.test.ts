import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { startSnapshotAdmissionFixture } from './support/snapshot-admission-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const migration = (name: string) =>
  readFile(new URL(`../migrations/${name}`, import.meta.url), 'utf8');

describe.runIf(enabled)('model use grant migration on PostgreSQL', () => {
  it('enforces exact references, tenant policies and retained identities, and guards rollback', async () => {
    const fixture = await startSnapshotAdmissionFixture();
    const { admin, worker } = fixture.postgres;
    const role = `grant_test_${randomUUID().replaceAll('-', '')}`;
    const a = randomUUID();
    const b = randomUUID();
    const model = randomUUID();
    const connection = randomUUID();
    const locks = fixture.table('model_use_grant_locks');
    const grants = fixture.table('model_use_grants');
    try {
      const down = await migration('0045_model_use_grants.down.sql');
      const up = await migration('0045_model_use_grants.sql');
      const owner = await worker.connect();
      try {
        await owner.query('BEGIN');
        await owner.query(`SET LOCAL search_path TO "${fixture.schema}", pg_catalog`);
        await owner.query(down);
        await owner.query(up);
        await owner.query('COMMIT');
      } finally {
        owner.release();
      }
      await admin.query(`CREATE ROLE "${role}" NOLOGIN NOSUPERUSER NOBYPASSRLS`);
      await admin.query(`GRANT USAGE ON SCHEMA "${fixture.schema}" TO "${role}"`);
      await admin.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON ${locks}, ${grants} TO "${role}"`,
      );
      await admin.query(
        `INSERT INTO ${fixture.table('tenants')}(id,slug,name) VALUES ($1,$2,'A'),($3,$4,'B')`,
        [a, `a-${a}`, b, `b-${b}`],
      );
      for (const tenant of [a, b]) {
        await admin.query(
          `INSERT INTO ${fixture.table('provider_connection_versions')}
          (tenant_id,id,version,provider_id,endpoint_origin,vault_reference)
          VALUES ($1,$2,1,'mock','mock://local','vault://test/mock')`,
          [tenant, connection],
        );
        await admin.query(
          `INSERT INTO ${fixture.table('model_registry_versions')}
          (tenant_id,id,version,connection_id,connection_version,model_alias,streaming,structured_output,context_window,max_output_tokens,prompt_compatibility)
          VALUES ($1,$2,1,$3,1,'test',true,false,100,10,'plain-text/v1')`,
          [tenant, model, connection],
        );
        await admin.query(`INSERT INTO ${locks} VALUES ($1,'user','alice'),($1,'user','bob')`, [
          tenant,
        ]);
        await admin.query(
          `INSERT INTO ${grants} VALUES ($1,'user','alice',$2,1,now()+interval '1 day',NULL)`,
          [tenant, model],
        );
      }
      const client = await admin.connect();
      async function scoped(tenant: string | null, sql: string, values: unknown[] = []) {
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL ROLE "${role}"`);
          if (tenant !== null)
            await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
          const result = await client.query(sql, values);
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      }
      try {
        const identity = await scoped(
          a,
          'SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user',
        );
        expect(identity.rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
        await expect(scoped(null, `SELECT * FROM ${grants}`)).rejects.toMatchObject({
          code: '42501',
        });
        expect((await scoped(a, `SELECT tenant_id,actor_id FROM ${grants}`)).rows).toEqual([
          { tenant_id: a, actor_id: 'alice' },
        ]);
        expect((await scoped(b, `SELECT tenant_id,actor_id FROM ${grants}`)).rows).toEqual([
          { tenant_id: b, actor_id: 'alice' },
        ]);
        await expect(
          scoped(a, `INSERT INTO ${locks} VALUES ($1,'user','other')`, [b]),
        ).rejects.toMatchObject({ code: '42501' });
        await expect(
          scoped(a, `INSERT INTO ${grants} VALUES ($1,'user','bob',$2,2,now(),NULL)`, [a, model]),
        ).rejects.toMatchObject({ code: '23503' });
        await expect(
          scoped(a, `INSERT INTO ${grants} VALUES ($1,'user','bob',$2,1,'infinity',NULL)`, [
            a,
            model,
          ]),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(scoped(a, `UPDATE ${grants} SET actor_id='bob'`)).rejects.toMatchObject({
          code: '23514',
        });
        await expect(scoped(a, `DELETE FROM ${grants}`)).rejects.toMatchObject({ code: '23514' });
        await expect(
          scoped(a, `DELETE FROM ${locks} WHERE actor_id='alice'`),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(
          scoped(a, `UPDATE ${locks} SET actor_id='other' WHERE actor_id='alice'`),
        ).rejects.toMatchObject({ code: '23514' });
        await expect(scoped(a, `TRUNCATE ${grants}`)).rejects.toMatchObject({ code: '23514' });
        await expect(scoped(a, `TRUNCATE ${locks} CASCADE`)).rejects.toMatchObject({
          code: '23514',
        });
        await scoped(a, `UPDATE ${grants} SET revoked_at=now() WHERE actor_id='alice'`);
        await scoped(
          a,
          `UPDATE ${grants} SET revoked_at=NULL, expires_at=now()+interval '2 days' WHERE actor_id='alice'`,
        );
      } finally {
        client.release();
      }
      const rollback = await worker.connect();
      try {
        await rollback.query('BEGIN');
        await rollback.query(`SET LOCAL search_path TO "${fixture.schema}", pg_catalog`);
        await rollback.query("SELECT set_config('app.tenant_id',$1,true)", [randomUUID()]);
        await expect(rollback.query(down)).rejects.toMatchObject({ code: '23514' });
        await rollback.query('ROLLBACK');
      } finally {
        rollback.release();
      }
      const flags = await admin.query(
        `SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class
        WHERE oid IN ($1::regclass,$2::regclass) ORDER BY relname`,
        [locks, grants],
      );
      expect(flags.rows).toEqual([
        { relname: 'model_use_grant_locks', relrowsecurity: true, relforcerowsecurity: true },
        { relname: 'model_use_grants', relrowsecurity: true, relforcerowsecurity: true },
      ]);
      expect(
        (await admin.query(`SELECT count(*)::int AS count FROM ${grants}`)).rows[0]?.count,
      ).toBe(2);
    } finally {
      await fixture.close();
    }
  }, 60_000);

  it('retains a lock-only identity in another tenant after refused owner rollback', async () => {
    const fixture = await startSnapshotAdmissionFixture();
    try {
      const row = await fixture.seedBinding();
      const locks = fixture.table('model_use_grant_locks');
      const grants = fixture.table('model_use_grants');
      await fixture.postgres.admin.query(`INSERT INTO ${locks} VALUES ($1,'user','retained')`, [
        row.tenantId,
      ]);
      expect(
        (await fixture.postgres.admin.query(`SELECT count(*)::int AS n FROM ${grants}`)).rows[0]?.n,
      ).toBe(0);
      const client = await fixture.postgres.worker.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SET LOCAL search_path TO "${fixture.schema}",pg_catalog`);
        await client.query("SELECT set_config('app.tenant_id',$1,true)", [randomUUID()]);
        const authority = await client.query(
          `SELECT r.rolsuper,r.rolbypassrls,c.relowner=r.oid AS owns
          FROM pg_roles r JOIN pg_class c ON c.oid=$1::regclass WHERE r.rolname=current_user`,
          [locks],
        );
        expect(authority.rows).toEqual([{ rolsuper: false, rolbypassrls: false, owns: true }]);
        await expect(
          client.query(await migration('0045_model_use_grants.down.sql')),
        ).rejects.toMatchObject({ code: '23514' });
        await client.query('ROLLBACK');
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
      expect(
        (await fixture.postgres.admin.query(`SELECT tenant_id,actor_id FROM ${locks}`)).rows,
      ).toEqual([{ tenant_id: row.tenantId, actor_id: 'retained' }]);
      const flags = await fixture.postgres.admin.query(
        `SELECT relname,relforcerowsecurity FROM pg_class WHERE oid IN ($1::regclass,$2::regclass) ORDER BY relname`,
        [locks, grants],
      );
      expect(flags.rows).toEqual([
        { relname: 'model_use_grant_locks', relforcerowsecurity: true },
        { relname: 'model_use_grants', relforcerowsecurity: true },
      ]);
    } finally {
      await fixture.close();
    }
  }, 60_000);

  it('restores 0045 tables and FORCE RLS when the following 0044 inverse refuses retained provenance', async () => {
    const fixture = await startSnapshotAdmissionFixture();
    try {
      const row = await fixture.seedBinding();
      const pr = await fixture.postgres.admin.query(
        `INSERT INTO ${fixture.table('pull_requests')}
        (tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state)
        VALUES($1,$2,7,'retained','author','main','topic','open') RETURNING id`,
        [row.tenantId, row.repositoryId],
      );
      await fixture.postgres.admin.query(
        `INSERT INTO ${fixture.table('commit_snapshots')}
        (tenant_id,repository_id,pull_request_id,head_sha,capture_base_ref) VALUES($1,$2,$3,$4,'retained')`,
        [row.tenantId, row.repositoryId, pr.rows[0]!.id, 'a'.repeat(40)],
      );
      const client = await fixture.postgres.worker.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SET LOCAL search_path TO "${fixture.schema}",pg_catalog`);
        await client.query("SELECT set_config('app.tenant_id',$1,true)", [randomUUID()]);
        const authority = await client.query(
          `SELECT r.rolsuper,r.rolbypassrls,c.relowner=r.oid AS owns
          FROM pg_roles r JOIN pg_class c ON c.oid=$1::regclass WHERE r.rolname=current_user`,
          [fixture.table('commit_snapshots')],
        );
        expect(authority.rows).toEqual([{ rolsuper: false, rolbypassrls: false, owns: true }]);
        await client.query(await migration('0045_model_use_grants.down.sql'));
        expect(
          (
            await client.query('SELECT to_regclass($1) AS object', [
              fixture.table('model_use_grants'),
            ])
          ).rows[0]?.object,
        ).toBeNull();
        await expect(
          client.query(await migration('0044_snapshot_base_ref.down.sql')),
        ).rejects.toMatchObject({ code: '23514' });
        await client.query('ROLLBACK');
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
      const names = ['commit_snapshots', 'model_use_grant_locks', 'model_use_grants'];
      const flags = await fixture.postgres.admin.query(
        `SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND relname=ANY($2::text[]) ORDER BY relname`,
        [fixture.schema, names],
      );
      expect(flags.rows).toEqual(
        names.map((relname) => ({ relname, relrowsecurity: true, relforcerowsecurity: true })),
      );
      expect(
        (
          await fixture.postgres.admin.query(
            `SELECT capture_base_ref FROM ${fixture.table('commit_snapshots')}`,
          )
        ).rows,
      ).toEqual([{ capture_base_ref: 'retained' }]);
    } finally {
      await fixture.close();
    }
  }, 60_000);
});
