import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { startIdentitySessionFixture } from './support/identity-session-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const ciphertext = `v1.fixture.${'A'.repeat(16)}.c3ludGhldGljLWNpcGhlcnRleHQ.${'A'.repeat(22)}`;

describe.skipIf(!enabled)('identity migration rollback retention', () => {
  for (const kind of ['state', 'session', 'audit'] as const) {
    it(`refuses retained ${kind} and restores forced RLS as migration owner`, async () => {
      const fixture = await startIdentitySessionFixture();
      try {
        const { admin, schema, tenantA, memberA } = fixture;
        if (kind === 'state') {
          await admin.query(
            `INSERT INTO "${schema}".identity_oauth_states (tenant_id,app_namespace,github_app_id,state_hash,encrypted_verifier,expires_at) VALUES ($1,'review',8001,$2,$3,now()+interval '5 minutes')`,
            [tenantA, 'a'.repeat(64), ciphertext],
          );
        } else if (kind === 'session') {
          await admin.query(
            `INSERT INTO "${schema}".identity_sessions (id,tenant_id,app_namespace,github_app_id,session_hash,csrf_hash,member_id,github_user_id,login,encrypted_token,privilege_fingerprint,token_expires_at,absolute_expires_at) VALUES ($1,$2,'review',8001,$3,$4,$5,1001,'alice',$6,$7,now()+interval '7 minutes',now()+interval '5 minutes')`,
            [
              randomUUID(),
              tenantA,
              'b'.repeat(64),
              'c'.repeat(64),
              memberA,
              ciphertext,
              'd'.repeat(64),
            ],
          );
        } else {
          await admin.query(
            `INSERT INTO "${schema}".security_audit_events (id,actor_status,action,scope,reason) VALUES ($1,'unresolved','session','unknown','unauthenticated')`,
            [randomUUID()],
          );
        }
        const sql = await readFile(
          new URL('../migrations/0036_identity_sessions.down.sql', import.meta.url),
          'utf8',
        );
        const client = await fixture.worker.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
          await client.query('SET LOCAL row_security = off');
          await expect(client.query(sql)).rejects.toMatchObject({
            code: '23514',
            message: 'identity session rollback requires no retained identity data',
          });
        } finally {
          await client.query('ROLLBACK');
          client.release();
        }
        const flags = await admin.query(
          `SELECT relname, relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND relname IN ('identity_sessions','identity_oauth_states') ORDER BY relname`,
          [schema],
        );
        expect(flags.rows).toEqual([
          { relname: 'identity_oauth_states', relforcerowsecurity: true },
          { relname: 'identity_sessions', relforcerowsecurity: true },
        ]);
        const table =
          kind === 'state'
            ? 'identity_oauth_states'
            : kind === 'session'
              ? 'identity_sessions'
              : 'security_audit_events';
        expect(
          (await admin.query(`SELECT count(*)::int AS count FROM "${schema}"."${table}"`)).rows[0]
            ?.count,
        ).toBe(1);
        if (kind === 'audit') {
          await expect(
            admin.query(`DELETE FROM "${schema}".security_audit_events`),
          ).rejects.toThrow('append-only');
        }
      } finally {
        await fixture.close();
      }
    }, 30_000);
  }
});
