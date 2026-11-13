import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';
import {
  writeTenantAuthorization,
  type TenantAuthorizationEvent,
} from '../src/authorization-audit.js';
import { writeUnknownTenantDenial } from '../src/security-audit.js';
import { withMigrationFixture } from './support/migration-fixture.js';

const directory = fileURLToPath(new URL('../migrations/', import.meta.url));
const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

describe('tenant authorization event validation', () => {
  it('rejects invalid identities and inconsistent outcomes before using the database', async () => {
    const connect = vi.fn();
    const pool = { connect } as unknown as Pool;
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
        writeTenantAuthorization(pool, invalid as TenantAuthorizationEvent),
      ).rejects.toThrow('Invalid tenant authorization event');
    expect(connect).not.toHaveBeenCalled();
  });
});

describe.skipIf(!enabled)('durable authorization decisions', () => {
  it('persists both stores, converges equal retries and rejects conflicting tenant decisions', async () => {
    await withMigrationFixture(directory, async ({ pool: fixturePool, schema, up }) => {
      await up();
      const pool = new Pool({
        ...fixturePool.options,
        password: fixturePool.options.password,
        options: `-c search_path=${schema},public -c default_transaction_isolation=serializable`,
        connectionTimeoutMillis: 1500,
      });
      try {
        expect(
          (await pool.query('SHOW default_transaction_isolation')).rows[0]
            ?.default_transaction_isolation,
        ).toBe('serializable');
        const tenantId = randomUUID();
        await pool.query('INSERT INTO tenants (id, slug, name) VALUES ($1, $2, $3)', [
          tenantId,
          `audit-${tenantId}`,
          'Audit fixture',
        ]);
        const event: TenantAuthorizationEvent = {
          id: randomUUID(),
          tenantId,
          actor: { type: 'user', id: 'verified:42' },
          action: 'review',
          scope: 'repository',
          outcome: 'allow',
          reason: 'permitted',
        };
        let ready = 0;
        let release!: () => void;
        const snapshotsReady = new Promise<void>((resolve) => {
          release = resolve;
        });
        const concurrentPool = {
          options: pool.options,
          connect: async () => {
            const client = await pool.connect();
            return new Proxy(client, {
              get(target, property) {
                if (property === 'query')
                  return async (text: string, values?: unknown[]) => {
                    const result = await target.query(text, values);
                    if (text.startsWith('BEGIN')) {
                      // Establish every transaction's snapshot before any conflicting insert.
                      await target.query('SELECT count(*) FROM audit_events');
                      if (++ready === 4) release();
                      await snapshotsReady;
                    }
                    return result;
                  };
                const value: unknown = Reflect.get(target, property, target);
                return typeof value === 'function' ? value.bind(target) : value;
              },
            });
          },
        } as unknown as Pool;
        await Promise.all(
          Array.from({ length: 4 }, () => writeTenantAuthorization(concurrentPool, event)),
        );
        const denied: TenantAuthorizationEvent = {
          ...event,
          id: randomUUID(),
          outcome: 'deny',
          reason: 'access_denied',
        };
        await writeTenantAuthorization(pool, denied);
        await writeUnknownTenantDenial(pool, {
          id: randomUUID(),
          actor: { status: 'unresolved' },
          action: 'unknown',
          scope: 'unknown',
          reason: 'unknown_action',
        });
        const rows = await pool.query(
          'SELECT actor_id, action, details FROM audit_events ORDER BY action',
        );
        expect(rows.rowCount).toBe(2);
        expect(rows.rows).toEqual([
          {
            actor_id: 'verified:42',
            action: 'authorization.review.allow',
            details: { outcome: 'allow', reason: 'permitted' },
          },
          {
            actor_id: 'verified:42',
            action: 'authorization.review.deny',
            details: { outcome: 'deny', reason: 'access_denied' },
          },
        ]);
        expect(
          (await pool.query('SELECT actor_status, actor_id FROM security_audit_events')).rows,
        ).toEqual([{ actor_status: 'unresolved', actor_id: null }]);
        await expect(writeTenantAuthorization(pool, { ...denied, id: event.id })).rejects.toThrow(
          'Authorization audit unavailable',
        );
        for (const conflict of [
          { ...event, tenantId: randomUUID() },
          { ...event, actor: { type: 'user' as const, id: 'other:42' } },
          { ...event, action: 'tech_writer' as const },
          { ...event, scope: 'tenant' as const },
          { ...event, headSha: 'b'.repeat(40) },
        ])
          await expect(writeTenantAuthorization(pool, conflict)).rejects.toThrow(
            'Authorization audit unavailable',
          );
        await expect(
          writeTenantAuthorization(pool, { ...event, id: randomUUID(), tenantId: randomUUID() }),
        ).rejects.toThrow('Authorization audit unavailable');
        await writeTenantAuthorization(pool, event);
        const ambiguous = { ...event, id: randomUUID() };
        const ambiguousPool = {
          options: { connectionTimeoutMillis: 1500 },
          connect: async () => {
            const client = await pool.connect();
            return new Proxy(client, {
              get(target, property) {
                if (property === 'query')
                  return async (text: string, values?: unknown[]) => {
                    const result = await target.query(text, values);
                    if (text === 'COMMIT') throw new Error('lost commit response');
                    return result;
                  };
                const value: unknown = Reflect.get(target, property, target);
                return typeof value === 'function' ? value.bind(target) : value;
              },
            });
          },
        } as unknown as Pool;
        await expect(writeTenantAuthorization(ambiguousPool, ambiguous)).rejects.toThrow(
          'Authorization audit unavailable',
        );
        await writeTenantAuthorization(pool, ambiguous);
        expect(
          (await pool.query('SELECT id FROM audit_events WHERE id = $1', [ambiguous.id])).rowCount,
        ).toBe(1);
        expect(
          (await pool.query('SELECT count(*)::int AS count FROM audit_events')).rows[0]?.count,
        ).toBe(3);
        for (const sql of [
          'UPDATE audit_events SET action = action',
          'DELETE FROM audit_events',
          'TRUNCATE audit_events CASCADE',
        ])
          await expect(pool.query(sql)).rejects.toThrow('append-only');
      } finally {
        await pool.end();
      }
    });
  });
});
