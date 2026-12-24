import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { withMigrationFixture } from './support/migration-fixture.js';
import { insertStep, matrixSteps } from './support/tenant-table-matrix-fixtures.js';

const enabled = Boolean(process.env['CTR_FIXTURE_TESTS']);
const directory = fileURLToPath(new URL('../migrations/', import.meta.url));

describe.runIf(enabled)('review lineage migration', () => {
  it('upgrades existing invocation data, binds lineage to tenant and head, and retains it', async () => {
    await withMigrationFixture(directory, async (f) => {
      await f.up();
      const finalCatalog = await f.catalog();
      await f.down(1);
      const priorCatalog = await f.catalog();
      await f.up();
      expect(await f.catalog()).toEqual(finalCatalog);
      await f.down(1);
      expect(await f.catalog()).toEqual(priorCatalog);
      const client = await f.admin.connect();
      const tenants = [randomUUID(), randomUUID()];
      const graphs = tenants.map((tenant, index) => matrixSteps(tenant, index + 1));
      const newTables = new Set([
        'context_snapshots',
        'tool_executions',
        'model_invocation_lineage',
      ]);
      try {
        await client.query(`SET search_path TO "${f.schema}", public`);
        await client.query('BEGIN');
        for (const graph of graphs) {
          for (const step of graph) {
            if (!newTables.has(step.table)) await client.query(insertStep(step));
            if (step.table === 'finding_votes') break;
          }
          await client.query(
            insertStep(graph.find((step) => step.table === 'evidence_artifacts')!),
          );
        }
        await client.query('COMMIT');
        await f.up();
        expect(await f.catalog()).toEqual(finalCatalog);
        const row = (index: number, table: string) =>
          graphs[index]!.find((x) => x.table === table)!.row;
        const a = row(0, 'context_snapshots');
        const b = row(1, 'context_snapshots');
        const invocation = row(0, 'model_invocation_lineage');
        const tool = {
          ...row(0, 'tool_executions'),
          evidence_artifact_id: row(0, 'evidence_artifacts')['id'],
        };
        await client.query(insertStep({ table: 'context_snapshots', row: a }));
        await client.query(insertStep({ table: 'context_snapshots', row: b }));
        const child = { ...a, id: randomUUID(), parent_id: a['id'], content_hash: 'b'.repeat(64) };
        await client.query(insertStep({ table: 'context_snapshots', row: child }));
        await expect(
          client.query(
            insertStep({
              table: 'context_snapshots',
              row: { ...child, id: randomUUID(), parent_id: b['id'] },
            }),
          ),
        ).rejects.toMatchObject({ code: '23503' });
        await expect(
          client.query(
            insertStep({
              table: 'context_snapshots',
              row: { ...child, id: randomUUID(), content_hash: 'bad' },
            }),
          ),
        ).rejects.toMatchObject({ code: '23514' });
        const cycleA = randomUUID(),
          cycleB = randomUUID();
        await expect(
          client.query(
            `INSERT INTO context_snapshots(id,tenant_id,review_run_id,head_sha,content_hash,parent_id)
          VALUES ($1,$3,$4,$5,$6,$2),($2,$3,$4,$5,$6,$1)`,
            [cycleA, cycleB, a['tenant_id'], a['review_run_id'], a['head_sha'], a['content_hash']],
          ),
        ).rejects.toMatchObject({ code: '23503' });
        for (const invalid of [{ endpoint_fingerprint: 'invalid' }, { template_version: '\t\n' }])
          await expect(
            client.query(
              insertStep({ table: 'model_invocation_lineage', row: { ...invocation, ...invalid } }),
            ),
          ).rejects.toMatchObject({ code: '23514' });
        await expect(
          client.query(
            insertStep({
              table: 'tool_executions',
              row: {
                ...tool,
                id: randomUUID(),
                evidence_artifact_id: row(1, 'evidence_artifacts')['id'],
              },
            }),
          ),
        ).rejects.toMatchObject({ code: '23503' });
        await client.query(insertStep({ table: 'tool_executions', row: tool }));
        await client.query(insertStep({ table: 'model_invocation_lineage', row: invocation }));
        for (const step of [
          { table: 'context_snapshots', row: a },
          { table: 'tool_executions', row: tool },
          { table: 'model_invocation_lineage', row: invocation },
        ])
          await expect(client.query(insertStep(step))).rejects.toMatchObject({ code: '23505' });
        await expect(
          client.query(
            insertStep({
              table: 'tool_executions',
              row: { ...tool, id: randomUUID(), context_snapshot_id: b['id'] },
            }),
          ),
        ).rejects.toMatchObject({ code: '23503' });
        await expect(
          client.query(
            insertStep({
              table: 'model_invocation_lineage',
              row: { ...invocation, model_invocation_id: row(1, 'model_invocations')['id'] },
            }),
          ),
        ).rejects.toMatchObject({ code: '23503' });
        const joined = await client.query(
          `SELECT i.input_tokens,i.output_tokens,l.endpoint_fingerprint,l.template_version,v.vote
          FROM model_invocations i JOIN model_invocation_lineage l ON l.model_invocation_id=i.id AND l.tenant_id=i.tenant_id
          JOIN finding_votes v ON v.model_invocation_id=i.id AND v.tenant_id=i.tenant_id AND v.review_run_id=i.review_run_id
          WHERE i.id=$1`,
          [invocation['model_invocation_id']],
        );
        expect(joined.rows).toEqual([
          {
            input_tokens: 0,
            output_tokens: 0,
            endpoint_fingerprint: 'a'.repeat(64),
            template_version: 'v1',
            vote: 'agree',
          },
        ]);
        for (const table of newTables) {
          for (const statement of [
            `UPDATE ${table} SET tenant_id=tenant_id`,
            `DELETE FROM ${table}`,
            `TRUNCATE ${table} CASCADE`,
          ])
            await expect(client.query(statement)).rejects.toMatchObject({ code: '23514' });
        }
        const down = await readFile(
          new URL('../migrations/0054_review_lineage.down.sql', import.meta.url),
          'utf8',
        );
        const owner = await f.worker.connect();
        try {
          await owner.query('BEGIN');
          await owner.query(`SET LOCAL search_path TO "${f.schema}", public`);
          await expect(owner.query(down)).rejects.toMatchObject({
            code: '23514',
            message: 'cannot discard retained review lineage',
          });
          await owner.query('ROLLBACK');
        } finally {
          owner.release();
        }
      } finally {
        client.release();
      }
    });
  }, 60_000);
});
