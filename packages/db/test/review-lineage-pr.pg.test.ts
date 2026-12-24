import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { withMigrationFixture } from './support/migration-fixture.js';
import { insertStep, matrixSteps } from './support/tenant-table-matrix-fixtures.js';

const enabled = Boolean(process.env['CTR_FIXTURE_TESTS']);
const directory = fileURLToPath(new URL('../migrations/', import.meta.url));

describe.runIf(enabled)('context PR-number identity', () => {
  it('pins the PR number without freezing mutable metadata and serializes both write orders', async () => {
    await withMigrationFixture(directory, async (f) => {
      await f.up();
      const make = async (ordinal: number, verified = false) => {
        const graph = matrixSteps(randomUUID(), ordinal);
        const row = (table: string) => graph.find((step) => step.table === table)!.row;
        if (verified) {
          const capture = JSON.stringify({
            schemaVersion: 1,
            app: 'review',
            installationId: ordinal,
            repositoryId: ordinal,
            owner: 'synthetic',
            repo: `repo-${ordinal}`,
            pullNumber: 1,
            headSha: 'a'.repeat(40),
            baseSha: 'b'.repeat(40),
            mergeBaseSha: 'c'.repeat(40),
            diff: '',
            files: [],
          });
          Object.assign(row('commit_snapshots'), {
            base_sha: 'b'.repeat(40),
            merge_base_sha: 'c'.repeat(40),
            diff: '',
            files: '[]',
            capture_document: capture,
            capture_content_hash: createHash('sha256').update(capture).digest('hex'),
            capture_app_namespace: 'review',
            capture_installation_id: row('installations')['id'],
            capture_github_app_id: 1,
          });
        }
        const client = await f.admin.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL search_path TO "${f.schema}", public`);
          for (const step of graph) {
            await client.query(insertStep(step));
            if (step.table === 'review_runs') break;
          }
          await client.query('COMMIT');
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          client.release();
        }
        return { context: row('context_snapshots'), pr: row('pull_requests') };
      };
      const first = await make(31);
      const second = await make(32);
      const verified = await make(33, true);
      const a = await f.admin.connect();
      const b = await f.admin.connect();
      try {
        for (const c of [a, b]) await c.query(`SET search_path TO "${f.schema}", public`);
        const number = 'UPDATE pull_requests SET github_pr_number=$2 WHERE id=$1';
        await a.query('BEGIN');
        await a.query(insertStep({ table: 'context_snapshots', row: first.context }));
        await b.query('BEGIN');
        await b.query("SET LOCAL lock_timeout='150ms'");
        await expect(b.query(number, [first.pr['id'], 2])).rejects.toMatchObject({ code: '55P03' });
        await b.query('ROLLBACK');
        await a.query('COMMIT');
        await expect(b.query(number, [first.pr['id'], 2])).rejects.toMatchObject({ code: '23503' });
        await b.query(
          "UPDATE pull_requests SET title='Updated', state='closed', base_ref='new-base' WHERE id=$1",
          [first.pr['id']],
        );
        expect(
          (
            await b.query('SELECT pull_request_number FROM context_snapshots WHERE id=$1', [
              first.context['id'],
            ])
          ).rows,
        ).toEqual([{ pull_request_number: 1 }]);
        await expect(
          b.query(
            insertStep({
              table: 'context_snapshots',
              row: { ...first.context, id: randomUUID(), pull_request_number: 2 },
            }),
          ),
        ).rejects.toMatchObject({ code: '23514' });

        await b.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
        await b.query("SET LOCAL lock_timeout='150ms'");
        await b.query('SELECT * FROM pull_requests WHERE id=$1', [second.pr['id']]);
        await a.query('BEGIN');
        await a.query(number, [second.pr['id'], 2]);
        const stale = { ...second.context, pull_request_number: 1 };
        await b.query('SAVEPOINT blocked');
        await expect(
          b.query(insertStep({ table: 'context_snapshots', row: stale })),
        ).rejects.toMatchObject({ code: '55P03' });
        await b.query('ROLLBACK TO SAVEPOINT blocked');
        await a.query('COMMIT');
        await expect(
          b.query(insertStep({ table: 'context_snapshots', row: stale })),
        ).rejects.toMatchObject({ code: '40001' });
        await b.query('ROLLBACK');
        await expect(
          b.query(insertStep({ table: 'context_snapshots', row: stale })),
        ).rejects.toMatchObject({ code: '23514' });
        // A legacy capture with no caller assertion can only pin the number visible at attachment.
        await b.query(insertStep({ table: 'context_snapshots', row: second.context }));
        expect(
          (
            await b.query('SELECT pull_request_number FROM context_snapshots WHERE id=$1', [
              second.context['id'],
            ])
          ).rows,
        ).toEqual([{ pull_request_number: 2 }]);

        // A verified capture preserves the number acquired earlier. An intervening
        // reassignment is detectable even before any context exists.
        await b.query(number, [verified.pr['id'], 2]);
        await expect(
          b.query(insertStep({ table: 'context_snapshots', row: verified.context })),
        ).rejects.toMatchObject({ code: '23514' });
        await b.query(number, [verified.pr['id'], 1]);
        await b.query(insertStep({ table: 'context_snapshots', row: verified.context }));
      } finally {
        await a.query('ROLLBACK');
        await b.query('ROLLBACK');
        a.release();
        b.release();
      }
    });
  }, 60_000);
});
