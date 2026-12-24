import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startReviewExecutionFixture } from './support/review-execution-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
type Fixture = Awaited<ReturnType<typeof startReviewExecutionFixture>>;

describe.runIf(enabled)('publication timestamp constraint', () => {
  let fixture: Fixture;
  beforeAll(async () => {
    fixture = await startReviewExecutionFixture();
  }, 120_000);
  afterAll(async () => {
    await fixture?.close();
  }, 120_000);

  it('requires a timestamp when inserting or transitioning to published', async () => {
    const run = await fixture.seed();
    const db = fixture.postgres.admin;
    const publication = fixture.table('github_publications');
    const insert = `INSERT INTO ${publication}
      (tenant_id, review_run_id, repository_id, pull_request_id, head_sha, kind,
       idempotency_key, state, published_at)
      SELECT tenant_id, id, repository_id, pull_request_id, head_sha, 'review', $2, $3, $4
      FROM ${fixture.table('review_runs')} WHERE id = $1 RETURNING id, state, published_at`;
    await expect(db.query(insert, [run.runId, 'invalid', 'published', null])).rejects.toMatchObject(
      {
        code: '23514',
      },
    );
    const pending = await db.query(insert, [run.runId, 'pending', 'pending', null]);
    const id = pending.rows[0].id;
    await expect(
      db.query(`UPDATE ${publication} SET state = 'published' WHERE id = $1`, [id]),
    ).rejects.toMatchObject({ code: '23514' });
    const unchanged = await db.query(
      `SELECT state, published_at FROM ${publication} WHERE id = $1`,
      [id],
    );
    expect(unchanged.rows[0]).toEqual({ state: 'pending', published_at: null });
    const published = await db.query(
      `UPDATE ${publication} SET state = 'published', published_at = $2 WHERE id = $1 RETURNING state, published_at`,
      [id, '2026-01-02T03:04:05Z'],
    );
    expect(published.rows[0]).toEqual({
      state: 'published',
      published_at: new Date('2026-01-02T03:04:05Z'),
    });
  });
});
