import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { WorkflowDocument } from '@ctr/core';
import { replayWorkflowGraph } from '@ctr/core';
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
  const pausedDocument = (version: number, successor: string): WorkflowDocument => ({
    schemaVersion: 1,
    key: 'review',
    version,
    nodes: [
      { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
      {
        id: successor,
        type: 'routing',
        dependsOn: ['start'],
        config: { preset: successor },
      },
      { id: 'finish', type: 'finish', dependsOn: [successor], config: {} },
    ],
  });
  const digest = (doc: unknown) => createHash('sha256').update(JSON.stringify(doc)).digest('hex');
  async function insert(
    doc: WorkflowDocument,
    options: {
      missing?: boolean;
      divergent?: boolean;
      extra?: boolean;
      fractional?: boolean;
      rawDocument?: string;
      matchingFractional?: boolean;
    } = {},
  ) {
    const id = randomUUID();
    await fixture.admin.query(
      `INSERT INTO "${fixture.schema}".workflow_versions (id,tenant_id,template_id,version,document,content_hash) VALUES ($1,$2,$3,$4,$5::jsonb,$6)`,
      [id, tenant, template, doc.version, options.rawDocument ?? JSON.stringify(doc), digest(doc)],
    );
    for (const [index, node] of doc.nodes.entries()) {
      if (options.missing && index === 1) continue;
      if ((options.fractional || options.matchingFractional) && node.type === 'budget') {
        await fixture.admin.query(
          `INSERT INTO "${fixture.schema}".workflow_stages (tenant_id,workflow_version_id,stage_key,node_type,ordinal,config) VALUES ($1,$2,$3,$4,$5,'{"maxCostMicrousd":1.00000000000000001,"exhaustion":"stop_run"}'::jsonb)`,
          [tenant, id, node.id, node.type, index + 1],
        );
        continue;
      }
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
  it('replays a paused pin after a later version is inserted and isolates tenant identity', async () => {
    const originalDocument = pausedDocument(20, 'original-review');
    const originalPin = await insert(originalDocument);
    const firstRead = await readPinnedWorkflow(database, originalPin);
    const ledger = {
      key: firstRead.document.key,
      version: firstRead.document.version,
      contentDigest: firstRead.contentDigest,
      records: [{ nodeId: 'start', status: 'succeeded' as const }],
    };

    const laterDocument = pausedDocument(21, 'later-audit');
    const laterPin = await insert(laterDocument);

    // readPinnedWorkflow opens a fresh transaction for this resume read.
    const resumed = await readPinnedWorkflow(database, originalPin);
    expect(resumed.document).toEqual(originalDocument);
    expect(replayWorkflowGraph(resumed.document, resumed.contentDigest, ledger)).toEqual({
      ready: ['original-review'],
      completed: ['start'],
      waiting: ['finish'],
      prevented: [],
    });

    const later = await readPinnedWorkflow(database, laterPin);
    expect(() => replayWorkflowGraph(later.document, later.contentDigest, ledger)).toThrow(
      'Workflow pin does not match completion ledger',
    );
    await expect(
      readPinnedWorkflow(database, { ...originalPin, tenantId: other }),
    ).rejects.toThrow();
  });
  it('keeps the original document key after a template rename', async () => {
    const pin = await insert(document(11));
    const original = await readPinnedWorkflow(database, pin);
    const rename = (slug: string) =>
      fixture.admin.query(
        `UPDATE "${fixture.schema}".workflow_templates SET slug=$1 WHERE tenant_id=$2 AND id=$3 RETURNING slug`,
        [slug, tenant, template],
      );
    try {
      expect((await rename('review-new')).rows).toEqual([{ slug: 'review-new' }]);
      expect(await readPinnedWorkflow(database, pin)).toEqual(original);
      await expect(
        readPinnedWorkflow(database, { ...pin, templateKey: 'review-new' }),
      ).rejects.toThrow('Workflow identity mismatch');
    } finally {
      await rename(pin.templateKey);
    }
  });
  it('rejects stage numbers that differ before JavaScript decoding', async () => {
    const doc = document(7);
    doc.nodes.splice(1, 0, {
      id: 'budget',
      type: 'budget',
      dependsOn: ['start'],
      config: { maxCostMicrousd: 1, exhaustion: 'stop_run' },
    });
    doc.nodes[2]!.dependsOn = ['budget'];
    expect((await readPinnedWorkflow(database, await insert(doc))).document).toEqual(doc);
    doc.version = 8;
    await expect(
      readPinnedWorkflow(database, await insert(doc, { fractional: true })),
    ).rejects.toThrow('Workflow stages mismatch');
  });
  it('rejects fractional document numbers even when stage configs match', async () => {
    const doc = document(9);
    doc.nodes.splice(1, 0, {
      id: 'budget',
      type: 'budget',
      dependsOn: ['start'],
      config: { maxCostMicrousd: 1, exhaustion: 'stop_run' },
    });
    doc.nodes[2]!.dependsOn = ['budget'];
    const fractionalBudget = JSON.stringify(doc).replace(
      '"maxCostMicrousd":1',
      '"maxCostMicrousd":1.00000000000000001',
    );
    await expect(
      readPinnedWorkflow(
        database,
        await insert(doc, {
          rawDocument: fractionalBudget,
          matchingFractional: true,
        }),
      ),
    ).rejects.toThrow('Workflow document numbers lose precision');
    doc.version = 10;
    const fractionalVersion = JSON.stringify(doc).replace(
      '"version":10',
      '"version":10.00000000000000001',
    );
    await expect(
      readPinnedWorkflow(
        database,
        await insert(doc, {
          rawDocument: fractionalVersion,
        }),
      ),
    ).rejects.toThrow('Workflow document numbers lose precision');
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
      config_matches: true,
    }));
    const row = {
      document_text: JSON.stringify(doc),
      version: 1,
      content_hash: pin.expectedDigest,
      stages,
    };
    let selected: unknown = row;
    const database = {
      async transaction(_tenant: string, operation: (tx: unknown) => Promise<unknown>) {
        return operation({
          query: async (sql: string) =>
            sql.startsWith('SELECT $1')
              ? { rows: [{ matches: true }] }
              : { rows: selected ? [selected] : [] },
        });
      },
    } as unknown as TenantDatabase;
    expect((await readPinnedWorkflow(database, pin)).document).toEqual(doc);
    for (const bad of [
      undefined,
      { ...row, content_hash: 'b'.repeat(64) },
      { ...row, version: 2 },
      { ...row, document_text: JSON.stringify({ ...doc, key: 'other' }) },
      {
        ...row,
        document_text: JSON.stringify({
          ...doc,
          nodes: [doc.nodes[0], { ...doc.nodes[1], dependsOn: ['missing'] }],
        }),
      },
      { ...row, stages: [{ ...stages[0], config_matches: false }, stages[1]] },
      { ...row, stages: stages.slice(0, 1) },
      { ...row, stages: [...stages, stages[0]] },
      { ...row, stages: [{ ...stages[0], config: {} }, stages[1]] },
      { ...row, stages: [...stages].reverse() },
    ]) {
      selected = bad;
      await expect(readPinnedWorkflow(database, pin)).rejects.toThrow();
    }
  });
  it('rejects a document when its JSONB round trip loses numeric precision', async () => {
    const pin = {
      tenantId: randomUUID(),
      versionId: randomUUID(),
      templateKey: 'review',
      expectedDigest: 'a'.repeat(64),
    };
    const doc = {
      schemaVersion: 1,
      key: 'review',
      version: 1,
      nodes: [
        { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
        { id: 'end', type: 'finish', dependsOn: ['start'], config: {} },
      ],
    };
    const raw = JSON.stringify(doc).replace('"version":1', '"version":1.00000000000000001');
    const database = {
      async transaction(_tenant: string, operation: (tx: unknown) => Promise<unknown>) {
        return operation({
          query: async (sql: string, values: string[]) => {
            if (sql.startsWith('SELECT $1')) {
              expect(values).toEqual([raw, JSON.stringify(doc)]);
              return { rows: [{ matches: false }] };
            }
            return {
              rows: [
                {
                  document: doc,
                  document_text: raw,
                  version: 1,
                  content_hash: pin.expectedDigest,
                  stages: doc.nodes.map((node, index) => ({
                    stage_key: node.id,
                    node_type: node.type,
                    ordinal: index + 1,
                    config: node.config,
                    config_matches: true,
                  })),
                },
              ],
            };
          },
        });
      },
    } as unknown as TenantDatabase;
    await expect(readPinnedWorkflow(database, pin)).rejects.toThrow(
      'Workflow document numbers lose precision',
    );
  });
  it('keeps the entire original pin while the query is pending', async () => {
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
    const original = { ...pin };
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let dispatched!: () => void;
    const started = new Promise<void>((resolve) => {
      dispatched = resolve;
    });
    let tenant: string | undefined;
    let parameters: unknown;
    const database = {
      async transaction(id: string, operation: (tx: unknown) => Promise<unknown>) {
        tenant = id;
        return operation({
          query: async (sql: string, values: unknown) => {
            if (sql.startsWith('SELECT $1')) return { rows: [{ matches: true }] };
            parameters = values;
            dispatched();
            await pending;
            return {
              rows: [
                {
                  document_text: JSON.stringify(doc),
                  version: 1,
                  content_hash: original.expectedDigest,
                  stages: doc.nodes.map((node, index) => ({
                    stage_key: node.id,
                    node_type: node.type,
                    ordinal: index + 1,
                    config: node.config,
                    config_matches: true,
                  })),
                },
              ],
            };
          },
        });
      },
    } as unknown as TenantDatabase;
    const result = readPinnedWorkflow(database, pin);
    await started;
    Object.assign(pin, {
      tenantId: randomUUID(),
      versionId: randomUUID(),
      templateKey: 'other',
      expectedDigest: 'b'.repeat(64),
    });
    release();
    expect(await result).toEqual({
      versionId: original.versionId,
      contentDigest: original.expectedDigest,
      document: doc,
    });
    expect(tenant).toBe(original.tenantId);
    expect(parameters).toEqual([original.tenantId, original.versionId]);
  });
});
