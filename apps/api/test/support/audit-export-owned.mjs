import assert from 'node:assert/strict';
import process from 'node:process';
import { exportTenantAudit } from '../../src/audit-export.ts';
import { listTenantAuditEvents, openTenantDatabase } from '@ctr/db';
import { startAuthorizationFixture } from '../../../../packages/db/test/support/authorization-fixture.ts';

const fixture = await startAuthorizationFixture();
let database;
try {
  const ids = Array.from(
    { length: 216 },
    (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
  );
  const tenantIds = ids.map((_, index) => (index === 215 ? fixture.tenantB : fixture.tenantA));
  const actors = ids.map((_, index) => (index % 3 === 0 ? 'verified:other' : 'verified:42'));
  const actions = ids.map((_, index) => (index % 4 === 0 ? 'model.deleted' : 'model.updated'));
  const resources = ids.map((_, index) => (index % 5 === 0 ? 'org/other' : 'org/repo'));
  const times = ids.map((_, index) =>
    index < 210
      ? '2026-01-15T12:00:00.123456Z'
      : [
          '2026-01-01T00:00:00.000000Z',
          '2026-01-01T00:00:00.000001Z',
          '2026-01-01T00:00:00.000999Z',
          '2026-01-31T23:59:59.999999Z',
          '2026-02-01T00:00:00.000000Z',
          '2026-01-15T12:00:00.123456Z',
        ][index - 210],
  );
  const schema = `"${fixture.schema}"`;
  await fixture.admin.query(
    `INSERT INTO ${schema}.audit_events
       (id, tenant_id, actor_type, actor_id, actor_login, action, scope, resource_type,
        resource_id, head_sha, details, request_id, occurred_at)
     SELECT id, tenant_id, 'user', actor_id, 'login-' || actor_id, action, 'repository',
            'repository', resource_id, NULL, jsonb_build_object('private_detail', 'do-not-export'),
            'request-' || id, occurred_at
       FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::text[], $5::text[], $6::timestamptz[])
         AS seed(id, tenant_id, actor_id, action, resource_id, occurred_at)`,
    [ids, tenantIds, actors, actions, resources, times],
  );

  database = openTenantDatabase({
    connectionString: fixture.options.tenantConnectionString,
    schema: fixture.schema,
  });
  const context = { verified: true, tenantAdmin: true, tenantId: fixture.tenantA };
  const range = { from: '2026-01-01T00:00:00.000Z', to: '2026-02-01T00:00:00.000Z' };
  const combined = {
    ...range,
    actorId: 'verified:42',
    action: 'model.updated',
    repositoryId: 'org/repo',
  };
  const direct = await fixture.admin.query(
    `SELECT id, occurred_at, actor_id, action, resource_type, resource_id
       FROM ${schema}.audit_events WHERE tenant_id = $1
       ORDER BY occurred_at DESC, id DESC`,
    [fixture.tenantA],
  );
  const expected = direct.rows
    .filter((row) => {
      const at = row.occurred_at.toISOString();
      return (
        at >= range.from &&
        at < range.to &&
        row.actor_id === combined.actorId &&
        row.action === combined.action &&
        row.resource_type === 'repository' &&
        row.resource_id === combined.repositoryId
      );
    })
    .map((row) => row.id);
  assert.ok(expected.length > 0);
  assert.ok(expected.length < 210);
  const read = (tenantId, query) => listTenantAuditEvents(database, tenantId, query);
  const complete = await exportTenantAudit(context, combined, read);
  assert.equal(complete.status, 'complete');
  assert.deepEqual(
    complete.events.map((event) => event.id),
    expected,
  );
  assert.equal(complete.events.length, expected.length);
  assert.equal(JSON.stringify(complete).includes('private_detail'), false);

  const all = await exportTenantAudit(context, range, read);
  assert.equal(all.status, 'complete');
  assert.equal(all.events.length, 214);
  const truncated = await exportTenantAudit(context, range, read, { outputLimit: 5 });
  assert.equal(truncated.status, 'truncated');
  assert.deepEqual(
    truncated.events.map((event) => event.id),
    all.events.slice(0, 5).map((event) => event.id),
  );
  const empty = await exportTenantAudit(
    context,
    { from: '2026-03-01T00:00:00.000Z', to: '2026-04-01T00:00:00.000Z' },
    read,
  );
  assert.deepEqual(empty, { status: 'complete', events: [] });

  let deniedCheckouts = 0;
  await assert.rejects(
    exportTenantAudit({ ...context, tenantAdmin: false }, range, async () => {
      deniedCheckouts++;
      return listTenantAuditEvents(database, fixture.tenantA);
    }),
    /unauthorized/,
  );
  assert.equal(deniedCheckouts, 0);

  let pageCalls = 0;
  const laterFailure = await exportTenantAudit(context, range, async (tenantId, query) => {
    pageCalls++;
    if (pageCalls === 2) throw new Error('fixture page failure');
    return listTenantAuditEvents(database, tenantId, query);
  });
  assert.deepEqual(laterFailure, { status: 'unavailable' });
  assert.equal(pageCalls, 2);
  process.stdout.write('2 pages, 206 rows, filters, truncation, denial and failure\n');
} finally {
  await database?.close();
  await fixture.close();
}
