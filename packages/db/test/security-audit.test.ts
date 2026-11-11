import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { writeUnknownTenantDenial, type SecurityDenial } from '../src/security-audit.js';
import { withMigrationFixture } from './support/migration-fixture.js';

const directory = fileURLToPath(new URL('../migrations/', import.meta.url));
const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const event = (): SecurityDenial => ({
  id: randomUUID(),
  actor: { status: 'unresolved' },
  action: 'unknown',
  scope: 'unknown',
  reason: 'tenant_unresolved',
});

describe.skipIf(!enabled)('security denial storage', () => {
  it('persists truthful denials, retries safely, and protects the append-only history', async () => {
    await withMigrationFixture(directory, async ({ pool, schema, up }) => {
      await up();
      pool.on('connect', (client) => {
        void client.query(`SET search_path TO "${schema}", public`);
      });
      try {
        const first = event();
        await Promise.all(Array.from({ length: 4 }, () => writeUnknownTenantDenial(pool, first)));
        const verified: SecurityDenial = {
          ...event(),
          actor: { status: 'verified', type: 'user', id: 'user:42' },
          headSha: 'a'.repeat(40),
          correlationId: randomUUID(),
        };
        await writeUnknownTenantDenial(pool, verified);
        await writeUnknownTenantDenial(pool, verified);
        const rows = await pool.query('SELECT * FROM security_audit_events ORDER BY actor_status');
        expect(rows.rowCount).toBe(2);
        expect(rows.rows[0]).toMatchObject({
          outcome: 'deny',
          actor_status: 'unresolved',
          actor_id: null,
        });
        expect(rows.rows[1]).toMatchObject({
          outcome: 'deny',
          actor_status: 'verified',
          actor_id: 'user:42',
        });
        await expect(
          writeUnknownTenantDenial(pool, { ...first, reason: 'access_denied' }),
        ).rejects.toThrow('Conflicting');
        await expect(
          writeUnknownTenantDenial(pool, { ...first, token: 'secret' } as SecurityDenial),
        ).rejects.toThrow('Invalid');
        await expect(
          writeUnknownTenantDenial(pool, {
            ...first,
            actor: { status: 'verified', type: 'user', id: 'x'.repeat(129) },
          }),
        ).rejects.toThrow('Invalid');
        await expect(
          pool.query(
            "INSERT INTO security_audit_events (id, outcome, actor_status, action, scope, reason) VALUES ($1, 'allow', 'unresolved', 'unknown', 'unknown', 'access_denied')",
            [randomUUID()],
          ),
        ).rejects.toThrow();
        for (const sql of [
          'UPDATE security_audit_events SET reason = reason',
          'DELETE FROM security_audit_events',
          'TRUNCATE security_audit_events',
          'TRUNCATE security_audit_events CASCADE',
        ])
          await expect(pool.query(sql)).rejects.toThrow('append-only');
        const ambiguous = event();
        const simulated = {
          connect: async () => {
            const client = await pool.connect();
            return {
              query: async (sql: string, values?: unknown[]) => {
                const result = await client.query(sql, values);
                if (sql === 'COMMIT') throw new Error('lost commit response');
                return result;
              },
              release: () => client.release(),
            };
          },
        } as unknown as Pool;
        await expect(writeUnknownTenantDenial(simulated, ambiguous)).rejects.toThrow(
          'lost commit response',
        );
        await writeUnknownTenantDenial(pool, ambiguous);
        expect(
          (await pool.query('SELECT id FROM security_audit_events WHERE id = $1', [ambiguous.id]))
            .rowCount,
        ).toBe(1);
        const unavailable = {
          connect: async () => {
            throw new Error('unavailable');
          },
        } as unknown as Pool;
        await expect(writeUnknownTenantDenial(unavailable, event())).rejects.toThrow('unavailable');
        const business = await pool.connect();
        try {
          await business.query('BEGIN');
          const independent = event();
          await writeUnknownTenantDenial(pool, independent);
          await business.query('ROLLBACK');
          expect(
            (
              await pool.query('SELECT id FROM security_audit_events WHERE id = $1', [
                independent.id,
              ])
            ).rowCount,
          ).toBe(1);
        } finally {
          business.release();
        }
      } finally {
        pool.removeAllListeners('connect');
      }
    });
  });
});
