import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  openTenantDatabase,
  type TenantDatabase,
  type TenantQueries,
} from '../src/tenant-database.js';
import {
  openAuthorizationAuditStore,
  writeTenantAuthorization,
  type TenantAuthorizationEvent,
} from '../src/authorization-audit.js';
import { startAuthorizationFixture } from './support/authorization-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const unresolved = () => ({
  id: randomUUID(),
  actor: { status: 'unresolved' as const },
  action: 'unknown' as const,
  scope: 'unknown' as const,
  reason: 'unknown_action' as const,
});

describe('authorization adapter input validation', () => {
  it('writes a dedicated provider connection decision through the tenant transaction', async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ rows: [{ matches: true }] });
    const transaction = vi.fn(async (_tenant, callback) => callback({ query }));
    const event: TenantAuthorizationEvent = {
      id: randomUUID(),
      tenantId: randomUUID(),
      actor: { type: 'user', id: 'user' },
      action: 'provider_connection_test',
      scope: 'tenant',
      outcome: 'deny',
      reason: 'access_denied',
    };
    await writeTenantAuthorization({ transaction } as unknown as TenantDatabase, event);
    expect(query.mock.calls[1]![1][4]).toBe('authorization.provider_connection_test.deny');
  });
  it('rejects invalid events before opening a transaction', async () => {
    const transaction = vi.fn();
    const database = { transaction, close: vi.fn() } as TenantDatabase;
    const event: TenantAuthorizationEvent = {
      id: randomUUID(),
      tenantId: randomUUID(),
      actor: { type: 'user', id: 'verified:42' },
      action: 'review',
      scope: 'repository',
      outcome: 'allow',
      reason: 'permitted',
    };
    for (const invalid of [
      { ...event, id: 'bad' },
      { ...event, tenantId: 'bad' },
      { ...event, actor: { type: 'user', id: 'bad\nactor' } },
      { ...event, action: 'admin' },
      { ...event, scope: 'global' },
      { ...event, outcome: 'allow', reason: 'access_denied' },
      { ...event, headSha: 'untrusted' },
    ])
      await expect(
        writeTenantAuthorization(database, invalid as TenantAuthorizationEvent),
      ).rejects.toThrow('Invalid tenant authorization event');
    expect(transaction).not.toHaveBeenCalled();
  });
  it('writes workflow validation decisions through the tenant audit adapter', async () => {
    const query = vi.fn(async (sql: string) => ({
      rows: sql.startsWith('SELECT tenant_id') ? [{ matches: true }] : [],
    }));
    const transaction = vi.fn(async (_tenant: string, run: (queries: unknown) => Promise<void>) =>
      run({ query }),
    );
    const database = { transaction, close: vi.fn() } as unknown as TenantDatabase;
    await writeTenantAuthorization(database, {
      id: randomUUID(),
      tenantId: randomUUID(),
      actor: { type: 'user', id: 'verified:42' },
      action: 'workflow_validate',
      scope: 'tenant',
      outcome: 'allow',
      reason: 'permitted',
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO audit_events'),
      expect.arrayContaining(['authorization.workflow_validate.allow']),
    );
  });
  it('rejects legacy combined/invalid configuration without a migration credential fallback', () => {
    for (const options of [
      'postgresql://migration:PRIVATE@localhost/postgres',
      {},
      { schema: 'public,other' },
      {
        tenantConnectionString: 'postgresql://localhost/postgres',
        securityConnectionString: 'https://example.com',
      },
    ])
      expect(() => openAuthorizationAuditStore(options as never)).toThrow(
        'Authorization audit unavailable',
      );
  });
});

