import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bindAgentManifestToRun } from '../src/agent-manifest-binding.js';
import { canonicalManifest } from '../src/agent-manifest-canonical.js';
import { createAgentManifestRegistry } from '../src/agent-manifest-registry.js';
import { runMigrations } from '../src/migrations.js';
import { assertTenantRole } from '../src/tenant-database.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';
import { insertStep, matrixSteps } from './support/tenant-table-matrix-fixtures.js';

const enabled = process.env['CTR_FIXTURE_TESTS'] === '1';
describe.skipIf(!enabled)('manifest run binding and permanent retention', () => {
  let fixture: DisposablePostgres;
  let tenant: string;
  let runId: string;
  let reservationId: string;
  let schema: string;
  const role = `binding_${randomUUID().replaceAll('-', '')}`;
  const password = randomUUID();
  let tenantPool: Pool;
  let registry: ReturnType<typeof createAgentManifestRegistry>;
  const example = () =>
    JSON.parse(
      readFileSync(
        new URL('../../../schemas/examples/agent-dedicated.v1.json', import.meta.url),
        'utf8',
      ),
    ) as Record<string, unknown>;
  beforeAll(async () => {
    fixture = await startDisposablePostgres();
    schema = fixture.schema;
    await runMigrations(fixture.worker, {
      directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
      schema,
    });
    registry = createAgentManifestRegistry(fixture.worker, { schema, registrar: 'fixture' });
    tenant = randomUUID();
    const steps = matrixSteps(tenant, 310001);
    const selected = new Set([
      'tenants',
      'organizations',
      'installations',
      'repositories',
      'pull_requests',
      'commit_snapshots',
      'review_runs',
      'usage_ledger_accounts',
      'usage_reservations',
    ]);
    const client = await fixture.admin.connect();
    try {
      await client.query(`SET search_path TO "${schema}"`);
      for (const step of steps) if (selected.has(step.table)) await client.query(insertStep(step));
      runId = String(steps.find((s) => s.table === 'review_runs')!.row['id']);
      reservationId = String(steps.find((s) => s.table === 'usage_reservations')!.row['id']);
    } finally {
      client.release();
    }
    await fixture.admin.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}'`);
    await fixture.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`);
    await fixture.admin.query(
      `GRANT SELECT, INSERT, UPDATE ON "${schema}".review_run_agents TO "${role}"`,
    );
    await fixture.admin.query(`GRANT SELECT, UPDATE ON "${schema}".review_runs TO "${role}"`);
    await fixture.admin.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON "${schema}".model_invocations TO "${role}"`,
    );
    await fixture.admin.query(`GRANT SELECT, INSERT ON "${schema}".usage_events TO "${role}"`);
    await fixture.admin.query(
      `GRANT SELECT, UPDATE ON "${schema}".usage_reservations TO "${role}"`,
    );
    tenantPool = new Pool({ ...fixture.worker.options, user: role, password });
  }, 30000);
  afterAll(async () => {
    await tenantPool?.end();
    await fixture?.close();
  });
  async function transaction<T>(
    fn: (client: PoolClient) => Promise<T>,
    asTenant = tenant,
  ): Promise<T> {
    const client = await fixture.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path TO pg_catalog, "${schema}", pg_temp`);
      await client.query(`SET LOCAL ROLE "${role}"`);
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [asTenant]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }
  it('keeps trigger functions and global catalog inaccessible to a checked tenant role', async () => {
    const client = await tenantPool.connect();
    try {
      await expect(assertTenantRole(client, schema)).resolves.toBeUndefined();
    } finally {
      client.release();
    }
  });
  it('reverses an unused migration, backfills existing run references, and refuses to erase retained history', async () => {
    const record = await registry.register({ ...example(), key: 'binding-backfill' });
    const invocationRecord = await registry.register({ ...example(), key: 'invocation-backfill' });
    const down = readFileSync(
      new URL('../migrations/0055_agent_manifest_retention.down.sql', import.meta.url),
      'utf8',
    );
    const up = readFileSync(
      new URL('../migrations/0055_agent_manifest_retention.sql', import.meta.url),
      'utf8',
    );
    const client = await fixture.worker.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path TO "${schema}", public`);
      await client.query(down);
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
      await client.query(
        `INSERT INTO review_run_agents(tenant_id,review_run_id,agent_manifest_id,stage,status) VALUES ($1,$2,$3,'review','pending')`,
        [tenant, runId, record.id],
      );
      await client.query(
        `INSERT INTO model_invocations(tenant_id,reservation_id,review_run_id,agent_manifest_id,provider,model,input_tokens,output_tokens,cost_micros,status,idempotency_key) VALUES ($1,$2,$3,$4,'mock','model',0,0,0,'completed',$5)`,
        [tenant, reservationId, runId, invocationRecord.id, `legacy-invocation:${randomUUID()}`],
      );
      await client.query(up);
      expect(
        (await client.query<{ row_security: string }>('SHOW row_security')).rows[0]?.row_security,
      ).toBe('on');
      await client.query('COMMIT');
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path TO "${schema}", public`);
      await expect(client.query(down)).rejects.toThrow('cannot remove manifest retention');
      await client.query('ROLLBACK');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    const pins = await fixture.admin.query(
      `SELECT 1 FROM "${schema}".agent_manifest_retention WHERE agent_manifest_id=$1`,
      [record.id],
    );
    expect(pins.rowCount).toBe(1);
    const invocationPins = await fixture.admin.query(
      `SELECT 1 FROM "${schema}".agent_manifest_retention WHERE agent_manifest_id=$1`,
      [invocationRecord.id],
    );
    expect(invocationPins.rowCount).toBe(1);
    await fixture.admin.query(
      `DELETE FROM "${schema}".model_invocations WHERE agent_manifest_id=$1`,
      [invocationRecord.id],
    );
    await expect(
      fixture.admin.query(`UPDATE "${schema}".agent_manifests SET name='changed' WHERE id=$1`, [
        invocationRecord.id,
      ]),
    ).rejects.toThrow('immutable');
    await expect(
      fixture.admin.query(
        `DELETE FROM "${schema}".agent_manifest_retention WHERE agent_manifest_id=$1`,
        [record.id],
      ),
    ).rejects.toThrow('retention is immutable');
    await expect(
      fixture.admin.query(`TRUNCATE "${schema}".agent_manifest_retention`),
    ).rejects.toThrow('retention is immutable');
    const rls = await fixture.admin.query(
      `SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid=$1::regclass`,
      [`"${schema}".review_run_agents`],
    );
    expect(rls.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
    const invocationRls = await fixture.admin.query(
      `SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid=$1::regclass`,
      [`"${schema}".model_invocations`],
    );
    expect(invocationRls.rows[0]).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
  });
  it('reuses a legacy-key binding across concurrent retries', async () => {
    const record = await registry.register({ ...example(), key: 'binding-legacy' });
    const inserted = await fixture.admin.query<{ id: string }>(
      `INSERT INTO "${schema}".review_run_agents(tenant_id,review_run_id,agent_manifest_id,stage,status,idempotency_key) VALUES ($1,$2,$3,'review','pending',$4) RETURNING id`,
      [tenant, runId, record.id, `legacy:${randomUUID()}`],
    );
    const input = {
      tenantId: tenant,
      runId,
      stage: 'review',
      key: record.key,
      version: record.version,
    };
    const results = await Promise.all([
      transaction((q) => bindAgentManifestToRun(q, registry, input)),
      transaction((q) => bindAgentManifestToRun(q, registry, input)),
    ]);
    expect(results.map((result) => result.runAgentId)).toEqual([
      inserted.rows[0]!.id,
      inserted.rows[0]!.id,
    ]);
    const count = await fixture.admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM "${schema}".review_run_agents WHERE tenant_id=$1 AND review_run_id=$2 AND agent_manifest_id=$3 AND stage='review'`,
      [tenant, runId, record.id],
    );
    expect(count.rows[0]!.n).toBe(1);
  });
  it('retains a direct model invocation without a run-agent row after invocation deletion', async () => {
    const record = await registry.register({ ...example(), key: 'invocation-direct' });
    const id = randomUUID();
    await transaction((q) =>
      q.query(
        `INSERT INTO model_invocations(id,tenant_id,reservation_id,review_run_id,agent_manifest_id,provider,model,input_tokens,output_tokens,cost_micros,status,idempotency_key) VALUES ($1,$2,$3,$4,$5,'mock','model',0,0,0,'completed',$6)`,
        [id, tenant, reservationId, runId, record.id, `direct:${id}`],
      ),
    );
    const bindings = await fixture.admin.query(
      `SELECT 1 FROM "${schema}".review_run_agents WHERE agent_manifest_id=$1`,
      [record.id],
    );
    expect(bindings.rowCount).toBe(0);
    // Catalog writer can read tenant tables, but its RLS context cannot see this use.
    const blindRole = `blind_${randomUUID().replaceAll('-', '')}`;
    await fixture.admin.query(`CREATE ROLE "${blindRole}" NOLOGIN`);
    try {
      await fixture.admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${blindRole}"`);
      await fixture.admin.query(
        `GRANT SELECT, UPDATE ON "${schema}".agent_manifests TO "${blindRole}"`,
      );
      await fixture.admin.query(
        `GRANT SELECT ON "${schema}".review_run_agents, "${schema}".agent_configurations, "${schema}".fusion_group_members, "${schema}".findings, "${schema}".finding_votes, "${schema}".model_invocations TO "${blindRole}"`,
      );
      const blind = await fixture.admin.connect();
      try {
        await blind.query('BEGIN');
        await blind.query(`SET LOCAL ROLE "${blindRole}"`);
        await blind.query("SELECT set_config('app.tenant_id',$1,true)", [randomUUID()]);
        await expect(
          blind.query(`UPDATE "${schema}".agent_manifests SET name=name WHERE id=$1`, [record.id]),
        ).rejects.toThrow('immutable');
        await blind.query('ROLLBACK');
      } finally {
        blind.release();
      }
    } finally {
      await fixture.admin.query(`DROP OWNED BY "${blindRole}"`);
      await fixture.admin.query(`DROP ROLE "${blindRole}"`);
    }
    await fixture.admin.query(`DELETE FROM "${schema}".model_invocations WHERE id=$1`, [id]);
    await expect(
      fixture.admin.query(`UPDATE "${schema}".agent_manifests SET name='changed' WHERE id=$1`, [
        record.id,
      ]),
    ).rejects.toThrow('immutable');
  });
  it('serializes concurrent first bindings and rejects ambiguous legacy duplicates', async () => {
    const record = await registry.register({ ...example(), key: 'binding-concurrent' });
    const input = {
      tenantId: tenant,
      runId,
      stage: 'review',
      key: record.key,
      version: record.version,
    };
    const results = await Promise.all([
      transaction((q) => bindAgentManifestToRun(q, registry, input)),
      transaction((q) => bindAgentManifestToRun(q, registry, input)),
    ]);
    expect(results[0]!.runAgentId).toBe(results[1]!.runAgentId);
    const duplicate = await registry.register({ ...example(), key: 'binding-ambiguous' });
    // Simulate duplicates retained from before migration 0055.
    await fixture.admin.query(
      `ALTER TABLE "${schema}".review_run_agents DISABLE TRIGGER review_run_agents_no_duplicate_binding`,
    );
    try {
      await fixture.admin.query(
        `INSERT INTO "${schema}".review_run_agents(tenant_id,review_run_id,agent_manifest_id,stage,status,idempotency_key) VALUES ($1,$2,$3,'review','pending',$4),($1,$2,$3,'review','pending',$5)`,
        [tenant, runId, duplicate.id, randomUUID(), randomUUID()],
      );
    } finally {
      await fixture.admin.query(
        `ALTER TABLE "${schema}".review_run_agents ENABLE TRIGGER review_run_agents_no_duplicate_binding`,
      );
    }
    await expect(
      transaction((q) => bindAgentManifestToRun(q, registry, { ...input, key: duplicate.key })),
    ).rejects.toMatchObject({ reason: 'binding_mismatch' });
  });
  it('serializes direct legacy-key insertion against an in-flight helper', async () => {
    const record = await registry.register({ ...example(), key: 'binding-mixed-writers' });
    const caller = await fixture.admin.connect();
    const writer = await tenantPool.connect();
    try {
      await caller.query('BEGIN');
      await caller.query(`SET LOCAL search_path TO pg_catalog, "${schema}", pg_temp`);
      await caller.query(`SET LOCAL ROLE "${role}"`);
      await caller.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
      await bindAgentManifestToRun(caller, registry, {
        tenantId: tenant,
        runId,
        stage: 'review',
        key: record.key,
        version: record.version,
      });
      await writer.query('BEGIN');
      await writer.query(`SET LOCAL search_path TO pg_catalog, "${schema}", pg_temp`);
      await writer.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
      const pid = (await writer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!
        .pid;
      const pending = writer
        .query(
          `INSERT INTO "${schema}".review_run_agents(tenant_id,review_run_id,agent_manifest_id,stage,status,idempotency_key) VALUES ($1,$2,$3,'review','pending',$4)`,
          [tenant, runId, record.id, `legacy:${randomUUID()}`],
        )
        .then(
          () => 'inserted',
          (e: Error) => e.message,
        );
      let blocked = false;
      for (let i = 0; i < 100 && !blocked; i++) {
        const state = await fixture.admin.query<{ waiting: boolean }>(
          "SELECT wait_event_type='Lock' AS waiting FROM pg_stat_activity WHERE pid=$1",
          [pid],
        );
        blocked = state.rows[0]?.waiting === true;
        if (!blocked) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
      await caller.query('COMMIT');
      expect(await pending).toContain('duplicate run agent binding');
      const rows = await fixture.admin.query(
        `SELECT 1 FROM "${schema}".review_run_agents WHERE tenant_id=$1 AND review_run_id=$2 AND agent_manifest_id=$3`,
        [tenant, runId, record.id],
      );
      expect(rows.rowCount).toBe(1);
    } finally {
      await caller.query('ROLLBACK');
      await writer.query('ROLLBACK');
      caller.release();
      writer.release();
    }
  });
  it('a helper waiting on a direct writer reuses its legacy-key binding', async () => {
    const record = await registry.register({ ...example(), key: 'binding-direct-first' });
    const writer = await tenantPool.connect();
    const caller = await tenantPool.connect();
    try {
      for (const client of [writer, caller]) {
        await client.query('BEGIN');
        await client.query(`SET LOCAL search_path TO pg_catalog, "${schema}", pg_temp`);
        await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
      }
      const inserted = await writer.query<{ id: string }>(
        `INSERT INTO review_run_agents(tenant_id,review_run_id,agent_manifest_id,stage,status,idempotency_key) VALUES ($1,$2,$3,'review','pending',$4) RETURNING id`,
        [tenant, runId, record.id, `legacy:${randomUUID()}`],
      );
      const pid = (await caller.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!
        .pid;
      const pending = bindAgentManifestToRun(caller, registry, {
        tenantId: tenant,
        runId,
        stage: 'review',
        key: record.key,
        version: record.version,
      });
      let blocked = false;
      for (let i = 0; i < 100 && !blocked; i++) {
        const state = await fixture.admin.query<{ waiting: boolean }>(
          "SELECT wait_event_type='Lock' AS waiting FROM pg_stat_activity WHERE pid=$1",
          [pid],
        );
        blocked = state.rows[0]?.waiting === true;
        if (!blocked) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
      await writer.query('COMMIT');
      expect((await pending).runAgentId).toBe(inserted.rows[0]!.id);
      await caller.query('COMMIT');
    } finally {
      await writer.query('ROLLBACK');
      await caller.query('ROLLBACK');
      writer.release();
      caller.release();
    }
  });
  it('pins direct model invocations atomically across rollback and conflict', async () => {
    const existing = await registry.register({ ...example(), key: 'invocation-conflict-existing' });
    const candidate = await registry.register({ ...example(), key: 'invocation-conflict-unused' });
    const rolled = await registry.register({ ...example(), key: 'invocation-rollback' });
    const key = randomUUID();
    const insert = (q: PoolClient, manifestId: string, idempotencyKey: string) =>
      q.query(
        `INSERT INTO model_invocations(tenant_id,reservation_id,agent_manifest_id,provider,model,input_tokens,output_tokens,cost_micros,status,idempotency_key) VALUES ($1,$2,$3,'mock','model',0,0,0,'completed',$4) ON CONFLICT (tenant_id,idempotency_key) DO NOTHING`,
        [tenant, reservationId, manifestId, idempotencyKey],
      );
    await transaction((q) => insert(q, existing.id, key));
    await transaction((q) => insert(q, candidate.id, key));
    await expect(
      transaction(async (q) => {
        await insert(q, rolled.id, randomUUID());
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    const pins = await fixture.admin.query<{ agent_manifest_id: string }>(
      `SELECT agent_manifest_id FROM "${schema}".agent_manifest_retention WHERE agent_manifest_id = ANY($1::uuid[])`,
      [[existing.id, candidate.id, rolled.id]],
    );
    expect(pins.rows.map((r) => r.agent_manifest_id)).toEqual([existing.id]);
  });
  it('rejects a catalog writer already waiting on an in-flight direct invocation', async () => {
    const record = await registry.register({ ...example(), key: 'invocation-waiting-writer' });
    const caller = await fixture.admin.connect();
    const writer = await fixture.admin.connect();
    try {
      await caller.query('BEGIN');
      await caller.query(`SET LOCAL search_path TO pg_catalog, "${schema}", pg_temp`);
      await caller.query(`SET LOCAL ROLE "${role}"`);
      await caller.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
      await caller.query(
        `INSERT INTO model_invocations(tenant_id,reservation_id,review_run_id,agent_manifest_id,provider,model,input_tokens,output_tokens,cost_micros,status,idempotency_key) VALUES ($1,$2,$3,$4,'mock','model',0,0,0,'completed',$5)`,
        [tenant, reservationId, runId, record.id, randomUUID()],
      );
      const pid = (await writer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!
        .pid;
      const pending = writer
        .query(`UPDATE "${schema}".agent_manifests SET name='changed' WHERE id=$1`, [record.id])
        .then(
          () => 'updated',
          (e: Error) => e.message,
        );
      let blocked = false;
      for (let i = 0; i < 100 && !blocked; i++) {
        const state = await fixture.admin.query<{ waiting: boolean }>(
          "SELECT wait_event_type='Lock' AS waiting FROM pg_stat_activity WHERE pid=$1",
          [pid],
        );
        blocked = state.rows[0]?.waiting === true;
        if (!blocked) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
      await caller.query('COMMIT');
      expect(await pending).toContain('immutable');
    } finally {
      await caller.query('ROLLBACK');
      caller.release();
      writer.release();
    }
  });
  it('binds idempotently and remains immutable after the run-agent is deleted', async () => {
    const doc = { ...example(), key: 'binding-retained' };
    const record = await registry.register(doc);
    const input = {
      tenantId: tenant,
      runId,
      stage: 'review',
      key: record.key,
      version: record.version,
    };
    const first = await transaction((q) => bindAgentManifestToRun(q, registry, input));
    expect((await transaction((q) => bindAgentManifestToRun(q, registry, input))).runAgentId).toBe(
      first.runAgentId,
    );
    await expect(
      fixture.admin.query(`UPDATE "${schema}".review_run_agents SET stage='changed' WHERE id=$1`, [
        first.runAgentId,
      ]),
    ).rejects.toThrow('binding is immutable');
    await fixture.admin.query(`DELETE FROM "${schema}".review_run_agents WHERE id=$1`, [
      first.runAgentId,
    ]);
    await expect(
      fixture.admin.query(`UPDATE "${schema}".agent_manifests SET name='changed' WHERE id=$1`, [
        record.id,
      ]),
    ).rejects.toThrow('immutable');
    await expect(
      fixture.admin.query(`DELETE FROM "${schema}".agent_manifests WHERE id=$1`, [record.id]),
    ).rejects.toThrow();
    await expect(
      transaction((q) => q.query(`SELECT * FROM "${schema}".agent_manifest_retention`)),
    ).rejects.toMatchObject({ code: '42501' });
  });
  it('serializes a catalog writer until binding commits', async () => {
    const record = await registry.register({ ...example(), key: 'binding-lock' });
    await transaction(async (q) => {
      await bindAgentManifestToRun(q, registry, {
        tenantId: tenant,
        runId,
        stage: 'review',
        key: record.key,
        version: record.version,
      });
      const writer = await fixture.admin.connect();
      try {
        await writer.query('BEGIN');
        await writer.query("SET LOCAL lock_timeout='200ms'");
        await expect(
          writer.query(`UPDATE "${schema}".agent_manifests SET name='changed' WHERE id=$1`, [
            record.id,
          ]),
        ).rejects.toMatchObject({ code: '55P03' });
        await writer.query('ROLLBACK');
      } finally {
        writer.release();
      }
    });
    await expect(
      fixture.admin.query(`UPDATE "${schema}".agent_manifests SET name='changed' WHERE id=$1`, [
        record.id,
      ]),
    ).rejects.toThrow('immutable');
  });
  it('a writer already waiting on a binding sees the committed retention marker', async () => {
    const record = await registry.register({ ...example(), key: 'binding-waiting-writer' });
    const tenantClient = await fixture.admin.connect();
    const writer = await fixture.admin.connect();
    try {
      await tenantClient.query('BEGIN');
      await tenantClient.query(`SET LOCAL search_path TO pg_catalog, "${schema}", pg_temp`);
      await tenantClient.query(`SET LOCAL ROLE "${role}"`);
      await tenantClient.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
      await bindAgentManifestToRun(tenantClient, registry, {
        tenantId: tenant,
        runId,
        stage: 'review',
        key: record.key,
        version: record.version,
      });
      const pid = (await writer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!
        .pid;
      const pending = writer
        .query(`UPDATE "${schema}".agent_manifests SET name='changed' WHERE id=$1`, [record.id])
        .then(
          () => 'updated',
          (e: Error) => e.message,
        );
      let blocked = false;
      for (let i = 0; i < 100 && !blocked; i++) {
        const state = await fixture.admin.query<{ waiting: boolean }>(
          "SELECT wait_event_type='Lock' AS waiting FROM pg_stat_activity WHERE pid=$1",
          [pid],
        );
        blocked = state.rows[0]?.waiting === true;
        if (!blocked) await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
      await tenantClient.query('COMMIT');
      expect(await pending).toContain('immutable');
    } finally {
      await tenantClient.query('ROLLBACK');
      tenantClient.release();
      writer.release();
    }
  });
  it('does not retain a different manifest when an idempotency key conflicts', async () => {
    const existing = await registry.register({ ...example(), key: 'binding-existing' });
    const candidate = await registry.register({ ...example(), key: 'binding-unused' });
    const binding = await transaction((q) =>
      bindAgentManifestToRun(q, registry, {
        tenantId: tenant,
        runId,
        stage: 'review',
        key: existing.key,
        version: existing.version,
      }),
    );
    await transaction(async (q) => {
      const prior = await q.query<{ idempotency_key: string }>(
        'SELECT idempotency_key FROM review_run_agents WHERE id=$1',
        [binding.runAgentId],
      );
      await q.query(
        `INSERT INTO review_run_agents(tenant_id,review_run_id,agent_manifest_id,stage,status,idempotency_key) VALUES ($1,$2,$3,'other','pending',$4) ON CONFLICT (tenant_id,idempotency_key) DO NOTHING`,
        [tenant, runId, candidate.id, prior.rows[0]!.idempotency_key],
      );
    });
    const pins = await fixture.admin.query(
      `SELECT 1 FROM "${schema}".agent_manifest_retention WHERE agent_manifest_id=$1`,
      [candidate.id],
    );
    expect(pins.rowCount).toBe(0);
  });
  it('rejects stale-snapshot transactions and denies trigger function execution to tenants', async () => {
    const record = await registry.register({ ...example(), key: 'binding-isolation' });
    const client = await fixture.admin.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await expect(
        client.query(`UPDATE "${schema}".agent_manifests SET name='changed' WHERE id=$1`, [
          record.id,
        ]),
      ).rejects.toThrow('read committed');
      await client.query('ROLLBACK');
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await client.query(`SET LOCAL search_path TO pg_catalog, "${schema}", pg_temp`);
      await client.query(`SET LOCAL ROLE "${role}"`);
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
      await expect(
        client.query(
          'INSERT INTO review_run_agents(tenant_id,review_run_id,agent_manifest_id,stage,status) VALUES ($1,$2,$3,$4,$5)',
          [tenant, runId, record.id, 'review', 'pending'],
        ),
      ).rejects.toThrow('read committed');
      await client.query('ROLLBACK');
      const privileges = await fixture.admin.query(
        `SELECT has_function_privilege($1, $2, 'EXECUTE') AS allowed`,
        [role, `"${schema}".retain_run_agent_manifest()`],
      );
      expect(privileges.rows[0].allowed).toBe(false);
    } finally {
      client.release();
    }
  });
  it('rejects a trigger attached outside its owning schema even if execute were granted', async () => {
    const foreign = `foreign_${randomUUID().replaceAll('-', '')}`;
    try {
      await fixture.admin.query(`CREATE SCHEMA "${foreign}"`);
      await fixture.admin.query(
        `CREATE TABLE "${foreign}".review_run_agents (agent_manifest_id uuid)`,
      );
      await fixture.admin.query(
        `CREATE TRIGGER spoof BEFORE INSERT ON "${foreign}".review_run_agents FOR EACH ROW EXECUTE FUNCTION "${schema}".retain_run_agent_manifest()`,
      );
      await expect(
        fixture.admin.query(`INSERT INTO "${foreign}".review_run_agents VALUES ($1)`, [
          randomUUID(),
        ]),
      ).rejects.toThrow('invalid retention trigger target');
    } finally {
      await fixture.admin.query(`DROP SCHEMA IF EXISTS "${foreign}" CASCADE`);
    }
  });
  it('rejects cross-tenant binding and rolls back retention', async () => {
    const record = await registry.register({ ...example(), key: 'binding-foreign' });
    const other = randomUUID();
    await expect(
      transaction(
        (q) =>
          bindAgentManifestToRun(q, registry, {
            tenantId: other,
            runId,
            stage: 'review',
            key: record.key,
            version: record.version,
          }),
        other,
      ),
    ).rejects.toThrow();
    const pins = await fixture.admin.query(
      `SELECT 1 FROM "${schema}".agent_manifest_retention WHERE agent_manifest_id=$1`,
      [record.id],
    );
    expect(pins.rowCount).toBe(0);
  });
  it('detects mutation between initial load and lock and rolls back the binding', async () => {
    const record = await registry.register({ ...example(), key: 'binding-race' });
    let calls = 0;
    const racing = {
      load: async (ref: { key: string; version: string }) => {
        const result = await registry.load(ref);
        if (++calls === 1) {
          const changed = { ...example(), key: 'binding-race', name: 'Changed' };
          const encoded = canonicalManifest(changed);
          await fixture.admin.query(
            `UPDATE "${schema}".agent_manifests SET name=$1, document=$2::jsonb, checksum=$3 WHERE id=$4`,
            ['Changed', encoded.canonical, encoded.checksum, record.id],
          );
        }
        return result;
      },
    };
    await expect(
      transaction((q) =>
        bindAgentManifestToRun(q, racing, {
          tenantId: tenant,
          runId,
          stage: 'review',
          key: record.key,
          version: record.version,
        }),
      ),
    ).rejects.toMatchObject({ reason: 'binding_mismatch' });
    const pins = await fixture.admin.query(
      `SELECT 1 FROM "${schema}".agent_manifest_retention WHERE agent_manifest_id=$1`,
      [record.id],
    );
    expect(pins.rowCount).toBe(0);
  });
});
