import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WorkflowDocumentSchema, type WorkflowDocument } from '@ctr/core';
import type { PoolClient } from 'pg';
import { expect, it } from 'vitest';
import { withMigrationFixture, type MigrationFixture } from './support/migration-fixture.js';

const migrations = fileURLToPath(new URL('../migrations/', import.meta.url));
const key = 'fixture-review';

function expandFixture(version: number, limits: readonly number[]): WorkflowDocument {
  const nodes: WorkflowDocument['nodes'] = [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
  ];
  for (const [index, limit] of limits.entries()) {
    nodes.push({
      id: `limit-${index + 1}`,
      type: 'budget',
      dependsOn: [nodes.at(-1)!.id],
      config: { maxCostMicrousd: limit, exhaustion: 'stop_run' },
    });
  }
  nodes.push({ id: 'finish', type: 'finish', dependsOn: [nodes.at(-1)!.id], config: {} });
  return WorkflowDocumentSchema.parse({ schemaVersion: 1, key, version, nodes });
}

function fixtureDigest(document: WorkflowDocument): string {
  return createHash('sha256').update(JSON.stringify(document)).digest('hex');
}

async function usingTenant<T>(
  { pool, schema }: MigrationFixture,
  tenant: string,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      "SELECT set_config('search_path', $1, true), set_config('app.tenant_id', $2, true)",
      [`"${schema}", public, pg_temp`, tenant],
    );
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function insertTenant(fixture: MigrationFixture, slug: string): Promise<string> {
  const tenant = randomUUID();
  await usingTenant(fixture, tenant, (client) =>
    client.query(`INSERT INTO "${fixture.schema}".tenants (id, slug, name) VALUES ($1, $2, $2)`, [
      tenant,
      slug,
    ]),
  );
  return tenant;
}

async function insertTemplate(
  fixture: MigrationFixture,
  tenant: string,
  name: string,
): Promise<string> {
  return usingTenant(fixture, tenant, async (client) => {
    const result = await client.query<{ id: string }>(
      `INSERT INTO "${fixture.schema}".workflow_templates (tenant_id, slug, name)
       VALUES ($1, $2, $3) RETURNING id`,
      [tenant, key, name],
    );
    return result.rows[0]!.id;
  });
}

async function insertVersion(
  fixture: MigrationFixture,
  tenant: string,
  template: string,
  document: WorkflowDocument,
): Promise<void> {
  await usingTenant(fixture, tenant, async (client) => {
    const saved = await client.query<{ id: string }>(
      `INSERT INTO "${fixture.schema}".workflow_versions
         (tenant_id, template_id, version, document, content_hash)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [tenant, template, document.version, document, fixtureDigest(document)],
    );
    const versionId = saved.rows[0]!.id;

    // Deliberately insert in the opposite order from the graph.
    for (const [index, node] of [...document.nodes.entries()].reverse()) {
      await client.query(
        `INSERT INTO "${fixture.schema}".workflow_stages
           (tenant_id, workflow_version_id, stage_key, node_type, ordinal, config)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [tenant, versionId, node.id, node.type, index + 1, node.config],
      );
    }
  });
}

async function readVersion(
  fixture: MigrationFixture,
  tenant: string,
  version: number,
): Promise<WorkflowDocument | undefined> {
  return usingTenant(fixture, tenant, async (client) => {
    const saved = await client.query<{ id: string; document: unknown; content_hash: string }>(
      `SELECT v.id, v.document, v.content_hash
         FROM "${fixture.schema}".workflow_templates AS t
         JOIN "${fixture.schema}".workflow_versions AS v
           ON v.template_id = t.id AND v.tenant_id = t.tenant_id
        WHERE t.tenant_id = $1 AND t.slug = $2 AND v.version = $3`,
      [tenant, key, version],
    );
    const row = saved.rows[0];
    if (!row) return undefined;

    expect(saved.rows).toHaveLength(1);
    const document = WorkflowDocumentSchema.parse(row.document);
    expect(document).toMatchObject({ key, version });
    expect(row.content_hash).toBe(fixtureDigest(document));

    const stages = await client.query(
      `SELECT stage_key, node_type, ordinal, config FROM "${fixture.schema}".workflow_stages
        WHERE tenant_id = $1 AND workflow_version_id = $2 ORDER BY ordinal`,
      [tenant, row.id],
    );
    expect(stages.rows).toEqual(
      document.nodes.map((node, index) => ({
        stage_key: node.id,
        node_type: node.type,
        ordinal: index + 1,
        config: node.config,
      })),
    );
    return document;
  });
}

