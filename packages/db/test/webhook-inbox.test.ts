import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createConnection, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import { afterAll, aroundAll, beforeAll, describe, expect, it } from 'vitest';
import { discoverMigrations, runMigrations } from '../src/migrations.js';
import {
  openTenantDatabase,
  type TenantDatabase,
  type TenantQueries,
} from '../src/tenant-database.js';
import {
  dueDiscoverySql,
  openIngressMetadata,
  type IngressMetadata,
} from '../src/ingress-metadata.js';
import { createWebhookInbox, type IngressRecord } from '../src/webhook-inbox.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';
import { webhookCleanupDiagnostics } from './support/webhook-cleanup-diagnostics.js';
import { replayDiagnostics } from './support/replay-diagnostics.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const migrations = fileURLToPath(new URL('../migrations/', import.meta.url));
const tenants = [randomUUID(), randomUUID()];
const bindings = tenants.flatMap((tenantId, tenant) =>
  (['review', 'planner'] as const).map((app, application) => ({
    tenantId: tenantId!,
    organizationId: randomUUID(),
    installationId: randomUUID(),
    repositoryId: randomUUID(),
    githubInstallationId: String(1001 + tenant * 10 + application),
    githubRepositoryId: String(2001 + tenant * 10 + application),
    app,
    appId: app === 'review' ? '101' : '202',
  })),
);
type Binding = (typeof bindings)[number];

function record(binding: Binding = bindings[0]!, deliveryId: string = randomUUID()): IngressRecord {
  const payload = {
    action: 'opened',
    installation: { id: Number(binding.githubInstallationId) },
    repository: { id: Number(binding.githubRepositoryId) },
  };
  const rawBody = Buffer.from(JSON.stringify(payload));
  return {
    app: binding.app,
    appId: binding.appId,
    deliveryId,
    event: 'pull_request',
    contentType: 'application/json',
    headers: {
      'x-github-delivery': deliveryId,
      'x-github-event': 'pull_request',
      'content-type': 'application/json',
    },
    rawBody,
    digest: createHash('sha256').update(rawBody).digest('hex'),
    payload,
    installationId: binding.githubInstallationId,
    repositoryId: binding.githubRepositoryId,
    keyGeneration: 'current',
  };
}

