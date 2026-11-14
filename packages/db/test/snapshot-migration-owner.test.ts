import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { discoverMigrations, runMigrations } from '../src/migrations.js';
import { startDisposablePostgres } from './support/disposable-postgres.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const directory = fileURLToPath(new URL('../migrations/', import.meta.url));
const name = '0028_immutable_commit_snapshots.sql';

describe.skipIf(!enabled)('snapshot migration with a restricted table owner', () => {
  it('round-trips two tenants and restores forced RLS after failed DDL', async () => {
    const postgres = await startDisposablePostgres();
    let runtime: Pool | undefined;
    const staging = await mkdtemp(join(tmpdir(), 'ctr-snapshot-owner-'));
    const table = (value: string) => `"${postgres.schema}"."${value}"`;
    try {
      const role = await postgres.worker.query(
        `SELECT rolsuper,rolbypassrls,rolcreaterole,rolcreatedb FROM pg_roles WHERE rolname=current_user`,
      );
      expect(role.rows).toEqual([
        { rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false },
      ]);
      // Exercise the actual runner and actual predecessor files, with no admin migration fallback.
      for (const migration of discoverMigrations(directory).filter(
        (item) => item.version < '0028',
      )) {
        await writeFile(join(staging, migration.name), migration.sql);
      }
      await runMigrations(postgres.worker, { directory: staging, schema: postgres.schema });
      const ownership = await postgres.worker.query(
        `SELECT bool_and(c.relowner = r.oid) AS owned FROM pg_class c
         JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles r ON r.rolname=current_user
         WHERE n.nspname=$1 AND c.relkind='r'`,
        [postgres.schema],
      );
      expect(ownership.rows).toEqual([{ owned: true }]);
      const tenants = [randomUUID(), randomUUID()];
      for (const [index, tenant] of tenants.entries()) {
        const organization = randomUUID();
        const installation = randomUUID();
        const repository = randomUUID();
        const pull = randomUUID();
        // Only fixture data setup uses the cluster admin, never the tested migration.
        await postgres.admin.query(
          `INSERT INTO ${table('tenants')}(id,slug,name) VALUES($1,$2,'Fixture')`,
          [tenant, `owner-${index}`],
        );
        await postgres.admin.query(
          `INSERT INTO ${table('organizations')}(id,tenant_id,github_org_id,login) VALUES($1,$2,$3,$4)`,
          [organization, tenant, index + 1, `owner-${index}`],
        );
        await postgres.admin.query(
          `INSERT INTO ${table('installations')}(id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id)
           VALUES($1,$2,$3,$4,'review','review',41)`,
          [installation, tenant, organization, index + 1],
        );
        await postgres.admin.query(
          `INSERT INTO ${table('repositories')}(id,tenant_id,organization_id,installation_id,github_repo_id,full_name)
           VALUES($1,$2,$3,$4,$5,$6)`,
          [repository, tenant, organization, installation, index + 1, `owner-${index}/repo`],
        );
        await postgres.admin.query(
          `INSERT INTO ${table('pull_requests')}(id,tenant_id,repository_id,github_pr_number,title,author_login,base_ref,head_ref,state)
           VALUES($1,$2,$3,1,'Fixture','fixture','main','feature','open')`,
          [pull, tenant, repository],
        );
        await postgres.admin.query(
          `INSERT INTO ${table('commit_snapshots')}(tenant_id,repository_id,pull_request_id,head_sha)
           VALUES($1,$2,$3,$4)`,
          [tenant, repository, pull, String(index + 1).repeat(40)],
        );
      }
      const constraints = await postgres.worker.query(
        `SELECT conname,pg_get_constraintdef(oid) AS definition,convalidated FROM pg_constraint
         WHERE conrelid IN ($1::regclass,$2::regclass) ORDER BY conname`,
        [table('commit_snapshots'), table('installations')],
      );
      const policies = await postgres.admin.query(
        `SELECT tablename,policyname,permissive,roles,cmd,qual,with_check FROM pg_policies
         WHERE schemaname=$1 ORDER BY tablename,policyname`,
        [postgres.schema],
      );
      async function flags() {
        return (
          await postgres.worker.query(
            `SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class c
             JOIN pg_namespace n ON n.oid=c.relnamespace
             WHERE n.nspname=$1 AND relname IN ('commit_snapshots','installations') ORDER BY relname`,
            [postgres.schema],
          )
        ).rows;
      }
      const forced = await flags();
      expect(forced).toEqual([
        { relname: 'commit_snapshots', relrowsecurity: true, relforcerowsecurity: true },
        { relname: 'installations', relrowsecurity: true, relforcerowsecurity: true },
      ]);
      const up = await readFile(join(directory, name), 'utf8');
      await writeFile(join(staging, name), up);
      await expect(
        runMigrations(postgres.worker, { directory: staging, schema: postgres.schema }),
      ).resolves.toEqual({ applied: ['0028'] });
      expect(await flags()).toEqual(forced);
      const runtimePassword = randomUUID();
      await postgres.admin.query(
        `CREATE ROLE snapshot_owner_runtime LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${runtimePassword}'`,
      );
      runtime = new Pool({
        ...postgres.worker.options,
        user: 'snapshot_owner_runtime',
        password: runtimePassword,
      });
      await postgres.admin.query(
        `GRANT USAGE ON SCHEMA "${postgres.schema}" TO snapshot_owner_runtime`,
      );
      await postgres.admin.query(
        `GRANT SELECT,INSERT ON ${table('commit_snapshots')} TO snapshot_owner_runtime`,
      );
      const down = await readFile(
        join(directory, '0028_immutable_commit_snapshots.down.sql'),
        'utf8',
      );
      async function inverse(sql = down) {
        const client = await postgres.worker.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL search_path TO "${postgres.schema}",pg_catalog`);
          await client.query(sql);
          await client.query(`DELETE FROM schema_migrations WHERE version='0028'`);
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          client.release();
        }
      }
      // Fail after NO FORCE while the transaction holds the DDL locks.
      const fail =
        'ALTER TABLE commit_snapshots ADD CONSTRAINT owner_deliberate_failure CHECK (false);';
      await expect(inverse(down.replace('DO $$', () => `${fail}\nDO $$`))).rejects.toMatchObject({
        code: '23514',
      });
      expect(await flags()).toEqual(forced);
      await inverse();
      expect(await flags()).toEqual(forced);
      const brokenUp = up.replace(
        'ALTER TABLE commit_snapshots ADD CONSTRAINT commit_snapshots_capture_installation_fk',
        () => `DO $$ BEGIN
          IF (SELECT count(*) FROM pg_locks WHERE pid=pg_backend_pid()
              AND locktype='relation' AND mode='AccessExclusiveLock' AND granted
              AND relation IN ('commit_snapshots'::regclass,'installations'::regclass)) <> 2
             OR EXISTS (SELECT 1 FROM pg_class
               WHERE oid IN ('commit_snapshots'::regclass,'installations'::regclass)
                 AND (relforcerowsecurity OR NOT relrowsecurity))
          THEN RAISE EXCEPTION 'temporary RLS state or DDL locks are incorrect'; END IF;
        END $$;
        ${fail}\nALTER TABLE commit_snapshots ADD CONSTRAINT commit_snapshots_capture_installation_fk`,
      );
      await writeFile(join(staging, name), brokenUp);
      await expect(
        runMigrations(postgres.worker, { directory: staging, schema: postgres.schema }),
      ).rejects.toMatchObject({ cause: { code: '23514' } });
      expect(await flags()).toEqual(forced);
      const restored = await postgres.worker.query(
        `SELECT count(*)::int AS count FROM information_schema.columns
         WHERE table_schema=$1 AND table_name='commit_snapshots' AND column_name='capture_document'`,
        [postgres.schema],
      );
      expect(restored.rows).toEqual([{ count: 0 }]);
      await writeFile(join(staging, name), up);
      await runMigrations(postgres.worker, { directory: staging, schema: postgres.schema });
      expect(await flags()).toEqual(forced);
      expect(
        (
          await postgres.admin.query(
            `SELECT tablename,policyname,permissive,roles,cmd,qual,with_check FROM pg_policies
             WHERE schemaname=$1 ORDER BY tablename,policyname`,
            [postgres.schema],
          )
        ).rows,
      ).toEqual(policies.rows);
      const constraint = await postgres.worker.query(
        `SELECT convalidated FROM pg_constraint WHERE conrelid=$1::regclass
         AND conname='commit_snapshots_capture_installation_fk'`,
        [table('commit_snapshots')],
      );
      expect(constraint.rows).toEqual([{ convalidated: true }]);
      expect(
        (
          await postgres.worker.query(
            `SELECT conname,pg_get_constraintdef(oid) AS definition,convalidated FROM pg_constraint
         WHERE conrelid IN ($1::regclass,$2::regclass)
           AND conname NOT IN ('commit_snapshots_capture_installation_fk','commit_snapshots_capture_shape')
         ORDER BY conname`,
            [table('commit_snapshots'), table('installations')],
          )
        ).rows,
      ).toEqual(constraints.rows);
      expect(
        (
          await postgres.worker.query(
            `SELECT rolsuper,rolbypassrls,rolcreaterole,rolcreatedb FROM pg_roles WHERE rolname=current_user`,
          )
        ).rows,
      ).toEqual(role.rows);
      await expect(
        runtime.query(`SELECT * FROM ${table('commit_snapshots')}`),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        postgres.worker.query(`SELECT * FROM ${table('commit_snapshots')}`),
      ).rejects.toMatchObject({ code: '42501' });
      for (const tenant of tenants) {
        const client = await runtime.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SELECT set_config('app.tenant_id',$1,true)`, [tenant]);
          const rows = await client.query(
            `SELECT tenant_id,capture_document FROM ${table('commit_snapshots')}`,
          );
          expect(rows.rows).toEqual([{ tenant_id: tenant, capture_document: null }]);
          await expect(
            client.query(
              `INSERT INTO ${table('commit_snapshots')}(tenant_id,repository_id,pull_request_id,head_sha)
            SELECT $1,repository_id,pull_request_id,$2 FROM ${table('commit_snapshots')}`,
              [tenants.find((id) => id !== tenant), 'f'.repeat(40)],
            ),
          ).rejects.toMatchObject({ code: '42501' });
        } finally {
          await client.query('ROLLBACK');
          client.release();
        }
      }
    } finally {
      await runtime?.end();
      await postgres.close();
      await rm(staging, { recursive: true, force: true });
    }
  }, 60_000);
});
