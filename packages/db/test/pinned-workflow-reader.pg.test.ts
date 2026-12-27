import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { WorkflowDocument } from '@ctr/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrations.js';
import { readPinnedWorkflow } from '../src/pinned-workflow-reader.js';
import type { TenantDatabase } from '../src/tenant-database.js';
import { startDisposablePostgres, type DisposablePostgres } from './support/disposable-postgres.js';

const enabled = process.env['CTR_FIXTURE_TESTS'] === '1';
describe.skipIf(!enabled)('pinned workflow reader', () => {
  let fixture: DisposablePostgres;
  let database: TenantDatabase;
  const tenant = randomUUID();
  const other = randomUUID();
  const role = `reader_${randomUUID().replaceAll('-', '')}`;
  const template = randomUUID();
  const document = (version: number): WorkflowDocument => ({
    schemaVersion: 1,
    key: 'review',
    version,
    nodes: [
      { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
      { id: 'end', type: 'finish', dependsOn: ['start'], config: {} },
    ],
  });
  const digest = (doc: unknown) => createHash('sha256').update(JSON.stringify(doc)).digest('hex');
  async function insert(
    doc: WorkflowDocument,
    options: { missing?: boolean; divergent?: boolean; extra?: boolean } = {},
  ) {
    const id = randomUUID();
    await fixture.admin.query(
      `INSERT INTO "${fixture.schema}".workflow_versions (id,tenant_id,template_id,version,document,content_hash) VALUES ($1,$2,$3,$4,$5,$6)`,
      [id, tenant, template, doc.version, doc, digest(doc)],
    );
    for (const [index, node] of doc.nodes.entries()) {
      if (options.missing && index === 1) continue;
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".workflow_stages (tenant_id,workflow_version_id,stage_key,node_type,ordinal,config) VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          tenant,
          id,
          node.id,
          node.type,
          index + 1,
          options.divergent && index === 0 ? { event: 'wrong' } : node.config,
        ],
      );
    }
    if (options.extra)
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".workflow_stages (tenant_id,workflow_version_id,stage_key,node_type,ordinal,config) VALUES ($1,$2,'extra','finish',3,'{}')`,
        [tenant, id],
      );
    return { tenantId: tenant, versionId: id, templateKey: 'review', expectedDigest: digest(doc) };
  }
  beforeAll(async () => {
    fixture = await startDisposablePostgres();
    await runMigrations(fixture.worker, {
      directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
      schema: fixture.schema,
    });
    for (const id of [tenant, other])
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".tenants (id,slug,name) VALUES ($1,$2,$2)`,
        [id, `tenant-${id}`],
      );
    await fixture.admin.query(
      `INSERT INTO "${fixture.schema}".workflow_templates (id,tenant_id,slug,name) VALUES ($1,$2,'review','Review')`,
      [template, tenant],
    );
    await fixture.admin.query(`CREATE ROLE "${role}" NOLOGIN`);
    await fixture.admin.query(`GRANT USAGE ON SCHEMA "${fixture.schema}" TO "${role}"`);
    await fixture.admin.query(
      `GRANT SELECT ON "${fixture.schema}".workflow_templates, "${fixture.schema}".workflow_versions, "${fixture.schema}".workflow_stages TO "${role}"`,
    );
    database = {
      async transaction<T>(
        id: string,
        operation: Parameters<TenantDatabase['transaction']>[1],
      ): Promise<T> {
        const client = await fixture.admin.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL ROLE "${role}"`);
          await client.query(`SET LOCAL search_path TO pg_catalog, "${fixture.schema}", pg_temp`);
          await client.query("SELECT set_config('app.tenant_id',$1,true)", [id]);
          const result = (await operation(client)) as T;
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          client.release();
        }
      },
      async close() {},
    };
  }, 60000);
  afterAll(async () => {
    await fixture?.close();
  });

  it('reloads the exact version after a later version and rejects bad pins and foreign tenants', async () => {
    const first = document(1);
    const pin = await insert(first);
    expect((await readPinnedWorkflow(database, pin)).document).toEqual(first);
    const second = document(2);
    const pin2 = await insert(second);
    expect((await readPinnedWorkflow(database, pin2)).document).toEqual(second);
    expect((await readPinnedWorkflow(database, pin)).document).toEqual(first);
    for (const bad of [
      { ...pin, expectedDigest: 'f'.repeat(64) },
      { ...pin, expectedDigest: '' },
      { ...pin, templateKey: 'other' },
      { ...pin, versionId: randomUUID() },
      { ...pin, versionId: '' },
      { ...pin, tenantId: other },
    ])
      await expect(readPinnedWorkflow(database, bad)).rejects.toThrow();
    expect((await readPinnedWorkflow(database, pin)).document).toEqual(first);
  });
  it('rejects missing, extra and divergent stages and an invalid graph', async () => {
    for (const [version, options] of [
      [3, { missing: true }],
      [4, { extra: true }],
      [5, { divergent: true }],
    ] as const) {
      const pin = await insert(document(version), options);
      await expect(readPinnedWorkflow(database, pin)).rejects.toThrow();
    }
    const broken = document(6);
    broken.nodes[1]!.dependsOn = ['unknown'];
    await expect(readPinnedWorkflow(database, await insert(broken))).rejects.toThrow();
  });
});

describe('pinned workflow validation without a database', () => {
  it('accepts a consistent snapshot and rejects inconsistent identity, graph and stages', async () => {
    const doc: WorkflowDocument = {
      schemaVersion: 1,
      key: 'review',
      version: 1,
      nodes: [
        { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
        { id: 'end', type: 'finish', dependsOn: ['start'], config: {} },
      ],
    };
    const pin = {
      tenantId: randomUUID(),
      versionId: randomUUID(),
      templateKey: 'review',
      expectedDigest: 'a'.repeat(64),
    };
    const stages = doc.nodes.map((node, index) => ({
      stage_key: node.id,
      node_type: node.type,
      ordinal: index + 1,
      config: node.config,
    }));
    const row = { document: doc, version: 1, content_hash: pin.expectedDigest, stages };
    let selected: unknown = row;
    const database = {
      async transaction(_tenant: string, operation: (tx: unknown) => Promise<unknown>) {
        return operation({ query: async () => ({ rows: selected ? [selected] : [] }) });
      },
    } as unknown as TenantDatabase;
    expect((await readPinnedWorkflow(database, pin)).document).toEqual(doc);
    for (const bad of [
      undefined,
      { ...row, content_hash: 'b'.repeat(64) },
      { ...row, version: 2 },
      { ...row, document: { ...doc, key: 'other' } },
      {
        ...row,
        document: { ...doc, nodes: [doc.nodes[0], { ...doc.nodes[1], dependsOn: ['missing'] }] },
      },
      { ...row, stages: stages.slice(0, 1) },
      { ...row, stages: [...stages, stages[0]] },
      { ...row, stages: [{ ...stages[0], config: {} }, stages[1]] },
      { ...row, stages: [...stages].reverse() },
    ]) {
      selected = bad;
      await expect(readPinnedWorkflow(database, pin)).rejects.toThrow();
    }
  });
});