describe.skipIf(!enabled)('authorization adapter with checked real PostgreSQL roles', () => {
  let fixture: Awaited<ReturnType<typeof startAuthorizationFixture>>;
  beforeAll(async () => {
    fixture = await startAuthorizationFixture();
  }, 30_000);
  afterAll(async () => {
    await fixture?.close();
  });

  it('uses independent stores in one configured schema, converges equal retries and rejects conflicts', async () => {
    const store = fixture.store();
    const event = fixture.event();
    await Promise.all(Array.from({ length: 4 }, () => store.writeTenant(event)));
    const security = unresolved();
    await store.writeSecurity(security);
    await store.writeSecurity({
      ...unresolved(),
      action: 'workflow_validate',
      scope: 'tenant',
      reason: 'unauthenticated',
    });
    await store.writeTenant({ ...fixture.event(), action: 'workflow_validate', scope: 'tenant' });
    await expect(
      store.writeTenant({ ...event, reason: 'access_denied', outcome: 'deny' }),
    ).rejects.toThrow('Authorization audit unavailable');
    await expect(store.writeTenant({ ...event, tenantId: fixture.tenantB })).rejects.toThrow(
      'Authorization audit unavailable',
    );
    const rows = await fixture.admin.query(
      `SELECT tenant_id, details FROM "${fixture.schema}".audit_events WHERE id=$1`,
      [event.id],
    );
    expect(rows.rows).toEqual([
      { tenant_id: fixture.tenantA, details: { outcome: 'allow', reason: 'permitted' } },
    ]);
    expect(
      (
        await fixture.admin.query(
          `SELECT id FROM "${fixture.schema}".security_audit_events WHERE id=$1`,
          [security.id],
        )
      ).rowCount,
    ).toBe(1);
  });

  it('converges concurrent equal retries across both audit unique constraints', async () => {
    // Fresh pools exercise the speculative insertion race between PRIMARY KEY (id)
    // and UNIQUE (id, tenant_id), rather than only retrying an already committed row.
    for (let round = 0; round < 64; round++) {
      const store = fixture.store();
      const event = fixture.event();
      try {
        const writes = await Promise.allSettled(
          Array.from({ length: 4 }, () => store.writeTenant(event)),
        );
        expect(
          writes.map((write) => write.status),
          `concurrent retry round ${round}`,
        ).toEqual(['fulfilled', 'fulfilled', 'fulfilled', 'fulfilled']);
        const rows = await fixture.admin.query(
          `SELECT tenant_id, details FROM "${fixture.schema}".audit_events WHERE id=$1`,
          [event.id],
        );
        expect(rows.rows).toEqual([
          { tenant_id: fixture.tenantA, details: { outcome: 'allow', reason: 'permitted' } },
        ]);
        await expect(
          store.writeTenant({ ...event, outcome: 'deny', reason: 'access_denied' }),
        ).rejects.toThrow('Authorization audit unavailable');
        await expect(store.writeTenant({ ...event, tenantId: fixture.tenantB })).rejects.toThrow(
          'Authorization audit unavailable',
        );
      } finally {
        await store.close();
      }
    }
  });

  it('alternates verified tenants without leaking pooled context and discards retained facades', async () => {
    const database = openTenantDatabase({
      connectionString: fixture.options.tenantConnectionString,
      schema: fixture.schema,
      maxConnections: 1,
    });
    try {
      let retained: TenantQueries | undefined;
      for (const tenant of [fixture.tenantA, fixture.tenantB, fixture.tenantA]) {
        await writeTenantAuthorization(database, fixture.event(tenant));
        await database.transaction(tenant, async (queries) => {
          retained = queries;
          expect((await queries.query('SELECT DISTINCT tenant_id FROM audit_events')).rows).toEqual(
            [{ tenant_id: tenant }],
          );
        });
        await expect(retained!.query('SELECT 1')).rejects.toThrow();
      }
    } finally {
      await database.close();
    }
  });

  it('refuses swapped credentials and an all-powerful combined credential', async () => {
    const swapped = fixture.store({
      tenantConnectionString: fixture.options.securityConnectionString,
      securityConnectionString: fixture.options.tenantConnectionString,
    });
    await expect(swapped.writeTenant(fixture.event())).rejects.toThrow(
      'Authorization audit unavailable',
    );
    await expect(swapped.writeSecurity(unresolved())).rejects.toThrow(
      'Authorization audit unavailable',
    );
    const migrationUrl = new URL(fixture.options.tenantConnectionString);
    migrationUrl.username = 'auth_tenant';
    await fixture.admin.query('ALTER ROLE auth_tenant SUPERUSER');
    try {
      const combined = fixture.store({
        tenantConnectionString: migrationUrl.toString(),
        securityConnectionString: migrationUrl.toString(),
      });
      await expect(combined.writeTenant(fixture.event())).rejects.toThrow(
        'Authorization audit unavailable',
      );
      await expect(combined.writeSecurity(unresolved())).rejects.toThrow(
        'Authorization audit unavailable',
      );
    } finally {
      await fixture.admin.query('ALTER ROLE auth_tenant NOSUPERUSER');
    }
  });

  it('rejects column-only global/tenant privileges and restores valid writes after revocation', async () => {
    const store = fixture.store();
    await fixture.admin.query(
      `GRANT SELECT(id) ON "${fixture.schema}".security_audit_events TO auth_tenant`,
    );
    try {
      await expect(store.writeTenant(fixture.event())).rejects.toThrow(
        'Authorization audit unavailable',
      );
    } finally {
      await fixture.admin.query(
        `REVOKE SELECT(id) ON "${fixture.schema}".security_audit_events FROM auth_tenant`,
      );
    }
    await fixture.admin.query(`GRANT SELECT(id) ON "${fixture.schema}".tenants TO auth_security`);
    try {
      await expect(store.writeSecurity(unresolved())).rejects.toThrow(
        'Authorization audit unavailable',
      );
    } finally {
      await fixture.admin.query(
        `REVOKE SELECT(id) ON "${fixture.schema}".tenants FROM auth_security`,
      );
    }
    await store.writeTenant(fixture.event());
    await store.writeSecurity(unresolved());
  });

  it('rejects foreign-schema base table grants including column-only grants', async () => {
    const store = fixture.store();
    await fixture.admin.query(
      'CREATE SCHEMA foreign_auth; CREATE TABLE foreign_auth.records(id int)',
    );
    for (const role of ['auth_tenant', 'auth_security']) {
      await fixture.admin.query(
        `GRANT USAGE ON SCHEMA foreign_auth TO ${role}; GRANT SELECT(id) ON foreign_auth.records TO ${role}`,
      );
      try {
        await expect(
          role === 'auth_tenant'
            ? store.writeTenant(fixture.event())
            : store.writeSecurity(unresolved()),
        ).rejects.toThrow('Authorization audit unavailable');
      } finally {
        await fixture.admin.query(`REVOKE SELECT(id) ON foreign_auth.records FROM ${role}`);
      }
    }
    await fixture.admin.query('DROP SCHEMA foreign_auth CASCADE');
    await store.writeTenant(fixture.event());
  });

  it('rejects aborted writes and closed stores without adding records', async () => {
    const store = fixture.store();
    const controller = new AbortController();
    controller.abort();
    const event = fixture.event();
    await expect(store.writeTenant(event, controller.signal)).rejects.toThrow(
      'Authorization audit unavailable',
    );
    await expect(store.writeSecurity(unresolved(), controller.signal)).rejects.toThrow(
      'Authorization audit unavailable',
    );
    await store.close();
    await expect(store.writeTenant(event)).rejects.toThrow('Authorization audit unavailable');
    await expect(store.writeSecurity(unresolved())).rejects.toThrow(
      'Authorization audit unavailable',
    );
    expect(
      (
        await fixture.admin.query(`SELECT id FROM "${fixture.schema}".audit_events WHERE id=$1`, [
          event.id,
        ])
      ).rowCount,
    ).toBe(0);
  });

  it('fails closed when a trusted callback swallows a SQL error before the adapter runs', async () => {
    const real = openTenantDatabase({
      connectionString: fixture.options.tenantConnectionString,
      schema: fixture.schema,
    });
    const database: TenantDatabase = {
      close: () => real.close(),
      transaction: (tenant, operation, signal) =>
        real.transaction(
          tenant,
          async (queries) => {
            try {
              await queries.query('SELECT no_such_authorization_column FROM audit_events');
            } catch {
              /* simulate incorrect trusted callback */
            }
            return operation(queries);
          },
          signal,
        ),
    };
    try {
      await expect(writeTenantAuthorization(database, fixture.event())).rejects.toThrow(
        'Authorization audit unavailable',
      );
    } finally {
      await real.close();
    }
  });

  it('rejects the real COMMIT response of ROLLBACK after the adapter completed its writes', async () => {
    const real = openTenantDatabase({
      connectionString: fixture.options.tenantConnectionString,
      schema: fixture.schema,
    });
    const event = fixture.event();
    let adapterCompleted = false;
    let swallowedSqlState: string | undefined;
    const database: TenantDatabase = {
      close: () => real.close(),
      transaction: (tenant, operation, signal) =>
        real.transaction(
          tenant,
          async (queries) => {
            const result = await operation(queries);
            adapterCompleted = true;
            // All adapter queries succeeded. Leave the real transaction aborted immediately
            // before returning: the factory's next query is COMMIT, which returns ROLLBACK.
            try {
              await queries.query('SELECT no_such_authorization_column FROM audit_events');
            } catch (error) {
              swallowedSqlState = (error as { code?: string }).code;
            }
            return result;
          },
          signal,
        ),
    };
    try {
      await expect(writeTenantAuthorization(database, event)).rejects.toThrow(
        'Authorization audit unavailable',
      );
      expect(adapterCompleted).toBe(true);
      expect(swallowedSqlState).toBe('42703');
      expect(
        (
          await fixture.admin.query(`SELECT id FROM "${fixture.schema}".audit_events WHERE id=$1`, [
            event.id,
          ])
        ).rowCount,
      ).toBe(0);
    } finally {
      await real.close();
    }
  });

  it('recovers equal retries when confirmation is lost after the real transaction committed', async () => {
    const real = openTenantDatabase({
      connectionString: fixture.options.tenantConnectionString,
      schema: fixture.schema,
    });
    let loseConfirmation = true;
    const database: TenantDatabase = {
      close: () => real.close(),
      async transaction(tenant, operation, signal) {
        const value = await real.transaction(tenant, operation, signal);
        if (loseConfirmation) {
          loseConfirmation = false;
          throw new Error('synthetic lost adapter confirmation');
        }
        return value;
      },
    };
    const event = fixture.event();
    try {
      await expect(writeTenantAuthorization(database, event)).rejects.toThrow(
        'Authorization audit unavailable',
      );
      await writeTenantAuthorization(database, event);
      expect(
        (
          await fixture.admin.query(`SELECT id FROM "${fixture.schema}".audit_events WHERE id=$1`, [
            event.id,
          ])
        ).rowCount,
      ).toBe(1);
    } finally {
      await real.close();
    }
  });

  it('cancels an in-flight locked tenant write and permits a later healthy write', async () => {
    const store = fixture.store();
    const lock = await fixture.admin.connect();
    const event = fixture.event();
    const controller = new AbortController();
    try {
      await lock.query('BEGIN');
      await lock.query(`LOCK TABLE "${fixture.schema}".audit_events IN ACCESS EXCLUSIVE MODE`);
      const write = store.writeTenant(event, controller.signal);
      setTimeout(() => controller.abort(), 100);
      await expect(write).rejects.toThrow('Authorization audit unavailable');
    } finally {
      await lock.query('ROLLBACK');
      lock.release();
    }
    await store.writeTenant(fixture.event());
    expect(
      (
        await fixture.admin.query(`SELECT id FROM "${fixture.schema}".audit_events WHERE id=$1`, [
          event.id,
        ])
      ).rowCount,
    ).toBe(0);
  });

  it('refuses absent schemas rather than falling back to another namespace', async () => {
    const store = fixture.store({ schema: 'absent_authorization_schema' });
    await expect(store.writeTenant(fixture.event())).rejects.toThrow(
      'Authorization audit unavailable',
    );
    await expect(store.writeSecurity(unresolved())).rejects.toThrow(
      'Authorization audit unavailable',
    );
  });

  it('sanitizes unavailable driver/credential errors without retaining private markers', async () => {
    const store = fixture.store({
      tenantConnectionString: 'postgresql://PRIVATE-TENANT:PRIVATE-SECRET@127.0.0.1:1/postgres',
      securityConnectionString: 'postgresql://PRIVATE-GLOBAL:PRIVATE-SECRET@127.0.0.1:1/postgres',
    });
    for (const write of [
      () => store.writeTenant(fixture.event()),
      () => store.writeSecurity(unresolved()),
    ]) {
      const error = await write().catch((error: unknown) => error);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe('Authorization audit unavailable');
      expect((error as Error).cause).toBeUndefined();
      expect(JSON.stringify(error)).not.toContain('PRIVATE-');
    }
  });
});
