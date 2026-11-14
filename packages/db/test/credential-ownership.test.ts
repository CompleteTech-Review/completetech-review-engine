import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrations.js';
import { writeUnknownTenantDenial } from '../src/security-audit.js';
import { openTenantDatabase, type TenantDatabase } from '../src/tenant-database.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const profiles = ['tenant', 'security'] as const;
type Profile = (typeof profiles)[number];
const ownerships = [
  'configured schema',
  'another durable schema',
  'current database',
  'implicit database-owner schema',
] as const;
type Ownership = (typeof ownerships)[number];
const identifier = (value: string) => `"${value.replaceAll('"', '""')}"`;

describe.skipIf(!enabled)('checked credentials reject retained ownership', () => {
  let fixture: DisposablePostgres;
  let tenant: TenantDatabase;
  let tenantRaw: Pool;
  let security: Pool;
  let databaseOwner: string;
  let publicOwner: string;
  const tenantId = randomUUID();
  const password = randomUUID();
  const roles = { tenant: 'ownership_tenant', security: 'ownership_security' } as const;

  beforeAll(async () => {
    fixture = await startDisposablePostgres();
    await runMigrations(fixture.worker, {
      directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
      schema: fixture.schema,
    });
    databaseOwner = (
      await fixture.admin.query<{ owner: string }>(
        'SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = current_database()',
      )
    ).rows[0]!.owner;
    publicOwner = (
      await fixture.admin.query<{ owner: string }>(
        "SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = 'public'",
      )
    ).rows[0]!.owner;
    for (const role of Object.values(roles)) {
      await fixture.admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
      await fixture.admin.query(`GRANT USAGE ON SCHEMA "${fixture.schema}" TO ${role}`);
    }
    await fixture.admin.query(`GRANT SELECT ON "${fixture.schema}".tenants TO ${roles.tenant}`);
    await fixture.admin.query(
      `GRANT SELECT, INSERT ON "${fixture.schema}".security_audit_events TO ${roles.security}`,
    );
    await fixture.admin.query(
      `INSERT INTO "${fixture.schema}".tenants (id,slug,name) VALUES ($1,'ownership-test','Ownership test')`,
      [tenantId],
    );
    const connectionString = (role: string) => {
      const url = new URL('postgresql://localhost/postgres');
      url.username = role;
      url.password = password;
      url.searchParams.set('host', String(fixture.worker.options.host));
      url.searchParams.set('port', String(fixture.worker.options.port));
      return url.toString();
    };
    tenant = openTenantDatabase({
      connectionString: connectionString(roles.tenant),
      schema: fixture.schema,
      maxConnections: 1,
    });
    const raw = (profile: Profile) =>
      new Pool({
        connectionString: connectionString(roles[profile]),
        options: `-c search_path=${fixture.schema},public`,
        connectionTimeoutMillis: 2000,
        max: 1,
      });
    tenantRaw = raw('tenant');
    security = raw('security');
    fixture.registerPool(tenantRaw);
    fixture.registerPool(security);
  }, 30_000);

  afterAll(async () => {
    try {
      await tenant?.close();
    } finally {
      await fixture?.close();
    }
  });

  async function check(profile: Profile, unsafe: boolean): Promise<void> {
    if (profile === 'tenant') {
      let called = false;
      const operation = tenant.transaction(tenantId, async (queries) => {
        called = true;
        return (await queries.query('SELECT id FROM tenants')).rows;
      });
      if (unsafe) {
        await expect(operation).rejects.toMatchObject({ reason: 'unsafe_role' });
        expect(called).toBe(false);
      } else {
        await expect(operation).resolves.toEqual([{ id: tenantId }]);
        expect(called).toBe(true);
      }
      return;
    }
    const id = randomUUID();
    const operation = writeUnknownTenantDenial(security, {
      id,
      actor: { status: 'unresolved' },
      action: 'unknown',
      scope: 'unknown',
      reason: 'tenant_unresolved',
    });
    if (unsafe) await expect(operation).rejects.toThrow('Security audit unavailable');
    else await expect(operation).resolves.toBeUndefined();
    expect(
      (
        await fixture.admin.query(
          `SELECT id FROM "${fixture.schema}".security_audit_events WHERE id=$1`,
          [id],
        )
      ).rowCount,
    ).toBe(unsafe ? 0 : 1);
  }

  // Use a real login connection to demonstrate the retained grant/drop power.
  // Its effects are rolled back before checking the application boundary.
  async function ownershipPower(profile: Profile, sql: string[]): Promise<void> {
    const client = await (profile === 'tenant' ? tenantRaw : security).connect();
    try {
      await client.query('BEGIN');
      for (const statement of sql) await client.query(statement);
    } finally {
      try {
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    }
  }

  async function withOwnership(
    profile: Profile,
    ownership: Ownership,
    operation: () => Promise<void>,
  ): Promise<void> {
    const role = roles[profile];
    const other = 'ownership_other';
    const configured = ownership === 'configured schema';
    if (configured || ownership === 'another durable schema') {
      const schema = configured ? fixture.schema : other;
      if (!configured) {
        await fixture.admin.query(`CREATE SCHEMA ${other}`);
        // The schema owner must still be able to drop objects owned by somebody else.
        await fixture.admin.query(`CREATE TABLE ${other}.administrator_owned (id integer)`);
      }
      const prior = (
        await fixture.admin.query<{ owner: string }>(
          'SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname=$1',
          [schema],
        )
      ).rows[0]!.owner;
      try {
        await fixture.admin.query(`ALTER SCHEMA ${identifier(schema)} OWNER TO ${role}`);
        await fixture.admin.query(`REVOKE CREATE ON SCHEMA ${identifier(schema)} FROM ${role}`);
        expect(
          (
            await fixture.admin.query<{ ordinary: boolean }>(
              "SELECT has_schema_privilege($1,$2,'CREATE') AS ordinary",
              [role, schema],
            )
          ).rows[0]!.ordinary,
        ).toBe(false);
        await ownershipPower(profile, [
          `GRANT CREATE ON SCHEMA ${identifier(schema)} TO ${role}`,
          `DROP SCHEMA ${identifier(schema)} CASCADE`,
        ]);
        // Rollback restored the schema and the self-revoked ordinary privilege.
        expect(
          (
            await fixture.admin.query<{ ordinary: boolean }>(
              "SELECT has_schema_privilege($1,$2,'CREATE') AS ordinary",
              [role, schema],
            )
          ).rows[0]!.ordinary,
        ).toBe(false);
        await operation();
      } finally {
        await fixture.admin.query(
          `ALTER SCHEMA ${identifier(schema)} OWNER TO ${identifier(prior)}`,
        );
        if (!configured) await fixture.admin.query(`DROP SCHEMA ${other} CASCADE`);
        else {
          // ALTER OWNER rewrites owner ACL entries, including an existing grant
          // to the new owner. Restore the fixture's separate login grants.
          for (const service of Object.values(roles))
            await fixture.admin.query(`GRANT USAGE ON SCHEMA "${fixture.schema}" TO ${service}`);
        }
      }
      return;
    }
    try {
      // Isolate the database check from direct schema ownership in one case;
      // preserve the implicit pg_database_owner relationship in the other.
      await fixture.admin.query(
        `ALTER SCHEMA public OWNER TO ${ownership === 'current database' ? 'ctr' : 'pg_database_owner'}`,
      );
      await fixture.admin.query(`ALTER DATABASE postgres OWNER TO ${role}`);
      await fixture.admin.query(`REVOKE CREATE ON DATABASE postgres FROM ${role}`);
      expect(
        (
          await fixture.admin.query<{ ordinary: boolean }>(
            "SELECT has_database_privilege($1,current_database(),'CREATE') AS ordinary",
            [role],
          )
        ).rows[0]!.ordinary,
      ).toBe(false);
      if (ownership === 'implicit database-owner schema') {
        expect(
          (
            await fixture.admin.query<{ direct: boolean; effective: boolean }>(
              `SELECT n.nspowner = r.oid AS direct, pg_has_role(r.oid,n.nspowner,'USAGE') AS effective
             FROM pg_namespace n CROSS JOIN pg_roles r WHERE n.nspname='public' AND r.rolname=$1`,
              [role],
            )
          ).rows[0],
        ).toEqual({ direct: false, effective: true });
      }
      await ownershipPower(profile, [
        `GRANT CREATE ON DATABASE postgres TO ${role}`,
        'CREATE SCHEMA ownership_database_probe',
      ]);
      expect(
        (
          await fixture.admin.query<{ ordinary: boolean }>(
            "SELECT has_database_privilege($1,current_database(),'CREATE') AS ordinary",
            [role],
          )
        ).rows[0]!.ordinary,
      ).toBe(false);
      await operation();
    } finally {
      await fixture.admin.query(`ALTER DATABASE postgres OWNER TO ${identifier(databaseOwner)}`);
      await fixture.admin.query(`ALTER SCHEMA public OWNER TO ${identifier(publicOwner)}`);
    }
  }

  it('accepts the least-privileged non-owner tenant and audit roles', async () => {
    for (const profile of profiles) await check(profile, false);
  });

  for (const profile of profiles) {
    it.each(ownerships)(`rejects ${profile} credentials retaining %s power`, async (ownership) => {
      await withOwnership(profile, ownership, () => check(profile, true));
      // Restoring administrator ownership makes the same pooled credential safe again.
      await check(profile, false);
    });
  }
});
