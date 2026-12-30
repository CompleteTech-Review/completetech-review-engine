import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ChangeAuditError,
  listTenantAuditEvents,
  writeChangeAudit,
  type ChangeAuditEvent,
} from '../src/change-audit.js';
import {
  openTenantDatabase,
  type TenantDatabase,
  type TenantQueries,
} from '../src/tenant-database.js';
import { startAuthorizationFixture } from './support/authorization-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const sha = 'a'.repeat(40);

const event = (tenantId = randomUUID(), overrides: Partial<ChangeAuditEvent> = {}) =>
  ({
    id: randomUUID(),
    tenantId,
    actor: { type: 'user', id: 'github:42', login: 'octo-cat' },
    category: 'model',
    operation: 'updated',
    scope: 'tenant',
    resource: { type: 'model_pool', id: 'pool-1' },
    headSha: sha,
    details: { from: 'model-a', to: 'model-b', enabled: true, weight: 2, note: null },
    requestId: 'req-1',
    ...overrides,
  }) as ChangeAuditEvent;

function mockDatabase(rows: unknown[] = [], matches = true) {
  const calls: { sql: string; values: unknown[] | undefined }[] = [];
  const queries: TenantQueries = {
    query: vi.fn(async (sql: string, values?: unknown[]) => {
      calls.push({ sql, values });
      if (sql.includes('AS matches')) return { rows: [{ matches }] } as never;
      return { rows } as never;
    }),
  };
  const transaction = vi.fn(
    async (_tenant: string, operation: (q: TenantQueries) => Promise<unknown>) =>
      operation(queries),
  );
  return {
    database: { transaction, close: vi.fn() } as unknown as TenantDatabase,
    calls,
    transaction,
  };
}

const row = (tenantId: string, id: string, us: string) => ({
  id,
  tenant_id: tenantId,
  actor_type: 'user',
  actor_id: 'github:42',
  actor_login: null,
  action: 'billing.plan_changed',
  scope: 'tenant',
  resource_type: null,
  resource_id: null,
  head_sha: null,
  details: {},
  request_id: null,
  occurred_at: new Date(Number(BigInt(us) / 1000n)),
  cursor_us: us,
});

describe('change audit writer validation', () => {
  it('records the category-qualified action, actor, scope and SHA', async () => {
    const { database, calls, transaction } = mockDatabase();
    const tenantId = randomUUID();
    const audited = event(tenantId, { category: 'plan_write', operation: 'created' });
    await writeChangeAudit(database, audited);
    expect(transaction).toHaveBeenCalledWith(tenantId, expect.any(Function), undefined);
    const insert = calls.find((call) => call.sql.includes('INSERT INTO audit_events'))!;
    expect(insert.values).toEqual([
      audited.id,
      tenantId,
      'user',
      'github:42',
      'octo-cat',
      'plan_write.created',
      'tenant',
      'model_pool',
      'pool-1',
      sha,
      JSON.stringify(audited.details),
      'req-1',
    ]);
  });

  it('accepts every category with minimal fields', async () => {
    for (const category of [
      'configuration',
      'model',
      'connection',
      'override',
      'plan_write',
      'billing',
    ] as const) {
      const { database, calls } = mockDatabase();
      await writeChangeAudit(database, {
        id: randomUUID(),
        tenantId: randomUUID(),
        actor: { type: 'system', id: 'scheduler' },
        category,
        operation: 'updated',
        scope: 'repository',
      });
      const insert = calls.find((call) => call.sql.includes('INSERT'))!;
      expect(insert.values?.[5]).toBe(`${category}.updated`);
      expect(insert.values?.[10]).toBe('{}');
    }
  });

  it('rejects invalid events before opening a transaction', async () => {
    const { database, transaction } = mockDatabase();
    const base = event();
    for (const invalid of [
      null,
      { ...base, id: 'bad' },
      { ...base, tenantId: 'bad' },
      { ...base, actor: { type: 'admin', id: 'x' } },
      { ...base, actor: { type: 'user', id: 'bad\nactor' } },
      { ...base, actor: { type: 'user', id: 'x', login: 'bad login' } },
      { ...base, category: 'authorization' },
      { ...base, operation: 'Updated' },
      { ...base, operation: 'a.b' },
      { ...base, scope: 'global' },
      { ...base, resource: { type: 'pool', id: '' } },
      { ...base, resource: { type: 'Pool!', id: 'x' } },
      { ...base, headSha: 'untrusted' },
      { ...base, requestId: 'has space' },
      { ...base, details: { nested: { secret: 'x' } } },
      { ...base, details: { list: [1] } },
      { ...base, details: { Bad: 1 } },
      { ...base, details: { n: Number.NaN } },
      { ...base, details: { s: 'x'.repeat(513) } },
      { ...base, details: Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`k${i}`, i])) },
      { ...base, details: [] },
      { ...base, details: new Map() },
    ])
      await expect(writeChangeAudit(database, invalid as ChangeAuditEvent)).rejects.toThrow(
        new ChangeAuditError('invalid_event'),
      );
    expect(transaction).not.toHaveBeenCalled();
  });

  it('fails closed when a retry with the same id carries a different payload', async () => {
    const { database } = mockDatabase([], false);
    await expect(writeChangeAudit(database, event())).rejects.toThrow('Change audit unavailable');
  });

  it('maps database failures to a single unavailable error', async () => {
    const database = {
      transaction: vi.fn(async () => {
        throw new Error('connection refused at secret-host:5432');
      }),
      close: vi.fn(),
    } as unknown as TenantDatabase;
    const error = await writeChangeAudit(database, event()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ChangeAuditError);
    expect((error as Error).message).toBe('Change audit unavailable');
  });
});

