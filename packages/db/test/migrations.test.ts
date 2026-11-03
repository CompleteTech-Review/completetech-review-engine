import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { discoverMigrations, MigrationError, runMigrations } from '../src/index.js';

const connectionString = process.env['DATABASE_URL'];
const migrationsDirectory = fileURLToPath(new URL('../migrations', import.meta.url));
const schema = `test_${Math.random().toString(36).slice(2, 10)}`;
const hasDatabase = typeof connectionString === 'string' && connectionString.length > 0;

describe.skipIf(!hasDatabase)('tenancy migrations', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = new Pool({ connectionString });
    await pool.query(`CREATE SCHEMA "${schema}"`);
    const result = await runMigrations(pool, { directory: migrationsDirectory, schema });
    expect(result.applied).toEqual(['0001']);
  });

  afterAll(async () => {
    if (pool !== undefined) {
      await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await pool.end();
    }
  });

  async function tenant(slug: string): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".tenants (slug, name) VALUES ($1, $2) RETURNING id`,
      [slug, slug],
    );
    return result.rows[0]?.id ?? '';
  }

  async function organization(tenantId: string, githubId: number, login: string): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".organizations (tenant_id, github_org_id, login)
       VALUES ($1, $2, $3) RETURNING id`,
      [tenantId, githubId, login],
    );
    return result.rows[0]?.id ?? '';
  }

  async function installation(
    tenantId: string,
    organizationId: string,
    githubId: number,
  ): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO "${schema}".installations
         (tenant_id, organization_id, github_installation_id, app_slug)
       VALUES ($1, $2, $3, 'completetech-review') RETURNING id`,
      [tenantId, organizationId, githubId],
    );
    return result.rows[0]?.id ?? '';
  }

  it('creates every tenant-scoped table with a tenant_id column', async () => {
    const tables = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = $1 AND table_type = 'BASE TABLE'`,
      [schema],
    );
    const names = tables.rows.map((row) => row.table_name);
    expect(names).toEqual(
      expect.arrayContaining([
        'tenants',
        'organizations',
        'repositories',
        'installations',
        'members',
        'roles',
        'member_roles',
      ]),
    );

    for (const table of names.filter((name) => !['tenants', 'schema_migrations'].includes(name))) {
      const columns = await pool.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = $2`,
        [schema, table],
      );
      expect(
        columns.rows.map((row) => row.column_name),
        `${table} must be tenant scoped`,
      ).toContain('tenant_id');
    }
  });

  it('enforces unique constraints inside a tenant', async () => {
    const tenantId = await tenant('acme');
    await organization(tenantId, 1001, 'acme');

    await expect(organization(tenantId, 1001, 'acme-other')).rejects.toMatchObject({
      code: '23505',
    });
    await expect(organization(tenantId, 1002, 'acme')).rejects.toMatchObject({ code: '23505' });
  });

  it('rejects a repository that references another tenant organization', async () => {
    const tenantA = await tenant('tenant-a');
    const tenantB = await tenant('tenant-b');
    const orgA = await organization(tenantA, 2001, 'tenant-a');
    const installationA = await installation(tenantA, orgA, 3001);

    await expect(
      pool.query(
        `INSERT INTO "${schema}".repositories
           (tenant_id, organization_id, installation_id, github_repo_id, full_name)
         VALUES ($1, $2, $3, 4001, 'tenant-a/repo')`,
        [tenantB, orgA, installationA],
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('rejects a repository that uses an installation from another organization', async () => {
    const tenantId = await tenant('same-tenant');
    const orgA = await organization(tenantId, 5001, 'same-org-a');
    const orgB = await organization(tenantId, 5002, 'same-org-b');
    const installationA = await installation(tenantId, orgA, 6001);

    await expect(
      pool.query(
        `INSERT INTO "${schema}".repositories
           (tenant_id, organization_id, installation_id, github_repo_id, full_name)
         VALUES ($1, $2, $3, 6002, 'same-org-b/repo')`,
        [tenantId, orgB, installationA],
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('applies nothing on a second run', async () => {
    const result = await runMigrations(pool, { directory: migrationsDirectory, schema });
    expect(result.applied).toEqual([]);
  });

  it('rejects a migration that changes after it was applied', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'ctr-migrations-'));
    const schemaCopy = `test_${Math.random().toString(36).slice(2, 10)}`;
    const source = discoverMigrations(migrationsDirectory)[0];
    if (source === undefined) {
      throw new Error('expected a migration fixture');
    }
    writeFileSync(join(directory, source.name), source.sql, 'utf8');

    try {
      await pool.query(`CREATE SCHEMA "${schemaCopy}"`);
      await runMigrations(pool, { directory, schema: schemaCopy });
      writeFileSync(join(directory, source.name), `${source.sql}\n-- edited`, 'utf8');

      await expect(runMigrations(pool, { directory, schema: schemaCopy })).rejects.toThrow(
        MigrationError,
      );
      await expect(runMigrations(pool, { directory, schema: schemaCopy })).rejects.toThrow(
        'changed after it was applied',
      );
    } finally {
      await pool.query(`DROP SCHEMA IF EXISTS "${schemaCopy}" CASCADE`);
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