describe.skipIf(!enabled)('durable webhook inbox with restricted PostgreSQL roles', () => {
  let fixture: DisposablePostgres;
  let schema: string;
  let database: TenantDatabase;
  let metadata: IngressMetadata;
  let inbox: ReturnType<typeof createWebhookInbox>;
  const password = randomUUID();

  function connectionString(user: string, secret: string = password): string {
    const url = new URL('postgresql://localhost/postgres');
    url.username = user;
    url.password = secret;
    url.searchParams.set('host', String(fixture.worker.options.host));
    url.searchParams.set('port', String(fixture.worker.options.port));
    return url.toString();
  }

  beforeAll(async () => {
    fixture = await startDisposablePostgres();
    schema = fixture.schema;
    await runMigrations(fixture.worker, { directory: migrations, schema });
    for (const role of ['ingress_tenant', 'ingress_metadata']) {
      await fixture.admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
      await fixture.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO ${role}`);
    }
    const tables = await fixture.admin.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname=$1 AND c.relkind='r' AND (c.relname='tenants' OR EXISTS
        (SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='tenant_id' AND NOT a.attisdropped))`,
      [schema],
    );
    for (const table of tables.rows)
      await fixture.admin.query(
        `GRANT SELECT,INSERT,UPDATE,DELETE ON "${schema}"."${table.relname}" TO ingress_tenant`,
      );
    await fixture.admin.query(
      `GRANT SELECT ON "${schema}".webhook_installation_routes,"${schema}".webhook_dispatch_routes TO ingress_metadata`,
    );
    for (const [index, tenant] of tenants.entries())
      await fixture.admin.query(
        `INSERT INTO "${schema}".tenants (id,slug,name) VALUES ($1,$2,$3)`,
        [tenant, `ingress-${index}`, `Ingress ${index}`],
      );
    for (const [index, binding] of bindings.entries()) {
      await fixture.admin.query(
        `INSERT INTO "${schema}".organizations (id,tenant_id,github_org_id,login) VALUES ($1,$2,$3,$4)`,
        [binding.organizationId, binding.tenantId, 3000 + index, `organization-${index}`],
      );
      await fixture.admin.query(
        `INSERT INTO "${schema}".installations (id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id) VALUES ($1,$2,$3,$4,$5,$5,$6)`,
        [
          binding.installationId,
          binding.tenantId,
          binding.organizationId,
          binding.githubInstallationId,
          binding.app,
          binding.appId,
        ],
      );
      await fixture.admin.query(
        `INSERT INTO "${schema}".repositories (id,tenant_id,organization_id,installation_id,github_repo_id,full_name) VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          binding.repositoryId,
          binding.tenantId,
          binding.organizationId,
          binding.installationId,
          binding.githubRepositoryId,
          `organization-${index}/repository`,
        ],
      );
      await fixture.admin.query(
        `INSERT INTO "${schema}".repository_installation_bindings (tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id) VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          binding.tenantId,
          binding.repositoryId,
          binding.installationId,
          binding.organizationId,
          binding.app,
          binding.appId,
        ],
      );
    }
    database = openTenantDatabase({
      connectionString: connectionString('ingress_tenant'),
      schema,
      maxConnections: 4,
      transactionTimeoutMs: 5000,
    });
    metadata = openIngressMetadata({
      connectionString: connectionString('ingress_metadata'),
      schema,
    });
    inbox = createWebhookInbox(database, metadata);
  }, 30000);

  it.skipIf(process.env.CTR_REFERENCE_EXPERIMENTS !== '1')(
    'separately observes a held claim checkout and subsequent claim recovery',
    async () => {
      const events: Array<{ stage: string; outcome: string }> = [];
      const isolated = openTenantDatabase({
        connectionString: connectionString('ingress_tenant'),
        schema,
        maxConnections: 1,
        transactionTimeoutMs: 10_000,
        onIngressDatabaseEvent: (event) => {
          events.push(event);
        },
      });
      const store = createWebhookInbox(isolated, metadata);
      let release!: () => void;
      let entered!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const ready = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let first: Promise<void> | undefined;
      try {
        const accepted = await store.accept(record());
        if (accepted.kind !== 'ready') throw new Error('Synthetic fixture did not persist');
        first = isolated.transaction(bindings[0]!.tenantId, async () => {
          entered();
          await held;
        });
        await ready;
        const reference = { version: 1 as const, id: accepted.referenceId };
        const attempt = await store.claim(
          { owner: randomUUID(), limit: 1, leaseMs: 30_000, reference },
          AbortSignal.timeout(2000),
        );
        expect(attempt).toHaveLength(0);
        expect(attempt.unavailable).toBe(true);
        release();
        await first;
        const recovered = await store.claim({
          owner: randomUUID(),
          limit: 1,
          leaseMs: 30_000,
          reference,
        });
        expect(recovered).toHaveLength(1);
        expect(await store.defer(recovered[0]!, { delayMs: 10, outcome: 'unknown' })).toBe(true);
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(
          events.some(
            (event) => event.stage === 'tenant_checkout' && event.outcome === 'unavailable',
          ),
        ).toBe(true);
      } finally {
        release();
        await first?.catch(() => {});
        await isolated.close();
      }
    },
    15_000,
  );

  const cleanupDiagnostics = webhookCleanupDiagnostics();
  // eslint-disable-next-line no-empty-pattern -- Vitest requires a fixture destructuring pattern.
  aroundAll(async (runSuite, {}, suite) => {
    try {
      await runSuite();
    } finally {
      // Vitest marks afterAll passed only when the hook fulfills within its
      // deadline. Rejection and late-settled timeout leave it running and fail
      // the suite before runSuite returns, even when all close actions settled.
      cleanupDiagnostics.report(
        suite.result?.state === 'fail' && suite.result.hooks?.afterAll === 'run',
        fixture?.cleanupPhases,
      );
    }
  });

  afterAll(async () => {
    cleanupDiagnostics.observeSupervisor(fixture?.supervisorExited);
    await Promise.all([
      cleanupDiagnostics.run('tenant pool close', () => database?.close()),
      cleanupDiagnostics.run('metadata pool close', () => metadata?.close()),
    ]);
    await cleanupDiagnostics.run('fixture close', () => fixture?.close());
  });

  async function accepted(value = record()) {
    const saved = await inbox.accept(value);
    expect(saved.kind).toBe('ready');
    if (saved.kind !== 'ready') throw new Error('Expected persisted ingress');
    return { value, saved };
  }

  async function expectMetadataUnavailable() {
    const binding = bindings[0]!;
    await expect(
      metadata.resolve(binding.app, binding.appId, binding.githubInstallationId),
    ).rejects.toThrow('Ingress metadata unavailable');
    await expect(metadata.due(1)).rejects.toThrow('Ingress metadata unavailable');
  }

  it('uses the due-time index for bounded discovery and exact keyset pagination', async () => {
    const client = await fixture.admin.connect();
    try {
      await client.query(
        'CREATE TEMP TABLE webhook_dispatch_routes (reference_id uuid PRIMARY KEY, routing_tenant uuid NOT NULL, due_at timestamptz NOT NULL)',
      );
      await client.query(
        'CREATE INDEX probe_due_idx ON webhook_dispatch_routes (due_at, reference_id)',
      );
      await client.query(
        `INSERT INTO webhook_dispatch_routes
        SELECT md5(i::text)::uuid, $1::uuid,
          CASE WHEN i <= 8 THEN '2020-01-01 00:00:00+00'::timestamptz + i * interval '1 microsecond'
          ELSE '2099-01-01 00:00:00+00'::timestamptz END FROM generate_series(1,100000) i`,
        [tenants[0]],
      );
      await client.query('ANALYZE webhook_dispatch_routes');
      const first = await client.query<{ dueAt: string; referenceId: string; cycleUntil: string }>(
        dueDiscoverySql('pg_temp', 'first'),
        [3],
      );
      const rest = await client.query<{ dueAt: string; referenceId: string; cycleUntil: string }>(
        dueDiscoverySql('pg_temp', 'after'),
        [100, first.rows[2]!.dueAt, first.rows[2]!.referenceId, first.rows[2]!.cycleUntil],
      );
      expect([...first.rows, ...rest.rows]).toHaveLength(8);
      expect(rest.rows.every((row) => row.cycleUntil === first.rows[0]!.cycleUntil)).toBe(true);
      expect(new Set([...first.rows, ...rest.rows].map((row) => row.dueAt)).size).toBe(8);
      await client.query(
        `INSERT INTO webhook_dispatch_routes VALUES (gen_random_uuid(), $1, $2::timestamptz + interval '1 microsecond')`,
        [tenants[0], first.rows[0]!.cycleUntil],
      );
      await client.query('SELECT pg_sleep(0.01)');
      const bounded = await client.query(dueDiscoverySql('pg_temp', 'after'), [
        100,
        first.rows[2]!.dueAt,
        first.rows[2]!.referenceId,
        first.rows[0]!.cycleUntil,
      ]);
      expect(bounded.rows).toHaveLength(5);
      const nextCycle = await client.query(dueDiscoverySql('pg_temp', 'first'), [100]);
      expect(nextCycle.rows).toHaveLength(9);
      for (const [mode, values] of [
        ['first', [8]],
        ['after', [8, first.rows[2]!.dueAt, first.rows[2]!.referenceId, first.rows[2]!.cycleUntil]],
      ] as const) {
        const plan = await client.query<{ 'QUERY PLAN': Array<{ Plan: unknown }> }>(
          `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${dueDiscoverySql('pg_temp', mode)}`,
          [...values],
        );
        const json = JSON.stringify(plan.rows[0]!['QUERY PLAN']);
        expect(json).toContain('probe_due_idx');
        expect(json).toContain('Index Cond');
        expect(json).not.toContain('Sort');
      }
    } finally {
      await client.query('DROP TABLE IF EXISTS pg_temp.webhook_dispatch_routes');
      client.release();
    }
  }, 30000);

  it('uses an indexed point lookup for canonical GUID replay under the restricted FORCE-RLS role', async () => {
    type Plan = {
      'Index Name'?: string;
      'Index Cond'?: string;
      'Rows Removed by Filter'?: number;
      Plans?: Plan[];
    };
    const value = record();
    await fixture.admin.query(
      `INSERT INTO "${schema}".webhook_deliveries (tenant_id,app_slug,delivery_id,event,payload,signature_valid)
       SELECT $1,'review',pg_catalog.gen_random_uuid()::text,'pull_request','{}'::jsonb,true FROM generate_series(1,5000)`,
      [bindings[0]!.tenantId],
    );
    await accepted(value);
    await fixture.admin.query(`ANALYZE "${schema}".webhook_deliveries`);
    let observed = 0;
    const plans: Plan[] = [];
    let identity: { role: string; enabled: boolean; forced: boolean } | undefined;
    const traced: TenantDatabase = {
      transaction: (tenantId, operation, signal) =>
        database.transaction(
          tenantId,
          async (queries) => {
            const checked: TenantQueries = {
              async query<R extends QueryResultRow>(sql: string, values?: unknown[]) {
                if (sql.startsWith('SELECT id,') && sql.includes('FROM webhook_deliveries')) {
                  identity = (
                    await queries.query<{ role: string; enabled: boolean; forced: boolean }>(
                      `SELECT current_user AS role,relrowsecurity AS enabled,relforcerowsecurity AS forced
                       FROM pg_catalog.pg_class WHERE oid='webhook_deliveries'::regclass`,
                    )
                  ).rows[0];
                  const result = await queries.query<{ 'QUERY PLAN': Array<{ Plan: Plan }> }>(
                    `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`,
                    values,
                  );
                  const visit = (plan: Plan) => {
                    plans.push(plan);
                    plan.Plans?.forEach(visit);
                  };
                  visit(result.rows[0]!['QUERY PLAN'][0]!.Plan);
                  observed++;
                }
                return queries.query<R>(sql, values);
              },
            };
            return operation(checked);
          },
          signal,
        ),
      close: async () => {},
    };
    expect(await createWebhookInbox(traced, metadata).accept(value)).toMatchObject({
      kind: 'ready',
    });
    expect(observed).toBe(1);
    expect(identity).toEqual({ role: 'ingress_tenant', enabled: true, forced: true });
    console.info(
      JSON.stringify({
        probe: 'canonical-guid-point-lookup',
        identity,
        indexes: plans.map((plan) => plan['Index Name']).filter(Boolean),
        indexConditions: plans.map((plan) => plan['Index Cond']).filter(Boolean),
        rowsRemovedByFilter: plans.map((plan) => plan['Rows Removed by Filter'] ?? 0),
      }),
    );
    expect(plans.map((plan) => plan['Index Name'])).toContain('webhook_deliveries_app_guid_key');
    expect(
      plans.find((plan) => plan['Index Name'] === 'webhook_deliveries_app_guid_key')?.[
        'Index Cond'
      ],
    ).toContain('delivery_guid =');
    expect(plans.every((plan) => (plan['Rows Removed by Filter'] ?? 0) <= 1)).toBe(true);
  });

  it('joins trusted app routing to tenant-isolated raw bytes and an atomic outbox for both apps and tenants', async () => {
    for (const binding of bindings) {
      const { value, saved } = await accepted(record(binding));
      expect(saved.queued).toBe(false);
      const persisted = await database.transaction(
        binding.tenantId,
        async (q) =>
          (
            await q.query(
              `SELECT d.raw_body,d.raw_sha256,d.retained_headers,d.signature_valid,d.key_generation,d.installation_id,o.state FROM webhook_deliveries d JOIN webhook_outbox o ON o.delivery_id=d.id AND o.tenant_id=d.tenant_id WHERE o.id=$1`,
              [saved.referenceId],
            )
          ).rows,
      );
      expect(persisted).toEqual([
        {
          raw_body: value.rawBody,
          raw_sha256: value.digest,
          retained_headers: value.headers,
          signature_valid: true,
          key_generation: 'current',
          installation_id: binding.installationId,
          state: 'pending',
        },
      ]);
      const otherTenant = tenants.find((id) => id !== binding.tenantId)!;
      expect(
        await database.transaction(
          otherTenant,
          async (q) =>
            (await q.query('SELECT id FROM webhook_outbox WHERE id=$1', [saved.referenceId]))
              .rowCount,
        ),
      ).toBe(0);
      expect(
        await metadata.resolve(binding.app, binding.appId, binding.githubInstallationId),
      ).toEqual({ tenantId: binding.tenantId, installationId: binding.installationId });
    }
  });

  it.each(['recover', 'conflict', 'exhaust', 'cancel'] as const)(
    'bounds concurrent duplicate lock waits and handles %s',
    async (scenario) => {
      let release!: () => void;
      let inserted!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const insertedSignal = new Promise<void>((resolve) => {
        inserted = resolve;
      });
      const controller = new AbortController();
      let held = false;
      let lockTimeouts = 0;
      const traced = {
        transaction<T>(
          tenantId: string,
          operation: (q: TenantQueries) => Promise<T>,
          signal?: AbortSignal,
        ) {
          return database.transaction(
            tenantId,
            (q) =>
              operation({
                async query<R extends QueryResultRow>(
                  sql: string,
                  values?: unknown[],
                ): Promise<QueryResult<R>> {
                  try {
                    const result = await q.query<R>(sql, values);
                    if (sql.startsWith('INSERT INTO webhook_deliveries') && !held) {
                      held = true;
                      inserted();
                      await gate;
                    }
                    return result;
                  } catch (error) {
                    if ((error as { code?: string }).code === '55P03') {
                      lockTimeouts++;
                      if (scenario === 'recover' || scenario === 'conflict') release();
                      if (scenario === 'cancel') controller.abort();
                    }
                    throw error;
                  }
                },
              }),
            signal,
          );
        },
        close: async () => {},
      } satisfies TenantDatabase;
      const value = record();
      const contender = createWebhookInbox(traced, metadata);
      const first = contender.accept(value);
      await insertedSignal;
      try {
        const second = contender.accept(
          scenario === 'conflict' ? { ...value, event: 'different' } : value,
          controller.signal,
        );
        if (scenario === 'recover') {
          const [winner, replay] = await Promise.all([first, second]);
          expect(replay).toEqual(winner);
          expect(lockTimeouts).toBe(1);
        } else if (scenario === 'conflict') {
          expect(await second).toEqual({ kind: 'conflict' });
          expect(lockTimeouts).toBe(1);
        } else {
          await expect(second).rejects.toMatchObject({ reason: 'unavailable' });
          expect(lockTimeouts).toBe(scenario === 'exhaust' ? 3 : 1);
        }
      } finally {
        release();
        await first;
      }
      const counts = await fixture.admin.query(
        `SELECT (SELECT count(*)::int FROM "${schema}".webhook_deliveries WHERE app_slug=$1 AND delivery_guid=$2::uuid) AS deliveries,
                (SELECT count(*)::int FROM "${schema}".webhook_outbox o JOIN "${schema}".webhook_deliveries d ON d.id=o.delivery_id WHERE d.app_slug=$1 AND d.delivery_guid=$2::uuid) AS outboxes`,
        [value.app, value.deliveryId],
      );
      expect(counts.rows).toEqual([{ deliveries: 1, outboxes: 1 }]);
      expect((await inbox.accept(value)).kind).toBe('ready');
    },
  );

  it('persists one delivery and outbox under concurrent replay and preserves app-qualified GUID identity', async () => {
    const value = record();
    const results = await Promise.all(
      Array.from({ length: 4 }, () => {
        const diagnostic = replayDiagnostics(database, (line) => console.error(line));
        const tracedInbox = createWebhookInbox(diagnostic.database, metadata);
        return diagnostic.run(() => tracedInbox.accept(value));
      }),
    );
    expect(results.every((result) => result.kind === 'ready')).toBe(true);
    expect(
      new Set(
        results.filter((result) => result.kind === 'ready').map((result) => result.referenceId),
      ).size,
    ).toBe(1);
    const counts = await fixture.admin.query(
      `SELECT (SELECT count(*)::integer FROM "${schema}".webhook_deliveries WHERE app_slug=$1 AND delivery_id=$2) AS deliveries,(SELECT count(*)::integer FROM "${schema}".webhook_outbox o JOIN "${schema}".webhook_deliveries d ON d.id=o.delivery_id WHERE d.app_slug=$1 AND d.delivery_id=$2) AS outboxes`,
      [value.app, value.deliveryId],
    );
    expect(counts.rows).toEqual([{ deliveries: 1, outboxes: 1 }]);
    const second = await accepted(record(bindings[3]!, value.deliveryId));
    expect(second.saved.referenceId).not.toBe((results[0] as { referenceId: string }).referenceId);
    expect(await inbox.accept({ ...value, keyGeneration: 'previous' })).toEqual(results[0]);
  });

  it('accepts the same tenant repository through both apps with the same installation number', async () => {
    const repositoryId = randomUUID();
    const shared = (['review', 'planner'] as const).map((app) => ({
      ...bindings[0]!,
      app,
      appId: app === 'review' ? '101' : '202',
      installationId: randomUUID(),
      githubInstallationId: '424242',
      repositoryId,
      githubRepositoryId: '434343',
    }));
    for (const binding of shared)
      await fixture.admin.query(
        `INSERT INTO "${schema}".installations (id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id) VALUES ($1,$2,$3,$4,$5,$5,$6)`,
        [
          binding.installationId,
          binding.tenantId,
          binding.organizationId,
          binding.githubInstallationId,
          binding.app,
          binding.appId,
        ],
      );
    await fixture.admin.query(
      `INSERT INTO "${schema}".repositories (id,tenant_id,organization_id,installation_id,github_repo_id,full_name) VALUES ($1,$2,$3,$4,$5,'shared/repository')`,
      [
        repositoryId,
        shared[0]!.tenantId,
        shared[0]!.organizationId,
        shared[0]!.installationId,
        shared[0]!.githubRepositoryId,
      ],
    );
    for (const binding of shared)
      await fixture.admin.query(
        `INSERT INTO "${schema}".repository_installation_bindings (tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id) VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          binding.tenantId,
          repositoryId,
          binding.installationId,
          binding.organizationId,
          binding.app,
          binding.appId,
        ],
      );
    const deliveryId = randomUUID();
    const results = await Promise.all(
      shared.map((binding) => inbox.accept(record(binding, deliveryId))),
    );
    expect(results.every((value) => value.kind === 'ready')).toBe(true);
    expect(
      new Set(results.filter((value) => value.kind === 'ready').map((value) => value.referenceId))
        .size,
    ).toBe(2);
    for (const binding of shared)
      expect(
        await metadata.resolve(binding.app, binding.appId, binding.githubInstallationId),
      ).toEqual({ tenantId: binding.tenantId, installationId: binding.installationId });
  });

  it('never acknowledges byte, metadata, or tenant-binding conflicts under an existing GUID', async () => {
    const { value } = await accepted();
    const changedBytes = Buffer.concat([value.rawBody, Buffer.from(' ')]);
    const conflicts: IngressRecord[] = [
      {
        ...value,
        rawBody: changedBytes,
        digest: createHash('sha256').update(changedBytes).digest('hex'),
      },
      { ...value, event: 'issues' },
      { ...value, headers: { ...value.headers, 'x-github-hook-id': '9' } },
      record(bindings[2]!, value.deliveryId),
    ];
    for (const conflict of conflicts)
      expect(await inbox.accept(conflict)).toEqual({ kind: 'conflict' });
  });

  it('leaves historical deliveries without original bytes unaccepted instead of reconstructing them', async () => {
    const value = record(bindings[0]!, `abcdef12-${randomUUID().slice(9)}`);
    const historicalGuid = value.deliveryId.toUpperCase();
    await fixture.admin.query(
      `INSERT INTO "${schema}".webhook_deliveries (tenant_id,app_slug,delivery_id,event,payload,signature_valid) VALUES ($1,$2,$3,$4,$5,true)`,
      [bindings[0]!.tenantId, value.app, historicalGuid, value.event, value.payload],
    );
    expect(await inbox.accept(value)).toEqual({ kind: 'conflict' });
    expect(
      (
        await fixture.admin.query(
          `SELECT delivery_id,raw_body FROM "${schema}".webhook_deliveries WHERE lower(delivery_id)=$1`,
          [value.deliveryId],
        )
      ).rows,
    ).toEqual([{ delivery_id: historicalGuid, raw_body: null }]);
    expect(
      (
        await fixture.admin.query(
          `SELECT o.id FROM "${schema}".webhook_outbox o JOIN "${schema}".webhook_deliveries d ON d.id=o.delivery_id WHERE lower(d.delivery_id)=$1`,
          [value.deliveryId],
        )
      ).rowCount,
    ).toBe(0);
  });

  it('refuses a destructive downgrade and atomically restores FORCE RLS with retained work intact', async () => {
    const { value, saved } = await accepted();
    const inverse = readFileSync(
      new URL('../migrations/0023_durable_webhook_ingress.down.sql', import.meta.url),
      'utf8',
    );
    const client = await fixture.worker.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path TO "${schema}", public`);
      await expect(client.query(inverse)).rejects.toThrow(
        'requires reviewed drain/export before downgrade',
      );
    } finally {
      try {
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
    }
    const force = await fixture.admin.query(
      `SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND relname=ANY($2::text[]) ORDER BY relname`,
      [
        schema,
        [
          'installations',
          'repositories',
          'webhook_deliveries',
          'delivery_reconciliations',
          'webhook_outbox',
          'repository_installation_bindings',
        ],
      ],
    );
    expect(force.rows).toEqual(
      [
        'delivery_reconciliations',
        'installations',
        'repositories',
        'repository_installation_bindings',
        'webhook_deliveries',
        'webhook_outbox',
      ].map((relname) => ({ relname, relrowsecurity: true, relforcerowsecurity: true })),
    );
    expect(await inbox.accept(value)).toEqual(saved);
    expect(
      (
        await fixture.admin.query(
          `SELECT raw_body FROM "${schema}".webhook_deliveries WHERE delivery_id=$1`,
          [value.deliveryId],
        )
      ).rows,
    ).toEqual([{ raw_body: value.rawBody }]);
    expect(
      (
        await fixture.admin.query(`SELECT id FROM "${schema}".webhook_outbox WHERE id=$1`, [
          saved.referenceId,
        ])
      ).rows,
    ).toEqual([{ id: saved.referenceId }]);
  });

  it.each([
    'installation',
    'binding',
    'retained',
    'outbox',
    'duplicate',
    'missing-key',
    'changed-status',
    'generated-first',
    'roundtrip',
  ] as const)('preserves inverse migration invariants for %s', async (scenario) => {
    const inverse = readFileSync(
      new URL('../migrations/0023_durable_webhook_ingress.down.sql', import.meta.url),
      'utf8',
    );
    const evaluationInverse = readFileSync(
      new URL('../migrations/0041_evaluation_runtime.down.sql', import.meta.url),
      'utf8',
    );
    const baseRefInverse = readFileSync(
      new URL('../migrations/0044_snapshot_base_ref.down.sql', import.meta.url),
      'utf8',
    );
    const grantInverse = readFileSync(
      new URL('../migrations/0045_model_use_grants.down.sql', import.meta.url),
      'utf8',
    );
    const configBindingInverse = readFileSync(
      new URL('../migrations/0046_base_config_binding.down.sql', import.meta.url),
      'utf8',
    );
    const spendCapsInverse = readFileSync(
      new URL('../migrations/0049_spend_caps.down.sql', import.meta.url),
      'utf8',
    );
    const paymentRetentionInverse = readFileSync(
      new URL('../migrations/0048_payment_event_retention.down.sql', import.meta.url),
      'utf8',
    );
    const changeAreaInverse = readFileSync(
      new URL('../migrations/0047_review_run_change_areas.down.sql', import.meta.url),
      'utf8',
    );
    const poolInverse = readFileSync(
      new URL('../migrations/0042_model_pools_and_tiers.down.sql', import.meta.url),
      'utf8',
    );
    const registryInverse = readFileSync(
      new URL('../migrations/0040_model_registry.down.sql', import.meta.url),
      'utf8',
    );
    const evidenceInverse = readFileSync(
      new URL('../migrations/0039_evidence_artifacts.down.sql', import.meta.url),
      'utf8',
    );
    const plannerInverse = readFileSync(
      new URL('../migrations/0037_planner_comment_runtime.down.sql', import.meta.url),
      'utf8',
    );
    const identityInverse = readFileSync(
      new URL('../migrations/0036_identity_sessions.down.sql', import.meta.url),
      'utf8',
    );
    const handoffInverse = readFileSync(
      new URL('../migrations/0035_workflow_handoff.down.sql', import.meta.url),
      'utf8',
    );
    const lifecycleInverse = readFileSync(
      new URL('../migrations/0034_installation_lifecycle.down.sql', import.meta.url),
      'utf8',
    );
    const snapshotInverse = readFileSync(
      new URL('../migrations/0028_immutable_commit_snapshots.down.sql', import.meta.url),
      'utf8',
    );
    const executionInverse = readFileSync(
      new URL('../migrations/0024_review_execution_evidence.down.sql', import.meta.url),
      'utf8',
    );
    const owner = String(fixture.worker.options.user).replaceAll('"', '""');
    const target = `inverse_${randomUUID().replaceAll('-', '')}`;
    const tenant = randomUUID();
    const delivery = randomUUID();
    try {
      await fixture.admin.query(`CREATE SCHEMA "${target}" AUTHORIZATION "${owner}"`);
      await runMigrations(fixture.worker, { directory: migrations, schema: target });
      await fixture.admin.query(
        `INSERT INTO "${target}".tenants (id,slug,name) VALUES ($1,'inverse','Inverse')`,
        [tenant],
      );
      await fixture.admin.query(
        `INSERT INTO "${target}".webhook_deliveries (tenant_id,app_slug,delivery_id,event,payload,signature_valid) VALUES ($1,'review',$2,'push','{}',true)`,
        [tenant, delivery],
      );
      if (['installation', 'binding', 'retained', 'outbox'].includes(scenario)) {
        const org = randomUUID();
        const installation = randomUUID();
        const repository = randomUUID();
        await fixture.admin.query(
          `INSERT INTO "${target}".organizations (id,tenant_id,github_org_id,login) VALUES ($1,$2,1,'inverse-org')`,
          [org, tenant],
        );
        await fixture.admin.query(
          `INSERT INTO "${target}".installations (id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id) VALUES ($1,$2,$3,1,'review','review',1)`,
          [installation, tenant, org],
        );
        if (scenario === 'binding') {
          await fixture.admin.query(
            `INSERT INTO "${target}".repositories (id,tenant_id,organization_id,installation_id,github_repo_id,full_name) VALUES ($1,$2,$3,$4,1,'inverse/repo')`,
            [repository, tenant, org, installation],
          );
          await fixture.admin.query(
            `INSERT INTO "${target}".repository_installation_bindings (tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id) VALUES ($1,$2,$3,$4,'review',1)`,
            [tenant, repository, installation, org],
          );
        }
        if (scenario === 'retained' || scenario === 'outbox') {
          const retainedId = randomUUID();
          await fixture.admin.query(
            `INSERT INTO "${target}".webhook_deliveries (id,tenant_id,app_slug,delivery_id,event,payload,signature_valid,installation_id,github_app_id,raw_body,raw_sha256,retained_headers,key_generation) VALUES ($1,$2,'review',$3,'push','{}',true,$4,1,$5,$6,'{}','current')`,
            [
              retainedId,
              tenant,
              randomUUID(),
              installation,
              Buffer.from('retained'),
              'a'.repeat(64),
            ],
          );
          if (scenario === 'outbox')
            await fixture.admin.query(
              `INSERT INTO "${target}".webhook_outbox (tenant_id,delivery_id,installation_id,app_namespace) VALUES ($1,$2,$3,'review')`,
              [tenant, retainedId, installation],
            );
        }
      }
      if (scenario === 'duplicate')
        await fixture.admin.query(
          `INSERT INTO "${target}".webhook_deliveries (tenant_id,app_slug,delivery_id,event,payload,signature_valid) VALUES ($1,'planner',$2,'push','{}',true)`,
          [tenant, delivery],
        );
      let selectedKeylessId: string | undefined;
      if (scenario === 'generated-first') {
        const selected = await fixture.admin.query(
          `INSERT INTO "${target}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status) VALUES ($1,'review',$2,'pending') RETURNING id,idempotency_key,reconciliation_keyless`,
          [tenant, delivery],
        );
        selectedKeylessId = selected.rows[0].id;
        expect(selected.rows[0].idempotency_key).toMatch(/^db:reconciliation:v3:/);
        expect(selected.rows[0].reconciliation_keyless).toBe(true);
      }
      if (scenario !== 'duplicate')
        await fixture.admin.query(
          `INSERT INTO "${target}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status,idempotency_key) VALUES ($1,'review',$2,'pending',$3)`,
          [
            tenant,
            delivery,
            scenario === 'missing-key'
              ? 'independent'
              : `db:reconciliation:${tenant}:${delivery}:pending`,
          ],
        );
      if (scenario === 'changed-status') {
        await fixture.admin.query(
          `UPDATE "${target}".delivery_reconciliations SET status='reconciled' WHERE tenant_id=$1`,
          [tenant],
        );
        await fixture.admin.query(
          `INSERT INTO "${target}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status,idempotency_key) VALUES ($1,'review',$2,'reconciled',$3)`,
          [tenant, delivery, `db:reconciliation:${tenant}:${delivery}:reconciled`],
        );
      }
      if (scenario === 'generated-first') {
        const retry = await fixture.admin.query(
          `INSERT INTO "${target}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status) VALUES ($1,'review',$2,'pending') ON CONFLICT (tenant_id,idempotency_key) DO UPDATE SET details=EXCLUDED.details RETURNING id`,
          [tenant, delivery],
        );
        expect(retry.rows).toEqual([{ id: selectedKeylessId }]);
      }
      const before = (
        await fixture.admin.query(`SELECT * FROM "${target}".delivery_reconciliations ORDER BY id`)
      ).rows;
      const deliveriesBefore = (
        await fixture.admin.query(`SELECT * FROM "${target}".webhook_deliveries ORDER BY id`)
      ).rows;
      const snapshots = new Map<string, unknown>();
      for (const table of [
        'installations',
        'repositories',
        'repository_installation_bindings',
        'webhook_outbox',
      ])
        snapshots.set(
          table,
          (
            await fixture.admin.query(
              `SELECT row_to_json(t)::text AS row FROM "${target}"."${table}" t ORDER BY row_to_json(t)::text`,
            )
          ).rows,
        );
      const client = await fixture.worker.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SET LOCAL search_path TO "${target}", public`);
        // Reverse the full later chain in order. Each inverse retains its guard.
        // A rejected 0023 downgrade rolls every preceding inverse back atomically.
        await client.query(spendCapsInverse);
        await client.query(paymentRetentionInverse);
        await client.query(changeAreaInverse);
        await client.query(configBindingInverse);
        await client.query(grantInverse);
        await client.query(baseRefInverse);
        await client.query(poolInverse);
        await client.query(evaluationInverse);
        await client.query(registryInverse);
        await client.query(evidenceInverse);
        await client.query(plannerInverse);
        await client.query(identityInverse);
        await client.query(handoffInverse);
        await client.query(lifecycleInverse);
        await client.query(snapshotInverse);
        await client.query(executionInverse);
        if (scenario === 'roundtrip') {
          await client.query(inverse);
          await client.query('COMMIT');
        } else {
          await expect(client.query(inverse)).rejects.toThrow(
            scenario === 'duplicate'
              ? 'globally unique delivery IDs'
              : scenario === 'missing-key' ||
                  scenario === 'changed-status' ||
                  scenario === 'generated-first'
                ? 'keyless retry identities'
                : 'requires reviewed drain/export',
          );
          await client.query('ROLLBACK');
        }
      } finally {
        try {
          await client.query('ROLLBACK');
        } finally {
          client.release();
        }
      }
      const latestTables = await fixture.admin.query(
        'SELECT to_regclass($1) AS planner, to_regclass($2) AS identity',
        [`${target}.planner_comment_fences`, `${target}.identity_sessions`],
      );
      for (const value of Object.values(latestTables.rows[0]!))
        expect(value === null).toBe(scenario === 'roundtrip');
      const handoffTables = await fixture.admin.query(
        'SELECT to_regclass($1) AS handoff, to_regclass($2) AS routes, to_regclass($3) AS receipts',
        [
          `${target}.review_workflow_handoffs`,
          `${target}.webhook_consumer_routes`,
          `${target}.webhook_workflow_receipts`,
        ],
      );
      for (const value of Object.values(handoffTables.rows[0]!))
        expect(value === null).toBe(scenario === 'roundtrip');
      const lifecycleTable = await fixture.admin.query(`SELECT to_regclass($1) AS object`, [
        `${target}.installation_lifecycle_receipts`,
      ]);
      expect(lifecycleTable.rows[0]?.object === null).toBe(scenario === 'roundtrip');
      const laterObjects = await fixture.admin.query(
        `SELECT to_regclass($1) AS evidence,
           EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=$2
             AND table_name='commit_snapshots' AND column_name='capture_document') AS capture,
           EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=$2
             AND table_name='commit_snapshots' AND column_name='capture_base_ref') AS base_ref`,
        [`${target}.review_execution_evidence`, target],
      );
      expect(laterObjects.rows[0]?.evidence === null).toBe(scenario === 'roundtrip');
      expect(laterObjects.rows[0]?.capture).toBe(scenario !== 'roundtrip');
      expect(laterObjects.rows[0]?.base_ref).toBe(scenario !== 'roundtrip');
      const forced = (
        await fixture.admin.query(
          `SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND relname=ANY($2::text[]) ORDER BY relname`,
          [
            target,
            scenario === 'roundtrip'
              ? ['installations', 'repositories', 'webhook_deliveries', 'delivery_reconciliations']
              : [
                  'installations',
                  'repositories',
                  'webhook_deliveries',
                  'delivery_reconciliations',
                  'webhook_outbox',
                  'repository_installation_bindings',
                ],
          ],
        )
      ).rows;
      expect(forced).toHaveLength(scenario === 'roundtrip' ? 4 : 6);
      expect(forced.every((row) => row.relrowsecurity && row.relforcerowsecurity)).toBe(true);
      if (scenario !== 'roundtrip') {
        expect(
          (
            await fixture.admin.query(
              `SELECT * FROM "${target}".delivery_reconciliations ORDER BY id`,
            )
          ).rows,
        ).toEqual(before);
        expect(
          (await fixture.admin.query(`SELECT * FROM "${target}".webhook_deliveries ORDER BY id`))
            .rows,
        ).toEqual(deliveriesBefore);
        for (const [table, rows] of snapshots)
          expect(
            (
              await fixture.admin.query(
                `SELECT row_to_json(t)::text AS row FROM "${target}"."${table}" t ORDER BY row_to_json(t)::text`,
              )
            ).rows,
          ).toEqual(rows);
        expect(
          (
            await fixture.admin.query(
              `SELECT 1 FROM pg_trigger WHERE tgrelid=$1::regclass AND tgname='delivery_reconciliations_assign_key' AND NOT tgisinternal`,
              [`${target}.delivery_reconciliations`],
            )
          ).rowCount,
        ).toBe(1);
        expect(
          (
            await fixture.admin.query(
              `SELECT 1 FROM information_schema.columns WHERE table_schema=$1 AND table_name='delivery_reconciliations' AND column_name='app_slug'`,
              [target],
            )
          ).rowCount,
        ).toBe(1);
      } else {
        expect(
          (
            await fixture.admin.query(
              `SELECT id,idempotency_key FROM "${target}".delivery_reconciliations`,
            )
          ).rows,
        ).toEqual(before.map((row) => ({ id: row.id, idempotency_key: row.idempotency_key })));
        expect(
          (await fixture.admin.query(`SELECT id,delivery_id FROM "${target}".webhook_deliveries`))
            .rows,
        ).toEqual(deliveriesBefore.map((row) => ({ id: row.id, delivery_id: row.delivery_id })));
        expect(
          (
            await fixture.admin.query(`SELECT to_regclass($1) AS object`, [
              `${target}.webhook_outbox`,
            ])
          ).rows,
        ).toEqual([{ object: null }]);
        await fixture.admin.query(
          `INSERT INTO "${target}".delivery_reconciliations (tenant_id,delivery_id,status) VALUES ($1,$2,'pending') ON CONFLICT (tenant_id,idempotency_key) DO NOTHING`,
          [tenant, delivery],
        );
        expect(
          (await fixture.admin.query(`SELECT id FROM "${target}".delivery_reconciliations`))
            .rowCount,
        ).toBe(1);
      }
    } finally {
      await fixture.admin.query(`DROP SCHEMA IF EXISTS "${target}" CASCADE`);
    }
  });

  it('upgrades existing tenant deliveries and reconciliation keys under the non-superuser migration owner', async () => {
    const upgradeSchema = `ingress_upgrade_${randomUUID().replaceAll('-', '')}`;
    const prefixDirectory = mkdtempSync(join(tmpdir(), 'ctr-ingress-upgrade-'));
    const tenantId = randomUUID();
    const deliveryId = randomUUID();
    const reconciliationId = randomUUID();
    const owner = String(fixture.worker.options.user).replaceAll('"', '""');
    try {
      await fixture.admin.query(`CREATE SCHEMA "${upgradeSchema}" AUTHORIZATION "${owner}"`);
      // Copy the exact historical bytes into an owned temporary migration prefix;
      // exercise the actual runner, not a fabricated target-version helper.
      for (const migration of discoverMigrations(migrations))
        if (migration.version <= '0022')
          writeFileSync(join(prefixDirectory, migration.name), migration.sql);
      await runMigrations(fixture.worker, { directory: prefixDirectory, schema: upgradeSchema });
      await fixture.admin.query(
        `INSERT INTO "${upgradeSchema}".tenants (id,slug,name) VALUES ($1,'legacy-tenant','Legacy')`,
        [tenantId],
      );
      await fixture.admin.query(
        `INSERT INTO "${upgradeSchema}".webhook_deliveries (tenant_id,app_slug,delivery_id,event,payload,signature_valid) VALUES ($1,'review',$2,'pull_request','{}',true)`,
        [tenantId, deliveryId],
      );
      await fixture.admin.query(
        `INSERT INTO "${upgradeSchema}".delivery_reconciliations (id,tenant_id,delivery_id,status) VALUES ($1,$2,$3,'pending')`,
        [reconciliationId, tenantId, deliveryId],
      );
      // Predecessor permitted arbitrary keys, including future generated spellings.
      const historicalCollision = randomUUID();
      await fixture.admin.query(
        `INSERT INTO "${upgradeSchema}".webhook_deliveries (tenant_id,app_slug,delivery_id,event,payload,signature_valid) VALUES ($1,'review',$2,'push','{}',true)`,
        [tenantId, historicalCollision],
      );
      const historicalCollisionKey = `db:reconciliation:v3:${JSON.stringify([tenantId, 'review', historicalCollision, 'failed']).replaceAll(',', ', ')}`;
      await fixture.admin.query(
        `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,delivery_id,status,idempotency_key) VALUES ($1,$2,'failed',$3)`,
        [tenantId, historicalCollision, historicalCollisionKey],
      );
      const historicalTargets = new Map<string, string>();
      for (const sameIdentity of [true, false]) {
        for (const update of [true, false]) {
          const target = sameIdentity && update ? historicalCollision : randomUUID();
          historicalTargets.set(`${sameIdentity}:${update}`, target);
          if (target === historicalCollision) continue;
          await fixture.admin.query(
            `INSERT INTO "${upgradeSchema}".webhook_deliveries (tenant_id,app_slug,delivery_id,event,payload,signature_valid) VALUES ($1,'review',$2,'push','{}',true)`,
            [tenantId, target],
          );
          const key = `db:reconciliation:v3:${JSON.stringify([tenantId, 'review', target, 'failed']).replaceAll(',', ', ')}`;
          await fixture.admin.query(
            `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,delivery_id,status,idempotency_key) VALUES ($1,$2,'failed',$3)`,
            [tenantId, sameIdentity ? target : deliveryId, key],
          );
        }
      }
      const historicalLookalike = randomUUID();
      const historicalLookalikeKey = `db:reconciliation:${tenantId}:${historicalLookalike}:pending`;
      await fixture.admin.query(
        `INSERT INTO "${upgradeSchema}".webhook_deliveries (tenant_id,app_slug,delivery_id,event,payload,signature_valid) VALUES ($1,'review',$2,'push','{}',true)`,
        [tenantId, historicalLookalike],
      );
      await fixture.admin.query(
        `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,delivery_id,status,idempotency_key,details) VALUES ($1,$2,'pending',$3,'{"explicit":true}')`,
        [tenantId, historicalLookalike, historicalLookalikeKey],
      );
      await fixture.admin.query(
        `UPDATE "${upgradeSchema}".delivery_reconciliations SET status='reconciled' WHERE tenant_id=$1 AND idempotency_key=$2`,
        [tenantId, historicalLookalikeKey],
      );
      const otherTenant = randomUUID();
      const otherDelivery = randomUUID();
      await fixture.admin.query(
        `INSERT INTO "${upgradeSchema}".tenants (id,slug,name) VALUES ($1,'other-legacy','Other')`,
        [otherTenant],
      );
      await fixture.admin.query(
        `INSERT INTO "${upgradeSchema}".webhook_deliveries (tenant_id,app_slug,delivery_id,event,payload,signature_valid) VALUES ($1,'planner',$2,'push','{}',true)`,
        [otherTenant, otherDelivery],
      );
      await fixture.admin.query(
        `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,delivery_id,status) VALUES ($1,$2,'pending')`,
        [otherTenant, otherDelivery],
      );
      await fixture.admin.query(
        `UPDATE "${upgradeSchema}".delivery_reconciliations SET status='reconciled' WHERE tenant_id=$1`,
        [otherTenant],
      );
      const otherKey = (
        await fixture.admin.query(
          `SELECT idempotency_key FROM "${upgradeSchema}".delivery_reconciliations WHERE tenant_id=$1`,
          [otherTenant],
        )
      ).rows[0]!.idempotency_key;
      // A distinct, membership-free role demonstrates the predecessor's plain INSERT contract.
      await fixture.admin.query(`CREATE ROLE ingress_insert_only LOGIN PASSWORD '${password}'`);
      await fixture.admin.query(`GRANT USAGE ON SCHEMA "${upgradeSchema}" TO ingress_insert_only`);
      await fixture.admin.query(
        `GRANT INSERT ON "${upgradeSchema}".delivery_reconciliations TO ingress_insert_only`,
      );
      const insertOnly = new Pool({
        connectionString: connectionString('ingress_insert_only'),
        max: 1,
      });
      const insertClient = await insertOnly.connect();
      try {
        expect(
          (
            await insertClient.query(
              'SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user',
            )
          ).rows,
        ).toEqual([{ rolsuper: false, rolbypassrls: false }]);
        expect(
          (
            await insertClient.query(
              'SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=current_user)',
            )
          ).rowCount,
        ).toBe(0);
        for (const explicit of [false, true]) {
          await insertClient.query('BEGIN');
          await insertClient.query(`SELECT set_config('app.tenant_id',$1,true)`, [tenantId]);
          await insertClient.query(
            `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,delivery_id,status${explicit ? ',idempotency_key' : ''}) VALUES ($1,$2,'failed'${explicit ? ",'insert-only'" : ''})`,
            [tenantId, deliveryId],
          );
          await insertClient.query('ROLLBACK');
        }
      } finally {
        insertClient.release();
        await insertOnly.end();
      }
      // Both strings were legal explicit keys in 0019, even for the same row identity.
      await fixture.admin.query(
        `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,delivery_id,status,idempotency_key) VALUES ($1,$2,'pending',$3),($1,$2,'pending','independent')`,
        [tenantId, deliveryId, `db:reconciliation:v2:${tenantId}:review:${deliveryId}:pending`],
      );
      const historicalKey = (
        await fixture.admin.query(
          `SELECT idempotency_key FROM "${upgradeSchema}".delivery_reconciliations WHERE id=$1`,
          [reconciliationId],
        )
      ).rows[0]!.idempotency_key;
      expect(historicalKey).toBeTruthy();
      const identity = await fixture.worker.query(
        'SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user',
      );
      expect(identity.rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
      expect(
        (await runMigrations(fixture.worker, { directory: migrations, schema: upgradeSchema }))
          .applied,
      ).toEqual([
        '0023',
        '0024',
        '0028',
        '0034',
        '0035',
        '0036',
        '0037',
        '0039',
        '0040',
        '0041',
        '0042',
        '0044',
        '0045',
        '0046',
        '0047',
        '0048',
        '0049',
        '0050',
        '0051',
        '0052',
      ]);
      expect(
        (
          await fixture.admin.query(
            `SELECT r.app_slug,r.idempotency_key,d.raw_body,d.raw_sha256 FROM "${upgradeSchema}".delivery_reconciliations r JOIN "${upgradeSchema}".webhook_deliveries d ON d.tenant_id=r.tenant_id AND d.app_slug=r.app_slug AND d.delivery_id=r.delivery_id WHERE r.id=$1`,
            [reconciliationId],
          )
        ).rows,
      ).toEqual([
        { app_slug: 'review', idempotency_key: historicalKey, raw_body: null, raw_sha256: null },
      ]);
      await fixture.admin.query(`GRANT USAGE ON SCHEMA "${upgradeSchema}" TO ingress_tenant`);
      await fixture.admin.query(
        `GRANT SELECT,INSERT,UPDATE ON "${upgradeSchema}".delivery_reconciliations TO ingress_tenant`,
      );
      const grantPool = new Pool({
        connectionString: connectionString('ingress_insert_only'),
        max: 1,
      });
      const grantClient = await grantPool.connect();
      try {
        for (const selectGranted of [false, true]) {
          if (selectGranted)
            await fixture.admin.query(
              `GRANT SELECT ON "${upgradeSchema}".delivery_reconciliations TO ingress_insert_only`,
            );
          for (const explicit of [false, true]) {
            await grantClient.query('BEGIN');
            await grantClient.query(`SELECT set_config('app.tenant_id',$1,true)`, [tenantId]);
            const query = grantClient.query(
              `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status${explicit ? ',idempotency_key' : ''}) VALUES ($1,'review',$2,'failed'${explicit ? ",'insert-only'" : ''})`,
              [tenantId, deliveryId],
            );
            if (selectGranted) await query;
            else await expect(query).rejects.toMatchObject({ code: '42501' });
            await grantClient.query('ROLLBACK');
          }
        }
      } finally {
        await grantClient.query('ROLLBACK');
        grantClient.release();
        await grantPool.end();
      }
      await fixture.admin.query(
        `GRANT SELECT ON "${upgradeSchema}".webhook_deliveries TO ingress_tenant`,
      );
      const isolationPool = new Pool({
        connectionString: connectionString('ingress_tenant'),
        max: 1,
      });
      const isolated = await isolationPool.connect();
      try {
        expect(
          (
            await isolated.query(
              'SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user',
            )
          ).rows,
        ).toEqual([{ rolsuper: false, rolbypassrls: false }]);
        for (const [tenant, delivery, app, key] of [
          [tenantId, deliveryId, 'review', historicalKey],
          [otherTenant, otherDelivery, 'planner', otherKey],
        ]) {
          await isolated.query('BEGIN');
          await isolated.query(`SELECT set_config('app.tenant_id',$1,true)`, [tenant]);
          expect(
            (
              await isolated.query(
                `SELECT tenant_id,app_slug,delivery_id FROM "${upgradeSchema}".webhook_deliveries ORDER BY delivery_id`,
              )
            ).rows,
          ).toEqual(
            (tenant === tenantId
              ? [deliveryId, ...historicalTargets.values(), historicalLookalike]
              : [delivery]
            )
              .sort()
              .map((delivery_id) => ({ tenant_id: tenant, app_slug: app, delivery_id })),
          );
          const rows = (
            await isolated.query(
              `SELECT tenant_id,app_slug,idempotency_key FROM "${upgradeSchema}".delivery_reconciliations`,
            )
          ).rows;
          expect(rows.every((row) => row.tenant_id === tenant && row.app_slug === app)).toBe(true);
          expect(rows).toContainEqual({ tenant_id: tenant, app_slug: app, idempotency_key: key });
          await isolated.query('ROLLBACK');
        }
        // Both forms must find the predecessor row even after its state changed.
        await isolated.query('BEGIN');
        await isolated.query(`SELECT set_config('app.tenant_id',$1,true)`, [otherTenant]);
        for (const explicit of [false, true]) {
          const result = await isolated.query(
            `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status${explicit ? ',idempotency_key' : ''}) VALUES ($1,'planner',$2,'pending'${explicit ? ',$3' : ''}) ON CONFLICT (tenant_id,idempotency_key) DO NOTHING RETURNING id`,
            explicit ? [otherTenant, otherDelivery, otherKey] : [otherTenant, otherDelivery],
          );
          expect(result.rowCount).toBe(0);
        }
        expect(
          (
            await isolated.query(
              `SELECT status FROM "${upgradeSchema}".delivery_reconciliations WHERE tenant_id=$1`,
              [otherTenant],
            )
          ).rows,
        ).toEqual([{ status: 'reconciled' }]);
        await isolated.query('ROLLBACK');
        for (const context of [null, 'invalid', tenantId]) {
          for (const operation of ['select', 'insert']) {
            if (context === tenantId && operation === 'select') continue;
            await isolated.query('BEGIN');
            if (context !== null)
              await isolated.query(`SELECT set_config('app.tenant_id',$1,true)`, [context]);
            const query =
              operation === 'select'
                ? isolated.query(`SELECT * FROM "${upgradeSchema}".delivery_reconciliations`)
                : isolated.query(
                    `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status) VALUES ($1,'planner',$2,'pending')`,
                    [otherTenant, otherDelivery],
                  );
            await expect(query).rejects.toMatchObject({ code: '42501' });
            await isolated.query('ROLLBACK');
          }
        }
      } finally {
        await isolated.query('ROLLBACK');
        isolated.release();
        await isolationPool.end();
      }
      const retryPool = new Pool({ connectionString: connectionString('ingress_tenant'), max: 8 });
      try {
        await Promise.all(
          Array.from({ length: 8 }, async () => {
            const client = await retryPool.connect();
            try {
              await client.query('BEGIN');
              await client.query(`SELECT set_config('app.tenant_id',$1,true)`, [tenantId]);
              await client.query(
                `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status) VALUES ($1,'review',$2,'pending') ON CONFLICT (tenant_id,idempotency_key) DO NOTHING`,
                [tenantId, deliveryId],
              );
              await client.query('COMMIT');
            } finally {
              client.release();
            }
          }),
        );
      } finally {
        await retryPool.end();
      }
      expect(
        (
          await fixture.admin.query(
            `SELECT id,idempotency_key FROM "${upgradeSchema}".delivery_reconciliations WHERE tenant_id=$1`,
            [tenantId],
          )
        ).rows,
      ).toEqual(expect.arrayContaining([{ id: reconciliationId, idempotency_key: historicalKey }]));
      await fixture.admin.query(
        `INSERT INTO "${upgradeSchema}".webhook_deliveries (tenant_id,app_slug,delivery_id,event,payload,signature_valid) VALUES ($1,'planner',$2,'pull_request','{}',true)`,
        [tenantId, deliveryId],
      );
      await fixture.admin.query(
        `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status) VALUES ($1,'planner',$2,'pending'),($1,'review',$2,'pending') ON CONFLICT DO NOTHING`,
        [tenantId, deliveryId],
      );
      expect(
        (
          await fixture.admin.query(
            `SELECT app_slug FROM "${upgradeSchema}".delivery_reconciliations WHERE tenant_id=$1 ORDER BY app_slug`,
            [tenantId],
          )
        ).rows,
      ).toEqual([
        { app_slug: 'planner' },
        { app_slug: 'review' },
        { app_slug: 'review' },
        { app_slug: 'review' },
        { app_slug: 'review' },
        { app_slug: 'review' },
        { app_slug: 'review' },
        { app_slug: 'review' },
        { app_slug: 'review' },
      ]);
      // Arbitrary explicit keys cannot reserve generated identities, including
      // historical keys whose provenance and creation status are unknown.
      for (const historical of [true, false]) {
        for (const sameIdentity of [true, false]) {
          for (const update of [true, false]) {
            const target = historical
              ? historicalTargets.get(`${sameIdentity}:${update}`)!
              : randomUUID();
            if (!historical) {
              await fixture.admin.query(
                `INSERT INTO "${upgradeSchema}".webhook_deliveries (tenant_id,app_slug,delivery_id,event,payload,signature_valid) VALUES ($1,'review',$2,'push','{}',true)`,
                [tenantId, target],
              );
            }
            const key = `db:reconciliation:v3:${JSON.stringify([tenantId, 'review', target, 'failed']).replaceAll(',', ', ')}`;
            if (!historical) {
              await fixture.admin.query(
                `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status,idempotency_key) VALUES ($1,'review',$2,'failed',$3)`,
                [tenantId, sameIdentity ? target : deliveryId, key],
              );
            }
            const sql = `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status,details) VALUES ($1,'review',$2,'failed','{"retry":true}') ON CONFLICT (tenant_id,idempotency_key) ${update ? 'DO UPDATE SET details=EXCLUDED.details' : 'DO NOTHING'} RETURNING idempotency_key`;
            const first = await fixture.admin.query(sql, [tenantId, target]);
            expect(first.rows[0]!.idempotency_key).toBe(`${key}:1`);
            const retry = await fixture.admin.query(sql, [tenantId, target]);
            expect(retry.rowCount).toBe(update ? 1 : 0);
            if (update) expect(retry.rows[0]!.idempotency_key).toBe(`${key}:1`);
            await fixture.admin.query(
              `UPDATE "${upgradeSchema}".delivery_reconciliations SET status='reconciled' WHERE tenant_id=$1 AND idempotency_key=$2`,
              [tenantId, `${key}:1`],
            );
            const afterStatus = await fixture.admin.query(sql, [tenantId, target]);
            expect(afterStatus.rowCount).toBe(update ? 1 : 0);
            if (update) expect(afterStatus.rows[0]!.idempotency_key).toBe(`${key}:1`);
            await fixture.admin.query(
              `DELETE FROM "${upgradeSchema}".delivery_reconciliations WHERE tenant_id=$1 AND idempotency_key=$2`,
              [tenantId, `${key}:1`],
            );
            const afterDelete = await fixture.admin.query(sql, [tenantId, target]);
            expect(afterDelete.rows[0]!.idempotency_key).toBe(`${key}:1`);
            const occupied = await fixture.admin.query(
              `SELECT delivery_id,reconciliation_keyless,details FROM "${upgradeSchema}".delivery_reconciliations WHERE tenant_id=$1 AND idempotency_key=$2`,
              [tenantId, key],
            );
            expect(occupied.rows[0]).toMatchObject({
              delivery_id: sameIdentity ? target : deliveryId,
              reconciliation_keyless: historical ? null : false,
            });
          }
        }
      }
      // This old-format explicit lookalike is intentionally indistinguishable from
      // a historical generated key, even after its mutable status changes.
      for (const update of [false, true]) {
        const result = await fixture.admin.query(
          `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status,details) VALUES ($1,'review',$2,'pending','{"retry":true}') ON CONFLICT (tenant_id,idempotency_key) ${update ? 'DO UPDATE SET details=EXCLUDED.details' : 'DO NOTHING'} RETURNING idempotency_key`,
          [tenantId, historicalLookalike],
        );
        expect(result.rowCount).toBe(update ? 1 : 0);
        if (update) expect(result.rows[0]!.idempotency_key).toBe(historicalLookalikeKey);
      }
      const lookalike = await fixture.admin.query(
        `DELETE FROM "${upgradeSchema}".delivery_reconciliations WHERE tenant_id=$1 AND idempotency_key=$2 RETURNING status,details,reconciliation_creation_status,reconciliation_keyless`,
        [tenantId, historicalLookalikeKey],
      );
      expect(lookalike.rows).toEqual([
        {
          status: 'reconciled',
          details: { retry: true },
          reconciliation_creation_status: null,
          reconciliation_keyless: null,
        },
      ]);
      const afterLookalikeDelete = await fixture.admin.query(
        `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status) VALUES ($1,'review',$2,'pending') RETURNING idempotency_key`,
        [tenantId, historicalLookalike],
      );
      expect(afterLookalikeDelete.rows[0]!.idempotency_key).toBe(
        `db:reconciliation:v3:${JSON.stringify([tenantId, 'review', historicalLookalike, 'pending']).replaceAll(',', ', ')}`,
      );
      // The same explicit spelling in another tenant must not consume this tenant's candidate.
      const isolatedTarget = randomUUID();
      await fixture.admin.query(
        `INSERT INTO "${upgradeSchema}".webhook_deliveries (tenant_id,app_slug,delivery_id,event,payload,signature_valid) VALUES ($1,'review',$2,'push','{}',true)`,
        [tenantId, isolatedTarget],
      );
      const isolatedKey = `db:reconciliation:v3:${JSON.stringify([tenantId, 'review', isolatedTarget, 'failed']).replaceAll(',', ', ')}`;
      await fixture.admin.query(
        `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status,idempotency_key) VALUES ($1,'planner',$2,'failed',$3)`,
        [otherTenant, otherDelivery, isolatedKey],
      );
      const tenantPool = new Pool({ connectionString: connectionString('ingress_tenant'), max: 1 });
      const tenantClient = await tenantPool.connect();
      try {
        await tenantClient.query('BEGIN');
        await tenantClient.query(`SELECT set_config('app.tenant_id',$1,true)`, [tenantId]);
        for (const update of [false, true]) {
          const result = await tenantClient.query(
            `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status) VALUES ($1,'review',$2,'failed') ON CONFLICT (tenant_id,idempotency_key) ${update ? 'DO UPDATE SET details=EXCLUDED.details' : 'DO NOTHING'} RETURNING idempotency_key`,
            [tenantId, isolatedTarget],
          );
          expect(result.rows[0]!.idempotency_key).toBe(isolatedKey);
          expect(
            (
              await tenantClient.query(
                `SELECT tenant_id FROM "${upgradeSchema}".delivery_reconciliations WHERE idempotency_key=$1`,
                [isolatedKey],
              )
            ).rows,
          ).toEqual([{ tenant_id: tenantId }]);
          await tenantClient.query('ROLLBACK');
          await tenantClient.query('BEGIN');
          await tenantClient.query(`SELECT set_config('app.tenant_id',$1,true)`, [tenantId]);
          await expect(
            tenantClient.query(
              `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status,idempotency_key) VALUES ($1,'planner',$2,'failed',$3) ON CONFLICT (tenant_id,idempotency_key) ${update ? 'DO UPDATE SET details=EXCLUDED.details' : 'DO NOTHING'}`,
              [otherTenant, otherDelivery, isolatedKey],
            ),
          ).rejects.toMatchObject({ code: '42501' });
          await tenantClient.query('ROLLBACK');
          await tenantClient.query('BEGIN');
          await tenantClient.query(`SELECT set_config('app.tenant_id',$1,true)`, [tenantId]);
        }
      } finally {
        await tenantClient.query('ROLLBACK');
        tenantClient.release();
        await tenantPool.end();
      }
      const exhausted = randomUUID();
      await fixture.admin.query(
        `INSERT INTO "${upgradeSchema}".webhook_deliveries (tenant_id,app_slug,delivery_id,event,payload,signature_valid) VALUES ($1,'review',$2,'push','{}',true)`,
        [tenantId, exhausted],
      );
      const base = `db:reconciliation:v3:${JSON.stringify([tenantId, 'review', exhausted, 'failed']).replaceAll(',', ', ')}`;
      for (let i = 0; i < 16; i++) {
        await fixture.admin.query(
          `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status,idempotency_key) VALUES ($1,'review',$2,'failed',$3)`,
          [tenantId, deliveryId, `${base}${i === 0 ? '' : `:${i}`}`],
        );
      }
      for (const handler of ['DO NOTHING', 'DO UPDATE SET details=EXCLUDED.details']) {
        await expect(
          fixture.admin.query(
            `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status) VALUES ($1,'review',$2,'failed') ON CONFLICT (tenant_id,idempotency_key) ${handler}`,
            [tenantId, exhausted],
          ),
        ).rejects.toMatchObject({
          code: '23505',
          message: expect.stringContaining('allocation exhausted'),
        });
      }
      // Colons in predecessor text components must not alias generated keys.
      for (const [app, delivery] of [
        ['review', 'planner:x'],
        ['review:planner', 'x'],
      ]) {
        await fixture.admin.query(
          `INSERT INTO "${upgradeSchema}".webhook_deliveries (tenant_id,app_slug,delivery_id,event,payload,signature_valid) VALUES ($1,$2,$3,'pull_request','{}',true)`,
          [tenantId, app, delivery],
        );
        await fixture.admin.query(
          `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status) VALUES ($1,$2,$3,'pending') ON CONFLICT (tenant_id,idempotency_key) DO NOTHING`,
          [tenantId, app, delivery],
        );
      }
      const colonKeys = await fixture.admin.query(
        `SELECT idempotency_key FROM "${upgradeSchema}".delivery_reconciliations WHERE tenant_id=$1 AND delivery_id IN ('planner:x','x')`,
        [tenantId],
      );
      expect(new Set(colonKeys.rows.map((row) => row.idempotency_key)).size).toBe(2);
      await expect(
        fixture.admin.query(
          `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status,idempotency_key) VALUES ($1,'review','planner:x','pending',$2) ON CONFLICT (tenant_id,idempotency_key) DO NOTHING`,
          [
            tenantId,
            colonKeys.rows.find((row) => row.idempotency_key.includes('review:planner'))!
              .idempotency_key,
          ],
        ),
      ).rejects.toMatchObject({
        code: '23505',
        message: expect.stringContaining('another identity'),
      });
      const raceDelivery = randomUUID();
      await fixture.admin.query(
        `INSERT INTO "${upgradeSchema}".webhook_deliveries (tenant_id,app_slug,delivery_id,event,payload,signature_valid) VALUES ($1,'review',$2,'pull_request','{}',true)`,
        [tenantId, raceDelivery],
      );
      const legacyRaceKey = `db:reconciliation:${tenantId}:${raceDelivery}:pending`;
      await Promise.all([
        fixture.admin.query(
          `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status,idempotency_key) VALUES ($1,'review',$2,'pending',$3) ON CONFLICT DO NOTHING`,
          [tenantId, raceDelivery, legacyRaceKey],
        ),
        fixture.admin.query(
          `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status) VALUES ($1,'review',$2,'pending') ON CONFLICT DO NOTHING`,
          [tenantId, raceDelivery],
        ),
      ]);
      await fixture.admin.query(
        `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status,idempotency_key) VALUES ($1,'review',$2,'pending','explicit-independent')`,
        [tenantId, raceDelivery],
      );
      expect(
        (
          await fixture.admin.query(
            `SELECT idempotency_key FROM "${upgradeSchema}".delivery_reconciliations WHERE tenant_id=$1 AND delivery_id=$2`,
            [tenantId, raceDelivery],
          )
        ).rowCount,
      ).toBeGreaterThanOrEqual(2);
      // Hold the first transaction open until PostgreSQL reports the wait.
      const racePool = new Pool({ connectionString: connectionString('ingress_tenant'), max: 2 });
      try {
        for (const [firstExplicit, rollbackFirst] of [
          [true, false],
          [false, false],
          [true, true],
          [false, true],
        ] as const) {
          const racedId = randomUUID();
          await fixture.admin.query(
            `INSERT INTO "${upgradeSchema}".webhook_deliveries (tenant_id,app_slug,delivery_id,event,payload,signature_valid) VALUES ($1,'review',$2,'pull_request','{}',true)`,
            [tenantId, racedId],
          );
          const first = await racePool.connect();
          const second = await racePool.connect();
          let pending: Promise<{ code?: string; constraint?: string } | null> | undefined;
          try {
            for (const client of [first, second]) {
              await client.query('BEGIN');
              await client.query("SET LOCAL statement_timeout = '10s'");
              await client.query("SET LOCAL lock_timeout = '8s'");
              await client.query(`SELECT set_config('app.tenant_id',$1,true)`, [tenantId]);
            }
            const insert = (explicit: boolean) =>
              `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status${explicit ? ',idempotency_key' : ''}) VALUES ($1,'review',$2,'pending'${explicit ? ',$3' : ''}) ON CONFLICT (tenant_id,idempotency_key) DO NOTHING`;
            const params = (explicit: boolean) =>
              explicit
                ? [tenantId, racedId, `db:reconciliation:${tenantId}:${racedId}:pending`]
                : [tenantId, racedId];
            await first.query(insert(firstExplicit), params(firstExplicit));
            const pid = (await second.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
              .rows[0]!.pid;
            pending = second.query(insert(!firstExplicit), params(!firstExplicit)).then(
              () => null,
              (error: { code?: string; constraint?: string }) => error,
            );
            const deadline = Date.now() + 5000;
            let blocked = false;
            while (Date.now() < deadline) {
              const result = await fixture.admin.query<{ blocked: boolean }>(
                'SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked',
                [pid],
              );
              if (result.rows[0]!.blocked) {
                blocked = true;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
            expect(blocked).toBe(true);
            await first.query(rollbackFirst ? 'ROLLBACK' : 'COMMIT');
            expect(await pending).toBeNull();
            await second.query('COMMIT');
            expect(
              (
                await fixture.admin.query(
                  `SELECT id FROM "${upgradeSchema}".delivery_reconciliations WHERE tenant_id=$1 AND delivery_id=$2`,
                  [tenantId, racedId],
                )
              ).rowCount,
            ).toBe(rollbackFirst ? 1 : firstExplicit ? 1 : 2);
            // After either insertion order (and rollback), the next keyless
            // retry must update its original choice, not a later explicit row.
            const expectedKey =
              !rollbackFirst && firstExplicit
                ? `db:reconciliation:${tenantId}:${racedId}:pending`
                : rollbackFirst && !firstExplicit
                  ? `db:reconciliation:${tenantId}:${racedId}:pending`
                  : `db:reconciliation:v3:${JSON.stringify([tenantId, 'review', racedId, 'pending']).replaceAll(',', ', ')}`;
            await second.query('BEGIN');
            await second.query(`SELECT set_config('app.tenant_id',$1,true)`, [tenantId]);
            const retry = await second.query(
              `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status,details) VALUES ($1,'review',$2,'pending','{"retry":true}') ON CONFLICT (tenant_id,idempotency_key) DO UPDATE SET details=EXCLUDED.details RETURNING idempotency_key`,
              [tenantId, racedId],
            );
            expect(retry.rows[0]!.idempotency_key).toBe(expectedKey);
            await second.query(
              `UPDATE "${upgradeSchema}".delivery_reconciliations SET status='reconciled' WHERE tenant_id=$1 AND idempotency_key=$2`,
              [tenantId, expectedKey],
            );
            for (const explicit of [false, true]) {
              if (explicit && expectedKey.startsWith('db:reconciliation:v3:')) {
                await second.query('SAVEPOINT explicit_collision');
                await expect(
                  second.query(
                    `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status,idempotency_key) VALUES ($1,'review',$2,'pending',$3) ON CONFLICT (tenant_id,idempotency_key) DO NOTHING`,
                    [tenantId, racedId, expectedKey],
                  ),
                ).rejects.toMatchObject({ code: '23505' });
                await second.query('ROLLBACK TO SAVEPOINT explicit_collision');
                continue;
              }
              const result = await second.query(
                `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status${explicit ? ',idempotency_key' : ''}) VALUES ($1,'review',$2,'pending'${explicit ? ',$3' : ''}) ON CONFLICT (tenant_id,idempotency_key) DO NOTHING RETURNING id`,
                explicit ? [tenantId, racedId, expectedKey] : [tenantId, racedId],
              );
              expect(result.rowCount).toBe(0);
            }
            await second.query('COMMIT');
            if (rollbackFirst) {
              const rows = await fixture.admin.query(
                `SELECT idempotency_key FROM "${upgradeSchema}".delivery_reconciliations WHERE tenant_id=$1 AND delivery_id=$2`,
                [tenantId, racedId],
              );
              expect(rows.rows).toEqual([
                {
                  idempotency_key: firstExplicit
                    ? `db:reconciliation:v3:${JSON.stringify([tenantId, 'review', racedId, 'pending']).replaceAll(',', ', ')}`
                    : `db:reconciliation:${tenantId}:${racedId}:pending`,
                },
              ]);
            }
          } finally {
            await first.query('ROLLBACK');
            if (pending) await pending;
            await second.query('ROLLBACK');
            first.release();
            second.release();
          }
        }
        // Occupation of the v3 candidate must wait for the explicit writer's
        // outcome before choosing either the base or an independent suffix.
        for (const firstExplicit of [true, false]) {
          for (const sameIdentity of [true, false]) {
            for (const rollback of [false, true]) {
              for (const update of [false, true]) {
                const target = randomUUID();
                await fixture.admin.query(
                  `INSERT INTO "${upgradeSchema}".webhook_deliveries (tenant_id,app_slug,delivery_id,event,payload,signature_valid) VALUES ($1,'review',$2,'push','{}',true)`,
                  [tenantId, target],
                );
                const key = `db:reconciliation:v3:${JSON.stringify([tenantId, 'review', target, 'failed']).replaceAll(',', ', ')}`;
                const first = await racePool.connect();
                const second = await racePool.connect();
                let pending: Promise<QueryResult> | undefined;
                try {
                  for (const client of [first, second]) {
                    await client.query('BEGIN');
                    await client.query("SET LOCAL statement_timeout = '10s'");
                    await client.query(`SELECT set_config('app.tenant_id',$1,true)`, [tenantId]);
                  }
                  const explicitSql = `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status,idempotency_key,details) VALUES ($1,'review',$2,'failed',$3,'{"explicit":true}') ON CONFLICT (tenant_id,idempotency_key) ${update ? 'DO UPDATE SET details=EXCLUDED.details' : 'DO NOTHING'} RETURNING idempotency_key`;
                  const keylessSql = `INSERT INTO "${upgradeSchema}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status,details) VALUES ($1,'review',$2,'failed','{"keyless":true}') ON CONFLICT (tenant_id,idempotency_key) ${update ? 'DO UPDATE SET details=EXCLUDED.details' : 'DO NOTHING'} RETURNING idempotency_key`;
                  const explicitParams = [tenantId, sameIdentity ? target : deliveryId, key];
                  await first.query(
                    firstExplicit ? explicitSql : keylessSql,
                    firstExplicit ? explicitParams : [tenantId, target],
                  );
                  const pid = (
                    await second.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
                  ).rows[0]!.pid;
                  pending = second.query(
                    firstExplicit ? keylessSql : explicitSql,
                    firstExplicit ? [tenantId, target] : explicitParams,
                  );
                  // The query can reject while COMMIT is still resolving; attach a
                  // handler now and assert the original promise's outcome below.
                  void pending.catch(() => undefined);
                  const deadline = Date.now() + 5000;
                  let blocked = false;
                  while (Date.now() < deadline) {
                    blocked = (
                      await fixture.admin.query<{ blocked: boolean }>(
                        'SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked',
                        [pid],
                      )
                    ).rows[0]!.blocked;
                    if (blocked) break;
                    await new Promise((resolve) => setTimeout(resolve, 10));
                  }
                  expect(blocked).toBe(true);
                  await first.query(rollback ? 'ROLLBACK' : 'COMMIT');
                  if (!firstExplicit && !rollback) {
                    await expect(pending).rejects.toMatchObject({ code: '23505' });
                    await second.query('ROLLBACK');
                  } else {
                    const result = await pending;
                    expect(result.rows[0]!.idempotency_key).toBe(
                      firstExplicit && !rollback ? `${key}:1` : key,
                    );
                    await second.query('COMMIT');
                  }
                  const rows = await fixture.admin.query(
                    `SELECT idempotency_key,delivery_id,reconciliation_keyless,details FROM "${upgradeSchema}".delivery_reconciliations WHERE tenant_id=$1 AND idempotency_key IN ($2,$3) ORDER BY idempotency_key`,
                    [tenantId, key, `${key}:1`],
                  );
                  expect(rows.rowCount).toBe(firstExplicit && !rollback ? 2 : 1);
                  if (firstExplicit && !rollback) {
                    expect(rows.rows.find((row) => row.idempotency_key === key)).toMatchObject({
                      delivery_id: sameIdentity ? target : deliveryId,
                      reconciliation_keyless: false,
                      details: { explicit: true },
                    });
                    expect(
                      rows.rows.find((row) => row.idempotency_key === `${key}:1`),
                    ).toMatchObject({ delivery_id: target, reconciliation_keyless: true });
                  }
                } finally {
                  await first.query('ROLLBACK');
                  if (pending) await pending.catch(() => undefined);
                  await second.query('ROLLBACK');
                  first.release();
                  second.release();
                }
              }
            }
          }
        }
      } finally {
        await racePool.end();
      }
      const policies = await fixture.admin.query(
        `SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND relname IN ('webhook_deliveries','delivery_reconciliations') ORDER BY relname`,
        [upgradeSchema],
      );
      expect(policies.rows).toEqual([
        { relname: 'delivery_reconciliations', relrowsecurity: true, relforcerowsecurity: true },
        { relname: 'webhook_deliveries', relrowsecurity: true, relforcerowsecurity: true },
      ]);
    } finally {
      try {
        await fixture.admin.query(`DROP SCHEMA IF EXISTS "${upgradeSchema}" CASCADE`);
        await fixture.admin.query('DROP ROLE IF EXISTS ingress_insert_only');
      } finally {
        rmSync(prefixDirectory, { recursive: true, force: true });
      }
    }
  });

  it('preserves pre-0019 duplicate keys and refuses unsafe downgrade', async () => {
    const target = `edge_${randomUUID().replaceAll('-', '')}`;
    const prefix = mkdtempSync(join(tmpdir(), 'ctr-edge-'));
    const owner = String(fixture.worker.options.user).replaceAll('"', '""');
    const tenant = randomUUID();
    try {
      await fixture.admin.query(`CREATE SCHEMA "${target}" AUTHORIZATION "${owner}"`);
      for (const m of discoverMigrations(migrations))
        if (m.version <= '0018') writeFileSync(join(prefix, m.name), m.sql);
      await runMigrations(fixture.worker, { directory: prefix, schema: target });
      await fixture.admin.query(
        `INSERT INTO "${target}".tenants (id,slug,name) VALUES ($1,'edge','Edge')`,
        [tenant],
      );
      await fixture.admin.query(
        `INSERT INTO "${target}".webhook_deliveries (tenant_id,app_slug,delivery_id,event,payload,signature_valid) VALUES ($1,'custom-app','legacy-delivery','push','{}',true)`,
        [tenant],
      );
      await fixture.admin.query(
        `INSERT INTO "${target}".delivery_reconciliations (tenant_id,delivery_id,status) VALUES ($1,'legacy-delivery','pending'),($1,'legacy-delivery','pending')`,
        [tenant],
      );
      for (const m of discoverMigrations(migrations))
        if (m.version > '0018' && m.version <= '0022') writeFileSync(join(prefix, m.name), m.sql);
      await runMigrations(fixture.worker, { directory: prefix, schema: target });
      await fixture.admin.query(
        `INSERT INTO "${target}".delivery_reconciliations (tenant_id,delivery_id,status,idempotency_key) VALUES ($1,'legacy-delivery','pending','explicit-independent')`,
        [tenant],
      );
      const before = (
        await fixture.admin.query(
          `SELECT id,idempotency_key FROM "${target}".delivery_reconciliations ORDER BY id`,
        )
      ).rows;
      expect(before).toHaveLength(3);
      expect(before.filter((row) => row.idempotency_key.startsWith('legacy:'))).toHaveLength(2);
      await runMigrations(fixture.worker, { directory: migrations, schema: target });
      expect(
        (
          await fixture.admin.query(
            `SELECT id,idempotency_key FROM "${target}".delivery_reconciliations ORDER BY id`,
          )
        ).rows,
      ).toEqual(before);
      expect(
        (
          await fixture.admin.query(
            `SELECT DISTINCT app_slug FROM "${target}".delivery_reconciliations`,
          )
        ).rows,
      ).toEqual([{ app_slug: 'custom-app' }]);
      await fixture.admin.query(
        `INSERT INTO "${target}".delivery_reconciliations (tenant_id,app_slug,delivery_id,status) VALUES ($1,'custom-app','legacy-delivery','pending') ON CONFLICT (tenant_id,idempotency_key) DO NOTHING`,
        [tenant],
      );
      expect(
        (await fixture.admin.query(`SELECT id FROM "${target}".delivery_reconciliations`)).rowCount,
      ).toBe(4);
      const inverse = readFileSync(
        new URL('../migrations/0023_durable_webhook_ingress.down.sql', import.meta.url),
        'utf8',
      );
      const client = await fixture.worker.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SET LOCAL search_path TO "${target}", public`);
        await expect(client.query(inverse)).rejects.toThrow(
          'downgrade requires reconciliation of keyless retry identities',
        );
        await client.query('ROLLBACK');
      } finally {
        client.release();
      }
      expect(
        (
          await fixture.admin.query(
            `SELECT relforcerowsecurity FROM pg_class WHERE oid=$1::regclass`,
            [`${target}.delivery_reconciliations`],
          )
        ).rows,
      ).toEqual([{ relforcerowsecurity: true }]);
      expect(
        (
          await fixture.admin.query(
            `SELECT id,idempotency_key FROM "${target}".delivery_reconciliations WHERE id=ANY($1::uuid[]) ORDER BY id`,
            [before.map((row) => row.id)],
          )
        ).rows,
      ).toEqual(before);
    } finally {
      await fixture.admin.query(`DROP SCHEMA IF EXISTS "${target}" CASCADE`);
      rmSync(prefix, { recursive: true, force: true });
    }
  });

  it('diagnoses cross-tenant GUID case collisions and rolls back the migration', async () => {
    const target = `edge_${randomUUID().replaceAll('-', '')}`;
    const prefix = mkdtempSync(join(tmpdir(), 'ctr-edge-'));
    const owner = String(fixture.worker.options.user).replaceAll('"', '""');
    const guid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    try {
      await fixture.admin.query(`CREATE SCHEMA "${target}" AUTHORIZATION "${owner}"`);
      for (const m of discoverMigrations(migrations))
        if (m.version <= '0022') writeFileSync(join(prefix, m.name), m.sql);
      await runMigrations(fixture.worker, { directory: prefix, schema: target });
      for (const [i, delivery] of [guid, guid.toUpperCase()].entries()) {
        const tenant = randomUUID();
        await fixture.admin.query(
          `INSERT INTO "${target}".tenants (id,slug,name) VALUES ($1,$2,'Legacy')`,
          [tenant, `collision-${i}`],
        );
        await fixture.admin.query(
          `INSERT INTO "${target}".webhook_deliveries (tenant_id,app_slug,delivery_id,event,payload,signature_valid) VALUES ($1,'review',$2,'push','{}',true)`,
          [tenant, delivery],
        );
      }
      await expect(
        runMigrations(fixture.worker, { directory: migrations, schema: target }),
      ).rejects.toThrow('case-insensitive GUID collision within app');
      expect(
        (await fixture.admin.query(`SELECT delivery_id FROM "${target}".webhook_deliveries`)).rows
          .map((row) => row.delivery_id)
          .sort(),
      ).toEqual([guid, guid.toUpperCase()].sort());
      expect(
        (
          await fixture.admin.query(
            `SELECT relforcerowsecurity FROM pg_class WHERE oid=$1::regclass`,
            [`${target}.webhook_deliveries`],
          )
        ).rows,
      ).toEqual([{ relforcerowsecurity: true }]);
      expect(
        (
          await fixture.admin.query(
            `SELECT version FROM "${target}".schema_migrations WHERE version='0023'`,
          )
        ).rowCount,
      ).toBe(0);
      expect(
        (
          await fixture.admin.query(
            `SELECT 1 FROM information_schema.columns WHERE table_schema=$1 AND table_name='webhook_deliveries' AND column_name='delivery_guid'`,
            [target],
          )
        ).rowCount,
      ).toBe(0);
    } finally {
      await fixture.admin.query(`DROP SCHEMA IF EXISTS "${target}" CASCADE`);
      rmSync(prefix, { recursive: true, force: true });
    }
  });

  it('fails closed for unknown, mismatched, suspended, archived, and foreign repository bindings', async () => {
    const value = record();
    for (const changed of [
      { ...value, installationId: '999999' },
      { ...value, appId: '999999' },
      { ...value, app: 'planner' as const, appId: '202' },
      { ...value, repositoryId: bindings[2]!.githubRepositoryId },
    ])
      expect(await inbox.accept(changed)).toEqual({ kind: 'unmapped' });
    await fixture.admin.query(
      `UPDATE "${schema}".installations SET suspended_at=now() WHERE id=$1`,
      [bindings[0]!.installationId],
    );
    try {
      expect(await inbox.accept(value)).toEqual({ kind: 'unmapped' });
    } finally {
      await fixture.admin.query(
        `UPDATE "${schema}".installations SET suspended_at=NULL WHERE id=$1`,
        [bindings[0]!.installationId],
      );
    }
    await fixture.admin.query(`UPDATE "${schema}".repositories SET archived=true WHERE id=$1`, [
      bindings[0]!.repositoryId,
    ]);
    try {
      expect(await inbox.accept(value)).toEqual({ kind: 'unmapped' });
    } finally {
      await fixture.admin.query(`UPDATE "${schema}".repositories SET archived=false WHERE id=$1`, [
        bindings[0]!.repositoryId,
      ]);
    }
    expect(
      (
        await fixture.admin.query(
          `SELECT id FROM "${schema}".webhook_deliveries WHERE delivery_id=$1`,
          [value.deliveryId],
        )
      ).rowCount,
    ).toBe(0);
  });

  it('prevents broad-DML runtime credentials from creating or changing trusted routing identity', async () => {
    const binding = bindings[0]!;
    const unboundRepository = randomUUID();
    const legacyInstallation = randomUUID();
    const trustedUnreferencedInstallation = randomUUID();
    const otherOrganization = randomUUID();
    await fixture.admin.query(
      `INSERT INTO "${schema}".organizations (id,tenant_id,github_org_id,login) VALUES ($1,$2,999776,'other-operator-org')`,
      [otherOrganization, binding.tenantId],
    );
    await fixture.admin.query(
      `INSERT INTO "${schema}".installations (id,tenant_id,organization_id,github_installation_id,app_slug) VALUES ($1,$2,$3,888999,'review')`,
      [legacyInstallation, binding.tenantId, binding.organizationId],
    );
    await fixture.admin.query(
      `INSERT INTO "${schema}".installations (id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id) VALUES ($1,$2,$3,999777,'planner','planner',202)`,
      [trustedUnreferencedInstallation, binding.tenantId, binding.organizationId],
    );
    await fixture.admin.query(
      `INSERT INTO "${schema}".repositories (id,tenant_id,organization_id,installation_id,github_repo_id,full_name) VALUES ($1,$2,$3,$4,999888,'unbound/operator')`,
      [unboundRepository, binding.tenantId, binding.organizationId, binding.installationId],
    );
    expect(
      await inbox.accept(
        record({ ...binding, repositoryId: unboundRepository, githubRepositoryId: '999888' }),
      ),
    ).toEqual({ kind: 'unmapped' });
    for (const operation of [
      async () =>
        database.transaction(binding.tenantId, async (q) =>
          q.query(`UPDATE installations SET app_namespace='review',github_app_id=101 WHERE id=$1`, [
            legacyInstallation,
          ]),
        ),
      async () =>
        database.transaction(binding.tenantId, async (q) =>
          q.query(
            `INSERT INTO installations (tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id) VALUES ($1,$2,999999,'review','review',101)`,
            [binding.tenantId, binding.organizationId],
          ),
        ),
      async () =>
        database.transaction(binding.tenantId, async (q) =>
          q.query('UPDATE installations SET organization_id=$1 WHERE id=$2', [
            otherOrganization,
            trustedUnreferencedInstallation,
          ]),
        ),
      async () =>
        database.transaction(binding.tenantId, async (q) =>
          q.query('UPDATE installations SET suspended_at=clock_timestamp() WHERE id=$1', [
            trustedUnreferencedInstallation,
          ]),
        ),
      async () =>
        database.transaction(binding.tenantId, async (q) =>
          q.query('DELETE FROM installations WHERE id=$1', [trustedUnreferencedInstallation]),
        ),
      async () =>
        database.transaction(binding.tenantId, async (q) =>
          q.query('DELETE FROM webhook_installation_routes WHERE installation_id=$1', [
            binding.installationId,
          ]),
        ),
      async () =>
        database.transaction(binding.tenantId, async (q) =>
          q.query('DELETE FROM repository_installation_bindings WHERE repository_id=$1', [
            binding.repositoryId,
          ]),
        ),
      async () =>
        database.transaction(binding.tenantId, async (q) =>
          q.query(
            'UPDATE repository_installation_bindings SET organization_id=organization_id WHERE repository_id=$1',
            [binding.repositoryId],
          ),
        ),
      async () =>
        database.transaction(binding.tenantId, async (q) =>
          q.query(
            `INSERT INTO repository_installation_bindings (tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id) VALUES ($1,$2,$3,$4,'review',101)`,
            [binding.tenantId, unboundRepository, binding.installationId, binding.organizationId],
          ),
        ),
    ])
      await expect(operation()).rejects.toMatchObject({ reason: 'unavailable' });
    await fixture.admin.query(
      `UPDATE "${schema}".installations SET organization_id=$1 WHERE id=$2`,
      [otherOrganization, trustedUnreferencedInstallation],
    );
    expect(
      (
        await fixture.admin.query(
          `SELECT organization_id FROM "${schema}".installations WHERE id=$1`,
          [trustedUnreferencedInstallation],
        )
      ).rows,
    ).toEqual([{ organization_id: otherOrganization }]);
    expect(
      await metadata.resolve(binding.app, binding.appId, binding.githubInstallationId),
    ).toEqual({ tenantId: binding.tenantId, installationId: binding.installationId });
    expect(await metadata.resolve('review', '101', '888999')).toBeUndefined();
    expect(await metadata.resolve('planner', '202', '999777')).toEqual({
      tenantId: binding.tenantId,
      installationId: trustedUnreferencedInstallation,
    });
    await fixture.admin.query(`GRANT SELECT ON "${schema}".webhook_deliveries TO ingress_metadata`);
    try {
      await expect(
        metadata.resolve(binding.app, binding.appId, binding.githubInstallationId),
      ).rejects.toThrow('Ingress metadata unavailable');
    } finally {
      await fixture.admin.query(
        `REVOKE SELECT ON "${schema}".webhook_deliveries FROM ingress_metadata`,
      );
    }
  });

  it('keeps accepted bytes, routing identity and outbox references immutable under broad DML grants', async () => {
    const { value, saved } = await accepted();
    for (const operation of [
      [
        'UPDATE webhook_deliveries SET raw_body=$2 WHERE delivery_id=$1',
        [value.deliveryId, Buffer.from('replacement')],
      ],
      [
        'UPDATE webhook_deliveries SET retained_headers=$2 WHERE delivery_id=$1',
        [value.deliveryId, { 'x-github-event': 'different' }],
      ],
      [
        'UPDATE webhook_deliveries SET payload=$2 WHERE delivery_id=$1',
        [value.deliveryId, { secret: 'replacement' }],
      ],
      [
        'UPDATE webhook_deliveries SET delivery_id=$2 WHERE delivery_id=$1',
        [value.deliveryId, randomUUID()],
      ],
      ['UPDATE webhook_outbox SET id=$2 WHERE id=$1', [saved.referenceId, randomUUID()]],
      ['DELETE FROM webhook_outbox WHERE id=$1', [saved.referenceId]],
      ['DELETE FROM webhook_deliveries WHERE delivery_id=$1', [value.deliveryId]],
    ] as const)
      await expect(
        database.transaction(bindings[0]!.tenantId, async (q) =>
          q.query(operation[0], [...operation[1]]),
        ),
      ).rejects.toMatchObject({ reason: 'unavailable' });
    expect((await inbox.accept(value)).kind).toBe('ready');
  });

  it('protects repository external identity while allowing ordinary tenant branch preferences', async () => {
    const binding = bindings[0]!;
    for (const [sql, values] of [
      ['UPDATE repositories SET github_repo_id=$2 WHERE id=$1', [binding.repositoryId, '999555']],
      ['UPDATE repositories SET full_name=$2 WHERE id=$1', [binding.repositoryId, 'unowned/moved']],
      ['UPDATE repositories SET archived=true WHERE id=$1', [binding.repositoryId]],
    ] as const)
      await expect(
        database.transaction(binding.tenantId, async (q) => q.query(sql, [...values])),
      ).rejects.toMatchObject({ reason: 'unavailable' });
    try {
      expect(
        await database.transaction(
          binding.tenantId,
          async (q) =>
            (
              await q.query(
                "UPDATE repositories SET default_branch='integration-branch' WHERE id=$1 RETURNING default_branch",
                [binding.repositoryId],
              )
            ).rows,
        ),
      ).toEqual([{ default_branch: 'integration-branch' }]);
      expect((await inbox.accept(record(binding))).kind).toBe('ready');
    } finally {
      await database.transaction(binding.tenantId, async (q) =>
        q.query("UPDATE repositories SET default_branch='main' WHERE id=$1", [
          binding.repositoryId,
        ]),
      );
    }
    expect(
      (
        await fixture.admin.query(
          `SELECT github_repo_id,full_name,archived FROM "${schema}".repositories WHERE id=$1`,
          [binding.repositoryId],
        )
      ).rows,
    ).toEqual([
      {
        github_repo_id: binding.githubRepositoryId,
        full_name: 'organization-0/repository',
        archived: false,
      },
    ]);
  });

  it('rejects superuser and migration-owner metadata credentials before resolving a route', async () => {
    const binding = bindings[0]!;
    for (const role of [fixture.admin.options, fixture.worker.options]) {
      const unsafe = openIngressMetadata({
        connectionString: connectionString(String(role.user), String(role.password)),
        schema,
      });
      try {
        await expect(
          unsafe.resolve(binding.app, binding.appId, binding.githubInstallationId),
        ).rejects.toThrow('Ingress metadata unavailable');
      } finally {
        await unsafe.close();
      }
    }
  });

  it('rejects configured-schema ownership after ordinary CREATE is revoked', async () => {
    const previousOwner = String(fixture.worker.options.user).replaceAll('"', '""');
    const direct = new Pool({ connectionString: connectionString('ingress_metadata'), max: 1 });
    try {
      await fixture.admin.query(`ALTER SCHEMA "${schema}" OWNER TO ingress_metadata`);
      await fixture.admin.query(`REVOKE CREATE ON SCHEMA "${schema}" FROM ingress_metadata`);
      expect(
        (
          await direct.query<{ create: boolean }>(
            "SELECT has_schema_privilege(current_user,$1,'CREATE') AS create",
            [schema],
          )
        ).rows[0]?.create,
      ).toBe(false);
      // Ownership still permits restoring the revoked ACL in another session.
      await direct.query(`GRANT CREATE ON SCHEMA "${schema}" TO ingress_metadata`);
      await direct.query(`REVOKE CREATE ON SCHEMA "${schema}" FROM ingress_metadata`);
      await expectMetadataUnavailable();
    } finally {
      await direct.end();
      await fixture.admin.query(`ALTER SCHEMA "${schema}" OWNER TO "${previousOwner}"`);
      await fixture.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO ingress_metadata`);
    }
    expect(
      await metadata.resolve('review', '101', bindings[0]!.githubInstallationId),
    ).toBeDefined();
  });

  it('rejects ownership of a different durable schema even without its CREATE ACL', async () => {
    const ownedSchema = `owned_${randomUUID().replaceAll('-', '')}`;
    const direct = new Pool({ connectionString: connectionString('ingress_metadata'), max: 1 });
    await fixture.admin.query(`CREATE SCHEMA "${ownedSchema}" AUTHORIZATION ingress_metadata`);
    try {
      await fixture.admin.query(`CREATE TABLE "${ownedSchema}".sentinel (id integer)`);
      await fixture.admin.query(`REVOKE CREATE ON SCHEMA "${ownedSchema}" FROM ingress_metadata`);
      await expectMetadataUnavailable();
      // DROP SCHEMA is an inherent owner power even though sentinel has another owner.
      await direct.query(`DROP SCHEMA "${ownedSchema}" CASCADE`);
    } finally {
      await direct.end();
      await fixture.admin.query(`DROP SCHEMA IF EXISTS "${ownedSchema}" CASCADE`);
    }
    expect(
      await metadata.resolve('review', '101', bindings[0]!.githubInstallationId),
    ).toBeDefined();
  });

  it('rejects database ownership with CREATE revoked, including implicit schema-owner authority', async () => {
    const original = await fixture.admin.query<{ owner: string; publicCreate: boolean }>(
      `SELECT d.datdba::regrole::text AS owner,
       has_schema_privilege('pg_database_owner','public','CREATE') AS "publicCreate"
       FROM pg_database d WHERE datname=current_database()`,
    );
    const owner = original.rows[0]!.owner.replaceAll('"', '""');
    const direct = new Pool({ connectionString: connectionString('ingress_metadata'), max: 1 });
    try {
      // Only this file's owned disposable cluster is altered, never a shared database.
      await fixture.admin.query('ALTER DATABASE postgres OWNER TO ingress_metadata');
      await fixture.admin.query('REVOKE CREATE ON DATABASE postgres FROM ingress_metadata');
      await fixture.admin.query('REVOKE CREATE ON SCHEMA public FROM pg_database_owner');
      expect(
        (
          await direct.query<{ create: boolean }>(
            "SELECT has_database_privilege(current_user,current_database(),'CREATE') AS create",
          )
        ).rows[0]?.create,
      ).toBe(false);
      await direct.query('GRANT CREATE ON DATABASE postgres TO ingress_metadata');
      await direct.query('REVOKE CREATE ON DATABASE postgres FROM ingress_metadata');
      await expectMetadataUnavailable();
    } finally {
      await direct.end();
      await fixture.admin.query(`ALTER DATABASE postgres OWNER TO "${owner}"`);
      if (original.rows[0]!.publicCreate)
        await fixture.admin.query('GRANT CREATE ON SCHEMA public TO pg_database_owner');
    }
    expect(
      await metadata.resolve('review', '101', bindings[0]!.githubInstallationId),
    ).toBeDefined();
  });

  it('rejects metadata credentials with payload column access or writable routing grants', async () => {
    const binding = bindings[0]!;
    for (const [grant, revoke] of [
      [
        `GRANT SELECT (raw_body) ON "${schema}".webhook_deliveries TO ingress_metadata`,
        `REVOKE SELECT (raw_body) ON "${schema}".webhook_deliveries FROM ingress_metadata`,
      ],
      [
        `GRANT SELECT ON "${schema}".webhook_deliveries TO ingress_metadata`,
        `REVOKE SELECT ON "${schema}".webhook_deliveries FROM ingress_metadata`,
      ],
      [
        `GRANT UPDATE ON "${schema}".webhook_dispatch_routes TO ingress_metadata`,
        `REVOKE UPDATE ON "${schema}".webhook_dispatch_routes FROM ingress_metadata`,
      ],
      [
        `GRANT UPDATE (due_at) ON "${schema}".webhook_dispatch_routes TO ingress_metadata`,
        `REVOKE UPDATE (due_at) ON "${schema}".webhook_dispatch_routes FROM ingress_metadata`,
      ],
    ]) {
      await fixture.admin.query(grant!);
      try {
        await expect(
          metadata.resolve(binding.app, binding.appId, binding.githubInstallationId),
        ).rejects.toThrow('Ingress metadata unavailable');
      } finally {
        await fixture.admin.query(revoke!);
      }
      // The next pooled checkout must work after removing the unsafe grant.
      expect(
        await metadata.resolve(binding.app, binding.appId, binding.githubInstallationId),
      ).toEqual({ tenantId: binding.tenantId, installationId: binding.installationId });
    }
  });

  it('rejects a metadata role able to invoke a security-definer function', async () => {
    const binding = bindings[0]!;
    await fixture.admin.query(
      `CREATE FUNCTION "${schema}".unsafe_metadata_projection() RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS 'SELECT 1'`,
    );
    try {
      await fixture.admin.query(
        `REVOKE ALL ON FUNCTION "${schema}".unsafe_metadata_projection() FROM PUBLIC`,
      );
      await fixture.admin.query(
        `GRANT EXECUTE ON FUNCTION "${schema}".unsafe_metadata_projection() TO ingress_metadata`,
      );
      await expect(
        metadata.resolve(binding.app, binding.appId, binding.githubInstallationId),
      ).rejects.toThrow('Ingress metadata unavailable');
    } finally {
      await fixture.admin.query(`DROP FUNCTION "${schema}".unsafe_metadata_projection()`);
    }
    expect(
      await metadata.resolve(binding.app, binding.appId, binding.githubInstallationId),
    ).toEqual({ tenantId: binding.tenantId, installationId: binding.installationId });
  });

  it('refuses tenant credentials with table or column access to global routing metadata', async () => {
    for (const [relation, column] of [
      ['webhook_installation_routes', 'routing_tenant'],
      ['webhook_dispatch_routes', 'due_at'],
    ]) {
      for (const privilege of ['SELECT', 'UPDATE', `SELECT (${column})`, `UPDATE (${column})`]) {
        await fixture.admin.query(
          `GRANT ${privilege} ON "${schema}".${relation} TO ingress_tenant`,
        );
        try {
          await expect(
            database.transaction(tenants[0]!, async () => undefined),
          ).rejects.toMatchObject({ reason: 'unsafe_role' });
        } finally {
          await fixture.admin.query(
            `REVOKE ${privilege} ON "${schema}".${relation} FROM ingress_tenant`,
          );
        }
        expect(
          await database.transaction(
            tenants[0]!,
            async (q) => (await q.query('SELECT id FROM tenants')).rows,
          ),
        ).toEqual([{ id: tenants[0] }]);
      }
    }
  });

  it('requires a separate capability for future global metadata instead of implicitly widening tenant credentials', async () => {
    await fixture.admin.query(
      `CREATE TABLE "${schema}".future_ingress_metadata (id uuid PRIMARY KEY)`,
    );
    const check = () =>
      database.transaction(
        tenants[0]!,
        async (q) => (await q.query('SELECT id FROM tenants')).rows,
      );
    try {
      expect(await check()).toEqual([{ id: tenants[0] }]);
      // A new global table must remain inaccessible even if a later provisioning
      // script accidentally grants access; no table-name denylist can prove that.
      for (const privilege of ['SELECT', 'UPDATE (id)']) {
        await fixture.admin.query(
          `GRANT ${privilege} ON "${schema}".future_ingress_metadata TO ingress_tenant`,
        );
        try {
          await expect(check()).rejects.toMatchObject({ reason: 'unsafe_role' });
        } finally {
          await fixture.admin.query(
            `REVOKE ${privilege} ON "${schema}".future_ingress_metadata FROM ingress_tenant`,
          );
        }
        expect(await check()).toEqual([{ id: tenants[0] }]);
      }
    } finally {
      await fixture.admin.query(`DROP TABLE "${schema}".future_ingress_metadata`);
    }
  });

  it('fences stale senders, persists retry timing, and acknowledges only committed queued state', async () => {
    const { value, saved } = await accepted();
    const [first] = await inbox.claim({
      owner: randomUUID(),
      limit: 1,
      leaseMs: 1000,
      reference: { version: 1, id: saved.referenceId },
    });
    expect(first).toMatchObject({ tenantId: bindings[0]!.tenantId, epoch: '1', attempt: 1 });
    expect(
      await inbox.claim({
        owner: randomUUID(),
        limit: 1,
        leaseMs: 1000,
        reference: first!.reference,
      }),
    ).toEqual([]);
    await fixture.admin.query(
      `UPDATE "${schema}".webhook_outbox SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1`,
      [saved.referenceId],
    );
    const [second] = await inbox.claim({
      owner: randomUUID(),
      limit: 1,
      leaseMs: 30000,
      reference: first!.reference,
    });
    expect(second).toMatchObject({ epoch: '2', attempt: 2 });
    expect(await inbox.confirm(first!)).toBe(false);
    expect(await inbox.defer(first!, { delayMs: 10, outcome: 'unknown' })).toBe(false);
    expect(await inbox.defer(second!, { delayMs: 60000, outcome: 'unknown' })).toBe(true);
    expect(await metadata.due(1, saved.referenceId)).toEqual([]);
    const deferred = await fixture.admin.query(
      `SELECT state,attempts,last_outcome,lease_owner,lease_until,next_attempt_at>clock_timestamp()+interval '50 seconds' AS delayed FROM "${schema}".webhook_outbox WHERE id=$1`,
      [saved.referenceId],
    );
    expect(deferred.rows).toEqual([
      {
        state: 'pending',
        attempts: 2,
        last_outcome: 'unknown',
        lease_owner: null,
        lease_until: null,
        delayed: true,
      },
    ]);
    await fixture.admin.query(
      `UPDATE "${schema}".webhook_outbox SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE id=$1`,
      [saved.referenceId],
    );
    const [third] = await inbox.claim({
      owner: randomUUID(),
      limit: 1,
      leaseMs: 30000,
      reference: first!.reference,
    });
    expect(third).toMatchObject({ epoch: '3', attempt: 3 });
    expect(await inbox.confirm(third!)).toBe(true);
    expect(await inbox.confirm(third!)).toBe(false);
    await expect(
      database.transaction(bindings[0]!.tenantId, async (q) =>
        q.query("UPDATE webhook_outbox SET state='pending',queued_at=NULL WHERE id=$1", [
          saved.referenceId,
        ]),
      ),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect(await inbox.accept(value)).toEqual({
      kind: 'ready',
      referenceId: saved.referenceId,
      queued: true,
    });
    expect(await metadata.due(1, saved.referenceId)).toEqual([]);
  });

  it('cancels a database lock wait without acknowledging or corrupting the pending row', async () => {
    const { saved } = await accepted();
    const reference = { version: 1 as const, id: saved.referenceId };
    const controller = new AbortController();
    const blocker = await fixture.admin.connect();
    await blocker.query('BEGIN');
    await blocker.query(`LOCK TABLE "${schema}".webhook_outbox IN ACCESS EXCLUSIVE MODE`);
    try {
      const claim = inbox.claim(
        { owner: randomUUID(), limit: 1, leaseMs: 30000, reference },
        controller.signal,
      );
      const timer = setTimeout(() => controller.abort(), 50);
      try {
        const leases = await claim;
        expect(leases).toHaveLength(0);
        expect(leases.unavailable).toBe(true);
      } finally {
        clearTimeout(timer);
      }
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    const [lease] = await inbox.claim({ owner: randomUUID(), limit: 1, leaseMs: 30000, reference });
    expect(lease).toMatchObject({ reference, epoch: '1', attempt: 1 });
    expect(await inbox.confirm(lease!)).toBe(true);
    await expect(inbox.accept(record(), AbortSignal.abort())).rejects.toThrow(
      'Ingress metadata unavailable',
    );
  });

  it('rotates past a locked full page and returns to it after wraparound', async () => {
    const rows = await Promise.all([accepted(), accepted()]);
    for (const [index, row] of rows.entries())
      await fixture.admin.query(
        `UPDATE "${schema}".webhook_outbox SET next_attempt_at='2000-01-01 00:00:00+00'::timestamptz + $2::integer * interval '1 microsecond' WHERE id=$1`,
        [row.saved.referenceId, index],
      );
    const blocker = await fixture.admin.connect();
    await blocker.query('BEGIN');
    await blocker.query(`SELECT id FROM "${schema}".webhook_outbox WHERE id=$1 FOR UPDATE`, [
      rows[0]!.saved.referenceId,
    ]);
    const isolated = createWebhookInbox(database, metadata);
    const options = { owner: randomUUID(), limit: 1, leaseMs: 30000 };
    try {
      expect(await isolated.claim(options)).toHaveLength(0);
      const [next] = await isolated.claim(options);
      expect(next?.reference.id).toBe(rows[1]!.saved.referenceId);
      expect(await isolated.confirm(next!)).toBe(true);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    // A bounded traversal may encounter other pre-existing routes before wrapping.
    let recovered = false;
    for (let i = 0; i < 100 && !recovered; i++) {
      const leases = await isolated.claim(options);
      for (const lease of leases) {
        if (lease.reference.id === rows[0]!.saved.referenceId) recovered = true;
        await isolated.confirm(lease);
      }
    }
    expect(recovered).toBe(true);
  });

  it('skips a locked route, dispatches other tenants, and recovers the locked route', async () => {
    const rows = await Promise.all([
      accepted(record(bindings[0]!)),
      accepted(record(bindings[2]!)),
      accepted(record(bindings[0]!)),
    ]);
    const ordered = rows.map((row) => row.saved.referenceId).sort();
    const blocker = await fixture.admin.connect();
    await blocker.query('BEGIN');
    await blocker.query(`SELECT id FROM "${schema}".webhook_outbox WHERE id=$1 FOR UPDATE`, [
      ordered[1],
    ]);
    const isolated = createWebhookInbox(database, metadata);
    const sent: string[] = [];
    try {
      const leases = await isolated.claim({ owner: randomUUID(), limit: 100, leaseMs: 30000 });
      for (const lease of leases) {
        if (ordered.includes(lease.reference.id)) {
          sent.push(lease.reference.id);
          expect(await isolated.confirm(lease)).toBe(true);
        }
      }
      expect(sent.sort()).toEqual([ordered[0], ordered[2]]);
    } finally {
      await blocker.query('ROLLBACK');
      blocker.release();
    }
    const [recovered] = await isolated.claim({
      owner: randomUUID(),
      limit: 1,
      leaseMs: 30000,
      reference: { version: 1, id: ordered[1]! },
    });
    expect(recovered?.reference.id).toBe(ordered[1]);
    expect(await isolated.confirm(recovered!)).toBe(true);
  });

  it('validates metadata pool/timeout options fail-closed and preserves committed reads when post-COMMIT reset drops', async () => {
    for (const invalid of [
      { maxConnections: 0 },
      { maxConnections: 21 },
      { maxConnections: 1.5 },
      { queryTimeoutMs: 50 },
      { queryTimeoutMs: 60_001 },
    ]) {
      expect(() =>
        openIngressMetadata({
          connectionString: connectionString('ingress_metadata'),
          schema,
          ...invalid,
        }),
      ).toThrow('Invalid ingress metadata configuration');
    }

    const upstreamPath = join(
      String(fixture.worker.options.host),
      `.s.PGSQL.${String(fixture.worker.options.port)}`,
    );
    const dir = await mkdtemp(join(tmpdir(), 'ctrmx-'));
    const listenPath = join(dir, `.s.PGSQL.${String(fixture.worker.options.port)}`);
    const sockets = new Set<Socket>();
    const timers = new Set<ReturnType<typeof setTimeout>>();
    let dropIntercepted = 0;
    let commitAbortIntercepted = 0;
    let mode: 'drop-discard' | 'delay-commit-response' | 'passthrough' = 'drop-discard';
    const commitAbort = new AbortController();
    const server = createServer((clientSocket) => {
      sockets.add(clientSocket);
      const serverSocket = createConnection(upstreamPath);
      sockets.add(serverSocket);
      let startupDone = false;
      let sawServerCommit = false;
      let holdingServerFrames = false;
      const heldServerFrames: Buffer[] = [];
      let clientBuffer = Buffer.alloc(0);
      let serverBuffer = Buffer.alloc(0);
      const socketTimers = new Set<ReturnType<typeof setTimeout>>();
      const cancelSocketTimers = () => {
        for (const timer of socketTimers) {
          clearTimeout(timer);
          timers.delete(timer);
        }
        socketTimers.clear();
      };
      const closeBoth = () => {
        cancelSocketTimers();
        clientSocket.destroy();
        serverSocket.destroy();
      };
      clientSocket.once('close', () => {
        cancelSocketTimers();
        sockets.delete(clientSocket);
        serverSocket.destroy();
      });
      serverSocket.once('close', () => {
        cancelSocketTimers();
        sockets.delete(serverSocket);
        clientSocket.destroy();
      });
      clientSocket.on('error', closeBoth);
      serverSocket.on('error', closeBoth);
      serverSocket.on('data', (chunk: Buffer) => {
        serverBuffer = Buffer.concat([serverBuffer, chunk]);
        while (serverBuffer.length >= 5) {
          const type = serverBuffer[0]!;
          const length = serverBuffer.readInt32BE(1);
          if (serverBuffer.length < 1 + length) break;
          const frame = Buffer.from(serverBuffer.subarray(0, 1 + length));
          serverBuffer = serverBuffer.subarray(1 + length);
          const isCommitComplete =
            type === 0x43 && frame.subarray(5).toString('utf8') === 'COMMIT\0';
          if (isCommitComplete) sawServerCommit = true;
          if (
            mode === 'delay-commit-response' &&
            isCommitComplete &&
            commitAbortIntercepted === 0
          ) {
            commitAbortIntercepted++;
            holdingServerFrames = true;
            heldServerFrames.push(frame);
            commitAbort.abort();
            const timer = setTimeout(() => {
              timers.delete(timer);
              socketTimers.delete(timer);
              holdingServerFrames = false;
              for (const pending of heldServerFrames.splice(0)) {
                if (!clientSocket.destroyed) clientSocket.write(pending);
              }
            }, 250);
            timers.add(timer);
            socketTimers.add(timer);
            continue;
          }
          if (holdingServerFrames) {
            heldServerFrames.push(frame);
            continue;
          }
          if (!clientSocket.destroyed) clientSocket.write(frame);
        }
      });
      clientSocket.on('data', (chunk: Buffer) => {
        clientBuffer = Buffer.concat([clientBuffer, chunk]);
        if (!startupDone) {
          if (clientBuffer.length < 4) return;
          const startupLength = clientBuffer.readInt32BE(0);
          if (clientBuffer.length < startupLength) return;
          const startupFrame = Buffer.from(clientBuffer.subarray(0, startupLength));
          clientBuffer = clientBuffer.subarray(startupLength);
          startupDone = true;
          if (!serverSocket.destroyed) serverSocket.write(startupFrame);
        }
        while (clientBuffer.length >= 5) {
          const type = clientBuffer[0]!;
          const length = clientBuffer.readInt32BE(1);
          if (clientBuffer.length < 1 + length) break;
          const frame = Buffer.from(clientBuffer.subarray(0, 1 + length));
          clientBuffer = clientBuffer.subarray(1 + length);
          const queryText = type === 0x51 ? frame.subarray(5).toString('utf8') : '';
          if (
            mode === 'drop-discard' &&
            sawServerCommit &&
            dropIntercepted === 0 &&
            queryText === 'DISCARD ALL\0'
          ) {
            dropIntercepted++;
            closeBoth();
            return;
          }
          if (!serverSocket.destroyed) serverSocket.write(frame);
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(listenPath, resolve);
    });
    const proxyUrl = new URL(connectionString('ingress_metadata'));
    proxyUrl.searchParams.set('host', dir);
    const resilient = openIngressMetadata({
      connectionString: proxyUrl.toString(),
      schema,
      maxConnections: 4,
      queryTimeoutMs: 4500,
    });
    try {
      const binding = bindings[0]!;
      const resolved = await resilient.resolve(
        binding.app,
        binding.appId,
        binding.githubInstallationId,
      );
      expect(resolved).toEqual({
        tenantId: binding.tenantId,
        installationId: binding.installationId,
      });
      expect(dropIntercepted).toBe(1);
      // Caller AbortSignal firing while COMMIT acknowledgment is in flight must not discard the committed read.
      mode = 'delay-commit-response';
      expect(
        await resilient.resolve(
          binding.app,
          binding.appId,
          binding.githubInstallationId,
          commitAbort.signal,
        ),
      ).toEqual({
        tenantId: binding.tenantId,
        installationId: binding.installationId,
      });
      expect(commitAbortIntercepted).toBe(1);
      // Follow-up query recovers cleanly on a fresh pooled connection.
      mode = 'passthrough';
      expect(
        await resilient.resolve(binding.app, binding.appId, binding.githubInstallationId),
      ).toEqual({
        tenantId: binding.tenantId,
        installationId: binding.installationId,
      });
    } finally {
      for (const timer of timers) clearTimeout(timer);
      await resilient.close();
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