describe('tenant audit query validation and paging', () => {
  it('binds the tenant, filters and pages with an opaque keyset cursor', async () => {
    const tenantId = randomUUID();
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const { database, calls, transaction } = mockDatabase([
      row(tenantId, ids[0]!, '1700000000000003'),
      row(tenantId, ids[1]!, '1700000000000002'),
      row(tenantId, ids[2]!, '1700000000000001'),
    ]);
    const page = await listTenantAuditEvents(database, tenantId, {
      category: 'plan_write',
      actorId: 'github:42',
      headSha: sha,
      limit: 2,
    });
    expect(transaction).toHaveBeenCalledWith(tenantId, expect.any(Function), undefined);
    expect(page.events.map((e) => e.id)).toEqual(ids.slice(0, 2));
    expect(page.events[0]).toMatchObject({
      tenantId,
      action: 'billing.plan_changed',
      actor: { type: 'user', id: 'github:42', login: null },
      occurredAt: new Date(1700000000000).toISOString(),
    });
    expect(page.nextCursor).toBe(`1700000000000002.${ids[1]}`);
    const select = calls.at(-1)!;
    expect(select.sql).toContain('tenant_id = $1');
    expect(select.sql).toContain('ORDER BY occurred_at DESC, id DESC');
    expect(select.values).toEqual([tenantId, 'plan_write.', 'github:42', sha, 3]);

    await listTenantAuditEvents(database, tenantId, {
      action: 'model.updated',
      cursor: page.nextCursor!,
    });
    expect(calls.at(-1)!.values).toEqual([
      tenantId,
      'model.updated',
      '1700000000000002',
      ids[1],
      51,
    ]);
  });

  it('keeps each audit entry paired with its actor and UTC occurrence time', async () => {
    const tenantId = randomUUID();
    const firstId = randomUUID();
    const secondId = randomUUID();
    const { database } = mockDatabase([
      {
        ...row(tenantId, firstId, '1704067201234000'),
        actor_type: 'user',
        actor_id: 'fixture:river',
        actor_login: 'river-example',
        action: 'model.updated',
      },
      {
        ...row(tenantId, secondId, '1704067200567000'),
        actor_type: 'system',
        actor_id: 'fixture:orchard',
        actor_login: null,
        action: 'model.created',
      },
    ]);

    const page = await listTenantAuditEvents(database, tenantId);

    expect(page.events).toMatchObject([
      {
        id: firstId,
        action: 'model.updated',
        actor: { type: 'user', id: 'fixture:river', login: 'river-example' },
        occurredAt: '2024-01-01T00:00:01.234Z',
      },
      {
        id: secondId,
        action: 'model.created',
        actor: { type: 'system', id: 'fixture:orchard', login: null },
        occurredAt: '2024-01-01T00:00:00.567Z',
      },
    ]);
  });

  it('returns no cursor on the last page', async () => {
    const tenantId = randomUUID();
    const { database } = mockDatabase([row(tenantId, randomUUID(), '1')]);
    expect((await listTenantAuditEvents(database, tenantId)).nextCursor).toBeNull();
  });

  it('rejects invalid tenants and queries before opening a transaction', async () => {
    const { database, transaction } = mockDatabase();
    const tenantId = randomUUID();
    await expect(listTenantAuditEvents(database, 'bad')).rejects.toThrow(
      new ChangeAuditError('invalid_query'),
    );
    for (const query of [
      null,
      { limit: 0 },
      { limit: 201 },
      { limit: 1.5 },
      { category: 'authorization' },
      { action: "model.updated' OR 1=1" },
      { action: 'model' },
      { actorId: 'bad actor' },
      { headSha: 'abc' },
      { cursor: 'not-a-cursor' },
      { cursor: `1.${'z'.repeat(36)}` },
    ])
      await expect(listTenantAuditEvents(database, tenantId, query as never)).rejects.toThrow(
        new ChangeAuditError('invalid_query'),
      );
    expect(transaction).not.toHaveBeenCalled();
  });

  it('fails closed if a foreign tenant row is ever returned', async () => {
    const tenantId = randomUUID();
    const { database } = mockDatabase([row(randomUUID(), randomUUID(), '1')]);
    await expect(listTenantAuditEvents(database, tenantId)).rejects.toThrow(
      'Change audit unavailable',
    );
  });
});

