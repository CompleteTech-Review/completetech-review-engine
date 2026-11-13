import { randomUUID } from 'node:crypto';
import { Pool, type PoolConfig } from 'pg';
import { writeUnknownTenantDenial, type SecurityDenial } from '../../src/security-audit.js';

// This subprocess intentionally installs no client, pool, or process error listener.
process.once('message', async (message: { config: PoolConfig; id: string }) => {
  const pool = new Pool({ ...message.config, max: 1, connectionTimeoutMillis: 2000 });
  const event: SecurityDenial = {
    id: message.id,
    actor: { status: 'unresolved' },
    action: 'unknown',
    scope: 'unknown',
    reason: 'tenant_unresolved',
  };
  try {
    const initial = await pool.connect();
    const pid = (await initial.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    const before = initial.listenerCount('error');
    initial.release();
    process.send?.({ kind: 'ready', pid });
    await new Promise<void>((resolve) => process.once('message', () => resolve()));
    let error: unknown;
    try {
      await writeUnknownTenantDenial(pool, event);
    } catch (caught) {
      error = caught;
    }
    const message = error instanceof Error ? error.message : 'unexpected success';
    const poolAfter = { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount };
    const visible = (
      await pool.query('SELECT id FROM security_audit_events WHERE id = $1', [event.id])
    ).rowCount;
    await writeUnknownTenantDenial(pool, { ...event, id: randomUUID() });
    const after = await pool.connect();
    const listeners = after.listenerCount('error');
    after.release();
    process.send?.({ kind: 'result', message, poolAfter, visible, before, listeners });
  } finally {
    await pool.end();
    process.disconnect?.();
  }
});
