import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import process from 'node:process';
import { Agent, request } from 'node:http';
import { parseConfig } from '@ctr/config';
import { buildApp } from '../../src/app.ts';
import { startAuthorizationFixture } from '../../../../packages/db/test/support/authorization-fixture.ts';

const fixture = await startAuthorizationFixture();
const store = fixture.store();
let effectCount = 0;
const app = buildApp({
  config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
  authorization: {
    audit: store,
    resolve: async (request) =>
      request.headers['x-test-principal'] === 'verified'
        ? {
            tenantId: fixture.tenantA,
            actor: { type: 'user', id: 'verified:42' },
            actions: request.headers['x-test-grant'] === 'yes' ? ['review'] : [],
          }
        : null,
  },
});
app.post(
  '/test-protected/:tenant',
  {
    config: {
      authorization: {
        kind: 'protected',
        action: 'review',
        target: (request) => ({ tenantId: request.params.tenant, scope: 'tenant' }),
      },
    },
  },
  async () => {
    // The durable tenant record is observed before any effect, using fixture-only administration.
    const result = await fixture.admin.query(
      `SELECT count(*)::int AS n FROM "${fixture.schema}".audit_events WHERE action='authorization.review.allow'`,
    );
    assert.equal(result.rows[0].n, 1);
    effectCount++;
    return { ok: true };
  },
);
const agent = new Agent({ keepAlive: true });
try {
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const send = (tenant, headers = {}) =>
    new Promise((resolve, reject) => {
      const outgoing = request(
        `${address}/test-protected/${tenant}`,
        { method: 'POST', headers, agent },
        (response) => {
          response.on('error', reject);
          response.resume();
          response.on('end', () => resolve({ statusCode: response.statusCode }));
        },
      );
      outgoing.setTimeout(10_000, () => outgoing.destroy(new Error('HTTP fixture timeout')));
      outgoing.on('error', reject);
      outgoing.end();
    });
  assert.equal((await send(fixture.tenantA)).statusCode, 403);
  assert.equal((await send(fixture.tenantA, { 'x-test-principal': 'verified' })).statusCode, 403);
  assert.equal(
    (await send(fixture.tenantB, { 'x-test-principal': 'verified', 'x-test-grant': 'yes' }))
      .statusCode,
    403,
  );
  assert.equal(
    (await send(fixture.tenantA, { 'x-test-principal': 'verified', 'x-test-grant': 'yes' }))
      .statusCode,
    200,
  );
  assert.equal(
    (await send(randomUUID(), { 'x-test-principal': 'verified', 'x-test-grant': 'yes' }))
      .statusCode,
    403,
  );
  assert.equal(effectCount, 1);
  assert.equal(
    (await fixture.admin.query(`SELECT count(*)::int AS n FROM "${fixture.schema}".audit_events`))
      .rows[0].n,
    4,
  );
  assert.equal(
    (
      await fixture.admin.query(
        `SELECT count(*)::int AS n FROM "${fixture.schema}".security_audit_events`,
      )
    ).rows[0].n,
    1,
  );
  await store.close();
  assert.equal(
    (await send(fixture.tenantA, { 'x-test-principal': 'verified', 'x-test-grant': 'yes' }))
      .statusCode,
    503,
  );
  assert.equal(effectCount, 1);
  process.stdout.write(
    'owned PostgreSQL authorization HTTP integration passed: 1 effect, 4 tenant decisions, 1 unresolved denial\n',
  );
} finally {
  // This fixture owns both ends of the loopback connection, including idle keep-alive sockets.
  agent.destroy();
  try {
    await app.close();
  } finally {
    await fixture.close();
  }
}