describe.skipIf(!enabled)('change audit on PostgreSQL with a checked tenant role', () => {
  let fixture: Awaited<ReturnType<typeof startAuthorizationFixture>>;
  let database: TenantDatabase;
  beforeAll(async () => {
    fixture = await startAuthorizationFixture();
    database = openTenantDatabase({
      connectionString: fixture.options.tenantConnectionString,
      schema: fixture.schema,
    });
  }, 30_000);
  afterAll(async () => {
    await database?.close();
    await fixture?.close();
  });

  it('appends, converges equal retries, rejects conflicts and pages per tenant', async () => {
    const first = event(fixture.tenantA, { category: 'configuration', operation: 'updated' });
    await Promise.all(Array.from({ length: 4 }, () => writeChangeAudit(database, first)));
    await expect(writeChangeAudit(database, { ...first, operation: 'deleted' })).rejects.toThrow(
      'Change audit unavailable',
    );
    await expect(
      writeChangeAudit(database, { ...first, tenantId: fixture.tenantB }),
    ).rejects.toThrow('Change audit unavailable');
    const written: string[] = [first.id];
    for (const category of ['model', 'connection', 'override', 'plan_write', 'billing'] as const) {
      const next = event(fixture.tenantA, { category, operation: 'changed' });
      await writeChangeAudit(database, next);
      written.push(next.id);
    }
    const foreign = event(fixture.tenantB, { category: 'billing', operation: 'changed' });
    await writeChangeAudit(database, foreign);
    // Authorization events share the table and appear in the same tenant trail.
    await fixture.store().writeTenant(fixture.event(fixture.tenantA));

    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listTenantAuditEvents(database, fixture.tenantA, {
        limit: 2,
        ...(cursor ? { cursor } : {}),
      });
      expect(page.events.every((e) => e.tenantId === fixture.tenantA)).toBe(true);
      seen.push(...page.events.map((e) => e.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
    expect(seen).toEqual(expect.arrayContaining(written));
    expect(seen).not.toContain(foreign.id);

    const plan = await listTenantAuditEvents(database, fixture.tenantA, { category: 'plan_write' });
    expect(plan.events.map((e) => e.action)).toEqual(['plan_write.changed']);
    const config = await listTenantAuditEvents(database, fixture.tenantA, {
      action: 'configuration.updated',
    });
    expect(config.events).toHaveLength(1);
    expect(config.events[0]).toMatchObject({
      id: first.id,
      actor: { type: 'user', id: 'github:42', login: 'octo-cat' },
      scope: 'tenant',
      resource: { type: 'model_pool', id: 'pool-1' },
      headSha: sha,
      details: first.details,
      requestId: 'req-1',
    });
    const b = await listTenantAuditEvents(database, fixture.tenantB);
    expect(b.events.map((e) => e.id)).toEqual([foreign.id]);
  });

  it('pages filtered equal-time entries by descending id at microsecond precision', async () => {
    const matching = [
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000002',
      '00000000-0000-4000-8000-000000000003',
      '00000000-0000-4000-8000-000000000004',
      '00000000-0000-4000-8000-000000000005',
    ];
    const neighboring = '00000000-0000-4000-8000-000000000006';
    const tiedAt = '2024-01-01T00:00:00.123456Z';
    const neighborAt = '2024-01-01T00:00:00.123455Z';
    const rows = [
      ...matching.map((id) => ({
        id,
        tenantId: fixture.tenantA,
        actorId: 'verified:42',
        headSha: sha,
        occurredAt: tiedAt,
      })),
      {
        id: neighboring,
        tenantId: fixture.tenantA,
        actorId: 'verified:42',
        headSha: sha,
        occurredAt: neighborAt,
      },
      {
        id: '00000000-0000-4000-8000-000000000007',
        tenantId: fixture.tenantB,
        actorId: 'verified:42',
        headSha: sha,
        occurredAt: tiedAt,
      },
      {
        id: '00000000-0000-4000-8000-000000000008',
        tenantId: fixture.tenantA,
        actorId: 'verified:other',
        headSha: sha,
        occurredAt: tiedAt,
      },
      {
        id: '00000000-0000-4000-8000-000000000009',
        tenantId: fixture.tenantA,
        actorId: 'verified:42',
        headSha: 'b'.repeat(40),
        occurredAt: tiedAt,
      },
    ];
    const table = `"${fixture.schema}".audit_events`;
    for (const row of rows) {
      await fixture.admin.query(
        `INSERT INTO ${table} (id, tenant_id, actor_type, actor_id, action, scope, head_sha, details, occurred_at)
         VALUES ($1, $2, 'user', $3, 'model.updated', 'tenant', $4, '{}'::jsonb, $5)`,
        [row.id, row.tenantId, row.actorId, row.headSha, row.occurredAt],
      );
    }

    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await listTenantAuditEvents(database, fixture.tenantA, {
        category: 'model',
        actorId: 'verified:42',
        headSha: sha,
        limit: 2,
        ...(cursor ? { cursor } : {}),
      });
      expect(page.events.every((entry) => entry.tenantId === fixture.tenantA)).toBe(true);
      seen.push(...page.events.map((entry) => entry.id));
      if (page.nextCursor === null) {
        expect(page.nextCursor).toBeNull();
        break;
      }
      cursor = page.nextCursor;
    } while (cursor);

    expect(seen).toEqual([...matching.toReversed(), neighboring]);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('keeps audit rows append-only even for the schema owner', async () => {
    const written = event(fixture.tenantA, { category: 'override', operation: 'applied' });
    await writeChangeAudit(database, written);
    const table = `"${fixture.schema}".audit_events`;
    await expect(
      fixture.admin.query(`UPDATE ${table} SET action = 'x.y' WHERE id = $1`, [written.id]),
    ).rejects.toThrow(/append-only/);
    await expect(
      fixture.admin.query(`DELETE FROM ${table} WHERE id = $1`, [written.id]),
    ).rejects.toThrow(/append-only/);
    const rows = await fixture.admin.query(`SELECT action FROM ${table} WHERE id = $1`, [
      written.id,
    ]);
    expect(rows.rows).toEqual([{ action: 'override.applied' }]);
  });
});
