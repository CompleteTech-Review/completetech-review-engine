import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool, type QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

  afterAll(async () => {
    await Promise.all([database?.close(), metadata?.close()]);
    await fixture?.close();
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

  it('persists one delivery and outbox under concurrent replay and preserves app-qualified GUID identity', async () => {
    const value = record();
    const results = await Promise.all(Array.from({ length: 4 }, () => inbox.accept(value)));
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
      ).toEqual(['0023']);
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
      } finally {
        rmSync(prefixDirectory, { recursive: true, force: true });
      }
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
});
