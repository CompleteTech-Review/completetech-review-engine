import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrations.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';
import { insertStep, matrixSteps } from './support/tenant-table-matrix-fixtures.js';

const enabled = process.env['CTR_FIXTURE_TESTS'] === '1';
describe.skipIf(!enabled)('fusion group attribution', () => {
  let fixture: DisposablePostgres;
  let schema: string;
  const tenant = randomUUID();
  const otherTenant = randomUUID();
  const role = `fusion_${randomUUID().replaceAll('-', '')}`;
  let run: string;
  let otherRun: string;
  let foreignRun: string;
  let manifest: string;
  let nonMember: string;
  let group: string;
  let foreignGroup: string;
  const up = readFileSync(
    new URL('../migrations/0061_fusion_group_attribution.sql', import.meta.url),
    'utf8',
  );
  const down = readFileSync(
    new URL('../migrations/0061_fusion_group_attribution.down.sql', import.meta.url),
    'utf8',
  );
  beforeAll(async () => {
    fixture = await startDisposablePostgres();
    schema = fixture.schema;
    await runMigrations(fixture.worker, {
      directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
      schema,
    });
    const selected = new Set([
      'agent_manifests',
      'tenants',
      'organizations',
      'installations',
      'repositories',
      'pull_requests',
      'commit_snapshots',
      'review_runs',
    ]);
    const client = await fixture.admin.connect();
    try {
      await client.query(`SET search_path TO "${schema}", public`);
      for (const [id, ordinal] of [
        [tenant, 392001],
        [otherTenant, 392002],
      ] as const) {
        const steps = matrixSteps(id, ordinal);
        for (const step of steps)
          if (selected.has(step.table)) await client.query(insertStep(step));
        const get = (table: string) =>
          String(steps.find((step) => step.table === table)!.row['id']);
        if (id === tenant) {
          run = get('review_runs');
          manifest = get('agent_manifests');
        } else {
          foreignRun = get('review_runs');
          nonMember = get('agent_manifests');
        }
      }
      otherRun = randomUUID();
      await client.query(
        `INSERT INTO review_runs (id, tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha, idempotency_key)
        SELECT $1, tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha, $2 FROM review_runs WHERE id=$3`,
        [otherRun, randomUUID(), run],
      );
      group = randomUUID();
      foreignGroup = randomUUID();
      await client.query(
        `INSERT INTO fusion_groups(id,tenant_id,review_run_id,name) VALUES ($1,$2,$3,'group'),($4,$5,$6,'foreign')`,
        [group, tenant, run, foreignGroup, otherTenant, foreignRun],
      );
      await client.query(
        `INSERT INTO fusion_group_members(tenant_id,fusion_group_id,agent_manifest_id,position) VALUES ($1,$2,$3,0),($4,$5,$3,0)`,
        [tenant, group, manifest, otherTenant, foreignGroup],
      );
      await client.query(`CREATE ROLE "${role}"`);
      await client.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`);
      await client.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON review_run_agents, fusion_groups, fusion_group_members TO "${role}"`,
      );
    } finally {
      client.release();
    }
  }, 30000);
  afterAll(async () => {
    await fixture?.close();
  });
  const insert = (
    stage: string,
    runId = run,
    manifestId = manifest,
    groupId: string | null = group,
  ) => ({
    text: `INSERT INTO "${schema}".review_run_agents(tenant_id,review_run_id,agent_manifest_id,fusion_group_id,stage,status) VALUES ($1,$2,$3,$4,$5,'pending')`,
    values: [tenant, runId, manifestId, groupId, stage],
  });
  it('enforces same run, membership and tenant while allowing unattributed agents', async () => {
    await fixture.admin.query(insert('valid'));
    await fixture.admin.query(insert('ungrouped', run, nonMember, null));
    await expect(fixture.admin.query(insert('wrong-run', otherRun))).rejects.toMatchObject({
      code: '23503',
    });
    await expect(fixture.admin.query(insert('not-member', run, nonMember))).rejects.toMatchObject({
      code: '23503',
    });
    await expect(
      fixture.admin.query(insert('wrong-tenant', run, manifest, foreignGroup)),
    ).rejects.toMatchObject({ code: '23503' });
    await expect(
      fixture.admin.query(`UPDATE "${schema}".fusion_groups SET review_run_id=$1 WHERE id=$2`, [
        otherRun,
        group,
      ]),
    ).rejects.toMatchObject({ code: '23503' });
    await expect(
      fixture.admin.query(
        `DELETE FROM "${schema}".fusion_group_members WHERE tenant_id=$1 AND fusion_group_id=$2 AND agent_manifest_id=$3`,
        [tenant, group, manifest],
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });
  it('enforces the constraints under a tenant role and RLS', async () => {
    const client = await fixture.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE "${role}"`);
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant]);
      const visible = await client.query(`SELECT id FROM "${schema}".fusion_groups WHERE id=$1`, [
        foreignGroup,
      ]);
      expect(visible.rowCount).toBe(0);
      for (const candidate of [
        insert('rls-wrong-run', otherRun),
        insert('rls-not-member', run, nonMember),
        insert('rls-wrong-tenant', run, manifest, foreignGroup),
      ]) {
        await client.query('SAVEPOINT invalid_attribution');
        await expect(client.query(candidate)).rejects.toMatchObject({ code: '23503' });
        await client.query('ROLLBACK TO SAVEPOINT invalid_attribution');
      }
      await client.query(insert('rls-valid'));
      await client.query('ROLLBACK');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
  it('serializes a concurrent attribution against member deletion and group reassignment', async () => {
    const first = await fixture.admin.connect();
    const second = await fixture.admin.connect();
    try {
      await first.query('BEGIN');
      await first.query(insert('concurrent'));
      await second.query('BEGIN');
      await second.query("SET LOCAL lock_timeout = '200ms'");
      await expect(
        second.query(
          `DELETE FROM "${schema}".fusion_group_members WHERE tenant_id=$1 AND fusion_group_id=$2 AND agent_manifest_id=$3`,
          [tenant, group, manifest],
        ),
      ).rejects.toMatchObject({ code: '55P03' });
      await second.query('ROLLBACK');
      await second.query('BEGIN');
      await second.query("SET LOCAL lock_timeout = '200ms'");
      await expect(
        second.query(`UPDATE "${schema}".fusion_groups SET review_run_id=$1 WHERE id=$2`, [
          otherRun,
          group,
        ]),
      ).rejects.toMatchObject({ code: '55P03' });
    } finally {
      await second.query('ROLLBACK');
      await first.query('ROLLBACK');
      first.release();
      second.release();
    }
  });
  it('round-trips valid history and rejects inconsistent historical rows on upgrade', async () => {
    const client = await fixture.admin.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path TO "${schema}", public`);
      await client.query(down);
      await client.query(up);
      expect(
        (
          await client.query(
            `SELECT 1 FROM review_run_agents WHERE tenant_id=$1 AND fusion_group_id=$2 AND stage='valid'`,
            [tenant, group],
          )
        ).rowCount,
      ).toBe(1);
      await client.query(down);
      await client.query(insert('legacy-invalid', otherRun));
      await expect(client.query(up)).rejects.toMatchObject({ code: '23503' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