it('expands exact versioned fixture recipes to repeatable graph bytes', () => {
  const first = expandFixture(1, [10]);
  const second = expandFixture(2, [10, 5]);
  expect(first.nodes).toEqual([
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'limit-1',
      type: 'budget',
      dependsOn: ['start'],
      config: { maxCostMicrousd: 10, exhaustion: 'stop_run' },
    },
    { id: 'finish', type: 'finish', dependsOn: ['limit-1'], config: {} },
  ]);
  expect(second.nodes.map(({ id, dependsOn }) => [id, dependsOn])).toEqual([
    ['start', []],
    ['limit-1', ['start']],
    ['limit-2', ['limit-1']],
    ['finish', ['limit-2']],
  ]);
  expect(JSON.stringify(expandFixture(1, [10]))).toBe(JSON.stringify(first));
  expect(JSON.stringify(expandFixture(2, [10, 5]))).toBe(JSON.stringify(second));
  expect(fixtureDigest(first)).toBe(
    'dacc16e920c8b4e6e87acfefca74aef769c9dbdedddc36e52bb15a8658a8bc33',
  );
  expect(fixtureDigest(second)).toBe(
    '74e796208da30278dd143308d60d0aacaf4b71775665d73c192742f0ed8999a9',
  );
});

const fixtureTestsEnabled = Boolean(
  process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS'],
);

it.runIf(fixtureTestsEnabled)(
  'enforces workflow identity uniqueness and reads the exact fixture version from PostgreSQL',
  async () => {
    await withMigrationFixture(migrations, async (fixture) => {
      await fixture.up();
      const tenantA = await insertTenant(fixture, 'fixture-a');
      const tenantB = await insertTenant(fixture, 'fixture-b');
      const templateA = await insertTemplate(fixture, tenantA, 'Fixture A');
      const templateB = await insertTemplate(fixture, tenantB, 'Fixture B');

      await expect(insertTemplate(fixture, tenantA, 'Duplicate')).rejects.toMatchObject({
        code: '23505',
        constraint: 'workflow_templates_tenant_id_slug_key',
      });
      const first = expandFixture(1, [10]);
      await insertVersion(fixture, tenantA, templateA, first);
      expect(await readVersion(fixture, tenantA, 1)).toEqual(first);
      await expect(
        insertVersion(fixture, tenantA, templateA, expandFixture(1, [50])),
      ).rejects.toMatchObject({
        code: '23505',
        constraint: 'workflow_versions_tenant_id_template_id_version_key',
      });

      const second = expandFixture(2, [10, 5]);
      const otherTenant = expandFixture(1, [20]);
      await insertVersion(fixture, tenantA, templateA, second);
      await insertVersion(fixture, tenantB, templateB, otherTenant);

      expect(await readVersion(fixture, tenantA, 2)).toEqual(second);
      const firstAfter = await readVersion(fixture, tenantA, 1);
      expect(JSON.stringify(firstAfter)).toBe(JSON.stringify(first));
      expect(await readVersion(fixture, tenantB, 1)).toEqual(otherTenant);
      expect(await readVersion(fixture, tenantA, 3)).toBeUndefined();
      expect(await readVersion(fixture, tenantB, 2)).toBeUndefined();
    });
  },
  30_000,
);
