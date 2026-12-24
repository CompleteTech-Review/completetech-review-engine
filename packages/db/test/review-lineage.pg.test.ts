import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { discoverMigrations } from '../src/migrations.js';
import { withMigrationFixture } from './support/migration-fixture.js';
import { insertStep, matrixSteps } from './support/tenant-table-matrix-fixtures.js';

const enabled = Boolean(process.env['CTR_FIXTURE_TESTS']);
const directory = fileURLToPath(new URL('../migrations/', import.meta.url));

describe.runIf(enabled)('review lineage migration', () => {
  it('upgrades existing invocation data, binds lineage to tenant and head, and retains it', async () => {
    await withMigrationFixture(directory, async (f) => {
      // Seed legacy rows before 0054 even when newer migrations are present.
      const migrations = discoverMigrations(directory);
      const index = migrations.findIndex((migration) => migration.version === '0054');
      expect(index).toBeGreaterThanOrEqual(0);
      const suffix = migrations.length - index;
      await f.up();
      const finalCatalog = await f.catalog();
      await f.down(suffix);
      const priorCatalog = await f.catalog();
      await f.up();
      expect(await f.catalog()).toEqual(finalCatalog);
      await f.down(suffix);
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
        // The shared matrix also covers tables introduced after this migration.
        const legacy = new Set(
          (
            await client.query<{ tablename: string }>(
              'SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = $1',
              [f.schema],
            )
          ).rows.map(({ tablename }) => tablename),
        );
        expect(legacy.has('model_invocations')).toBe(true);
        expect(legacy.has('finding_votes')).toBe(true);
        for (const table of newTables) expect(legacy.has(table)).toBe(false);
        for (const graph of graphs) {
          for (const step of graph) {
            if (legacy.has(step.table)) await client.query(insertStep(step));
            if (step.table === 'finding_votes') break;
          }
          await client.query(
            insertStep(graph.find((step) => step.table === 'evidence_artifacts')!),
          );
        }
        // A legacy invocation may already disagree with its append-only event.
        await client.query('UPDATE model_invocations SET input_tokens=999 WHERE id=$1', [
          graphs[1]!.find((x) => x.table === 'model_invocations')!.row['id'],
        ]);
        await client.query('COMMIT');
        await f.up();
        expect(await f.catalog()).toEqual(finalCatalog);
        const row = (index: number, table: string) =>
          graphs[index]!.find((x) => x.table === table)!.row;
        // Exercise the run's full snapshot identity, using real alternate rows
        // so that a failure cannot be explained by a missing referenced ID.
        const run = row(0, 'review_runs');
        const otherPr = { ...row(0, 'pull_requests'), id: randomUUID(), github_pr_number: 2 };
        const otherPrSnapshot = {
          ...row(0, 'commit_snapshots'),
          id: randomUUID(),
          pull_request_id: otherPr.id,
        };
        const otherHeadSnapshot = {
          ...row(0, 'commit_snapshots'),
          id: randomUUID(),
          head_sha: 'b'.repeat(40),
        };
        await client.query(insertStep({ table: 'pull_requests', row: otherPr }));
        await client.query(insertStep({ table: 'commit_snapshots', row: otherPrSnapshot }));
        await client.query(insertStep({ table: 'commit_snapshots', row: otherHeadSnapshot }));
        for (const mismatch of [
          { pull_request_id: otherPr.id },
          { repository_id: row(1, 'repositories')['id'] },
          { commit_snapshot_id: otherPrSnapshot.id },
          { commit_snapshot_id: otherHeadSnapshot.id },
          { head_sha: otherHeadSnapshot.head_sha },
          { tenant_id: row(1, 'review_runs')['tenant_id'] },
        ]) {
          await expect(
            client.query(
              insertStep({
                table: 'review_runs',
                row: { ...run, id: randomUUID(), idempotency_key: randomUUID(), ...mismatch },
              }),
            ),
          ).rejects.toMatchObject({ code: '23503' });
        }
        await expect(
          client.query(
            insertStep({
              table: 'review_runs',
              row: { ...run, id: randomUUID(), idempotency_key: randomUUID(), head_sha: null },
            }),
          ),
        ).rejects.toMatchObject({ code: '23502' });
        // A matching alternative PR/snapshot and a matching alternative head are valid.
        for (const match of [
          { pull_request_id: otherPr.id, commit_snapshot_id: otherPrSnapshot.id },
          { commit_snapshot_id: otherHeadSnapshot.id, head_sha: otherHeadSnapshot.head_sha },
        ])
          await client.query(
            insertStep({
              table: 'review_runs',
              row: { ...run, id: randomUUID(), idempotency_key: randomUUID(), ...match },
            }),
          );

        const delivery = row(0, 'webhook_deliveries');
        await expect(
          client.query(
            insertStep({ table: 'webhook_deliveries', row: { ...delivery, id: randomUUID() } }),
          ),
        ).rejects.toMatchObject({ code: '23505' });
        // App-wide delivery uniqueness also crosses tenants and normalizes GUID case.
        for (const changes of [
          { delivery_id: String(delivery['delivery_id']).toUpperCase() },
          {
            tenant_id: row(1, 'webhook_deliveries')['tenant_id'],
            installation_id: row(1, 'installations')['id'],
          },
        ])
          await expect(
            client.query(
              insertStep({
                table: 'webhook_deliveries',
                row: { ...delivery, id: randomUUID(), ...changes },
              }),
            ),
          ).rejects.toMatchObject({ code: '23505' });
        const plannerInstallation = {
          ...row(0, 'installations'),
          id: randomUUID(),
          github_installation_id: 1001,
          app_slug: 'planner',
          app_namespace: 'planner',
        };
        await client.query(insertStep({ table: 'installations', row: plannerInstallation }));
        await client.query(
          insertStep({
            table: 'webhook_deliveries',
            row: {
              ...delivery,
              id: randomUUID(),
              app_slug: 'planner',
              installation_id: plannerInstallation.id,
            },
          }),
        );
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
        await expect(
          client.query(
            insertStep({
              table: 'model_invocation_lineage',
              row: row(1, 'model_invocation_lineage'),
            }),
          ),
        ).rejects.toMatchObject({
          code: '23514',
          message: 'lineage invocation accounting mismatch',
        });
        await client.query(insertStep({ table: 'model_invocation_lineage', row: invocation }));
        const eventBefore = await client.query(
          'SELECT * FROM usage_events WHERE tenant_id=$1 AND idempotency_key=$2',
          [
            invocation['tenant_id'],
            `model-invocation:${String(invocation['model_invocation_id'])}`,
          ],
        );
        for (const change of [
          'input_tokens=999',
          'output_tokens=999',
          'cache_read_tokens=1',
          'cache_write_tokens=1',
          'cost_micros=1',
          'billable_units=1',
          "provider='forged'",
          "model='forged'",
          'reservation_id=gen_random_uuid()',
          'agent_manifest_id=gen_random_uuid()',
          "request_id='forged'",
          "currency='EUR'",
          "status='failed'",
          "details='{}'::jsonb || '{\"forged\":true}'::jsonb",
          "occurred_at=occurred_at+interval '1 second'",
        ]) {
          await expect(
            client.query(`UPDATE model_invocations SET ${change} WHERE id=$1`, [
              invocation['model_invocation_id'],
            ]),
          ).rejects.toMatchObject({
            code: '23514',
            message: 'invocation accounting and provenance are immutable',
          });
        }
        expect(
          (
            await client.query(
              'SELECT * FROM usage_events WHERE tenant_id=$1 AND idempotency_key=$2',
              [
                invocation['tenant_id'],
                `model-invocation:${String(invocation['model_invocation_id'])}`,
              ],
            )
          ).rows,
        ).toEqual(eventBefore.rows);
        // Run lifecycle changes remain available after lineage is retained.
        await client.query("UPDATE review_runs SET status='queued' WHERE id=$1", [
          invocation['review_run_id'],
        ]);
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
        ).rejects.toMatchObject({ code: '23514' });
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
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    });
  }, 60_000);
  it('serializes context attachment and same-head run reassignment in both orders', async () => {
    await withMigrationFixture(directory, async (f) => {
      await f.up();
      const seed = f.admin;
      const make = async (ordinal: number) => {
        const graph = matrixSteps(randomUUID(), ordinal);
        const client = await seed.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL search_path TO "${f.schema}", public`);
          for (const step of graph) {
            await client.query(insertStep(step));
            if (step.table === 'review_runs') break;
          }
          const row = (table: string) => graph.find((step) => step.table === table)!.row;
          const pr = { ...row('pull_requests'), id: randomUUID(), github_pr_number: 2 };
          const snapshot = {
            ...row('commit_snapshots'),
            id: randomUUID(),
            pull_request_id: pr['id'],
          };
          await client.query(insertStep({ table: 'pull_requests', row: pr }));
          await client.query(insertStep({ table: 'commit_snapshots', row: snapshot }));
          await client.query('COMMIT');
          return { run: row('review_runs'), context: row('context_snapshots'), pr, snapshot };
        } finally {
          client.release();
        }
      };
      const first = await make(11);
      const second = await make(12);
      const a = await f.admin.connect();
      const b = await f.admin.connect();
      try {
        for (const c of [a, b]) await c.query(`SET search_path TO "${f.schema}", public`);
        const move = 'UPDATE review_runs SET pull_request_id=$2, commit_snapshot_id=$3 WHERE id=$1';
        const params = (x: typeof first) => [x.run['id'], x.pr['id'], x.snapshot['id']];
        await a.query('BEGIN');
        await a.query(insertStep({ table: 'context_snapshots', row: first.context }));
        await b.query('BEGIN');
        await b.query("SET LOCAL lock_timeout='150ms'");
        await expect(b.query(move, params(first))).rejects.toMatchObject({ code: '55P03' });
        await b.query('ROLLBACK');
        await a.query('COMMIT');
        await expect(b.query(move, params(first))).rejects.toMatchObject({ code: '23503' });

        // A repeatable-read attachment starts before the concurrent move. Its
        // stale snapshot cannot establish a reference after that move commits.
        await b.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
        await b.query("SET LOCAL lock_timeout='150ms'");
        await b.query('SELECT id FROM review_runs WHERE id=$1', [second.run['id']]);
        await a.query('BEGIN');
        await a.query(move, params(second));
        const expected = {
          ...second.context,
          repository_id: second.run['repository_id'],
          pull_request_id: second.run['pull_request_id'],
          commit_snapshot_id: second.run['commit_snapshot_id'],
        };
        await b.query('SAVEPOINT blocked');
        await expect(
          b.query(insertStep({ table: 'context_snapshots', row: expected })),
        ).rejects.toMatchObject({ code: '55P03' });
        await b.query('ROLLBACK TO SAVEPOINT blocked');
        await a.query('COMMIT');
        await expect(
          b.query(insertStep({ table: 'context_snapshots', row: expected })),
        ).rejects.toMatchObject({ code: '40001' });
        await b.query('ROLLBACK');
        await expect(
          b.query(insertStep({ table: 'context_snapshots', row: expected })),
        ).rejects.toMatchObject({ code: '23514' });
      } finally {
        await a.query('ROLLBACK');
        await b.query('ROLLBACK');
        a.release();
        b.release();
      }
    });
  }, 60_000);
  it('rejects unassigned and other-run reservations and concurrent accounting rewrites', async () => {
    await withMigrationFixture(directory, async (f) => {
      await f.up();
      const make = async (ordinal: number, mode: 'same' | 'other' | 'null') => {
        const graph = matrixSteps(randomUUID(), ordinal);
        const row = (table: string) => graph.find((step) => step.table === table)!.row;
        const client = await f.admin.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL search_path TO "${f.schema}", public`);
          let otherRun: string | undefined;
          for (const step of graph) {
            if (step.table === 'model_invocation_lineage') break;
            if (step.table === 'usage_reservations' && mode !== 'same')
              step.row['review_run_id'] = mode === 'null' ? null : otherRun;
            await client.query(insertStep(step));
            if (step.table === 'review_runs' && mode === 'other') {
              const pr = { ...row('pull_requests'), id: randomUUID(), github_pr_number: 2 };
              const snapshot = {
                ...row('commit_snapshots'),
                id: randomUUID(),
                pull_request_id: pr['id'],
              };
              otherRun = randomUUID();
              await client.query(insertStep({ table: 'pull_requests', row: pr }));
              await client.query(insertStep({ table: 'commit_snapshots', row: snapshot }));
              await client.query(
                insertStep({
                  table: 'review_runs',
                  row: {
                    ...row('review_runs'),
                    id: otherRun,
                    pull_request_id: pr['id'],
                    commit_snapshot_id: snapshot['id'],
                  },
                }),
              );
            }
          }
          await client.query('COMMIT');
          return row('model_invocation_lineage');
        } finally {
          client.release();
        }
      };
      const same = await make(21, 'same');
      const other = await make(22, 'other');
      const unassigned = await make(23, 'null');
      const a = await f.admin.connect();
      const b = await f.admin.connect();
      try {
        for (const c of [a, b]) await c.query(`SET search_path TO "${f.schema}", public`);
        for (const row of [other, unassigned])
          await expect(
            a.query(insertStep({ table: 'model_invocation_lineage', row })),
          ).rejects.toMatchObject({
            code: '23514',
            message: 'lineage invocation accounting mismatch',
          });
        // Even before attachment, updating a terminal accounting record must fail.
        const mutate = 'UPDATE model_invocations SET input_tokens=999,cost_micros=1 WHERE id=$1';
        await expect(b.query(mutate, [same['model_invocation_id']])).rejects.toMatchObject({
          code: '23514',
        });
        await b.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
        await b.query('SELECT * FROM model_invocations WHERE id=$1', [same['model_invocation_id']]);
        await a.query('BEGIN');
        await a.query(insertStep({ table: 'model_invocation_lineage', row: same }));
        await b.query("SET LOCAL lock_timeout='1s'");
        await b.query('SAVEPOINT before_update');
        await expect(b.query(mutate, [same['model_invocation_id']])).rejects.toMatchObject({
          code: '23514',
        });
        await b.query('ROLLBACK TO SAVEPOINT before_update');
        await a.query('COMMIT');
        await expect(b.query(mutate, [same['model_invocation_id']])).rejects.toMatchObject({
          code: '23514',
        });
        await b.query('ROLLBACK');
      } finally {
        await a.query('ROLLBACK');
        await b.query('ROLLBACK');
        a.release();
        b.release();
      }
    });
  }, 60_000);
});
