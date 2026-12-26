import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrations.js';
import { startDisposablePostgres } from './support/disposable-postgres.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const migrations = fileURLToPath(new URL('../migrations/', import.meta.url));

describe.runIf(enabled)('token accounting on PostgreSQL 16', () => {
  it('settles cold, warm, and partial failed invocations once under the same review reservation', async () => {
    const postgres = await startDisposablePostgres();
    try {
      const { admin, schema, worker } = postgres;
      const table = (name: string) => `"${schema}"."${name}"`;
      await runMigrations(worker, { directory: migrations, schema });

      const review = await admin.query<{ tenant_id: string; id: string }>(
        `WITH tenant AS (
           INSERT INTO ${table('tenants')} (slug, name)
           VALUES ('synthetic-token-accounting', 'Synthetic token accounting') RETURNING id
         ), organization AS (
           INSERT INTO ${table('organizations')} (tenant_id, github_org_id, login)
           SELECT id, 1, 'synthetic' FROM tenant RETURNING id, tenant_id
         ), installation AS (
           INSERT INTO ${table('installations')}
             (tenant_id, organization_id, github_installation_id, app_slug)
           SELECT tenant_id, id, 2, 'completetech-review' FROM organization
           RETURNING id, tenant_id, organization_id
         ), repository AS (
           INSERT INTO ${table('repositories')}
             (tenant_id, organization_id, installation_id, github_repo_id, full_name)
           SELECT tenant_id, organization_id, id, 3, 'synthetic/repo' FROM installation
           RETURNING id, tenant_id
         ), pull_request AS (
           INSERT INTO ${table('pull_requests')}
             (tenant_id, repository_id, github_pr_number, title, author_login, base_ref, head_ref, state)
           SELECT tenant_id, id, 1, 'Synthetic change', 'synthetic', 'main', 'topic', 'open'
           FROM repository RETURNING id, tenant_id, repository_id
         ), snapshot AS (
           INSERT INTO ${table('commit_snapshots')}
             (tenant_id, repository_id, pull_request_id, head_sha, base_sha, files)
           SELECT tenant_id, repository_id, id, repeat('a', 40), repeat('b', 40), '[]'::jsonb
           FROM pull_request RETURNING id, tenant_id, repository_id, pull_request_id, head_sha
         )
         INSERT INTO ${table('review_runs')}
           (tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha)
         SELECT tenant_id, repository_id, pull_request_id, id, head_sha FROM snapshot
         RETURNING tenant_id, id`,
      );
      const { tenant_id: tenantId, id: runId } = review.rows[0]!;
      const account = await admin.query<{ id: string }>(
        `INSERT INTO ${table('usage_ledger_accounts')}
           (tenant_id, review_unit_balance, monetary_balance_micros)
         VALUES ($1, 100, 10000) RETURNING id`,
        [tenantId],
      );
      const reservation = await admin.query<{ id: string }>(
        `INSERT INTO ${table('usage_reservations')}
           (tenant_id, account_id, review_run_id, requested_units, requested_cost_micros, idempotency_key)
         VALUES ($1, $2, $3, 20, 2000, 'synthetic-reservation') RETURNING id`,
        [tenantId, account.rows[0]!.id, runId],
      );
      const reservationId = reservation.rows[0]!.id;
      const provider = 'synthetic-provider';
      const model = 'synthetic-model';
      const invocations = [
        {
          key: 'cold',
          input: 900,
          output: 120,
          cacheRead: 0,
          cacheWrite: 640,
          cost: '1100',
          units: '6.2500',
          status: 'completed',
        },
        {
          key: 'warm',
          input: 920,
          output: 105,
          cacheRead: 640,
          cacheWrite: 0,
          cost: '375',
          units: '2.5000',
          status: 'completed',
        },
        {
          key: 'partial-failure',
          input: 200,
          output: 15,
          cacheRead: 80,
          cacheWrite: 0,
          cost: '125',
          units: '0.7500',
          status: 'failed',
        },
      ];
      const insertInvocation = (invocation: (typeof invocations)[number]) =>
        admin.query<{ id: string }>(
          `INSERT INTO ${table('model_invocations')}
             (tenant_id, reservation_id, review_run_id, provider, model, idempotency_key,
              input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
              cost_micros, billable_units, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
           RETURNING id`,
          [
            tenantId,
            reservationId,
            runId,
            provider,
            model,
            invocation.key,
            invocation.input,
            invocation.output,
            invocation.cacheRead,
            invocation.cacheWrite,
            invocation.cost,
            invocation.units,
            invocation.status,
          ],
        );
      const expectedEvents = [];
      for (const invocation of invocations) {
        const inserted = await insertInvocation(invocation);
        const invocationId = inserted.rows[0]!.id;
        expectedEvents.push({
          tenant_id: tenantId,
          reservation_id: reservationId,
          review_run_id: runId,
          kind: 'model',
          units: invocation.units,
          cost_micros: invocation.cost,
          idempotency_key: `model-invocation:${invocationId}`,
          details: {
            invocation_id: invocationId,
            provider,
            model,
            input_tokens: invocation.input,
            output_tokens: invocation.output,
            cache_read_tokens: invocation.cacheRead,
            cache_write_tokens: invocation.cacheWrite,
          },
        });
      }
      await expect(insertInvocation(invocations[1]!)).rejects.toMatchObject({ code: '23505' });

      const events = await admin.query(
        `SELECT tenant_id, reservation_id, review_run_id, kind, units, cost_micros,
                idempotency_key, details
         FROM ${table('usage_events')} WHERE reservation_id = $1`,
        [reservationId],
      );
      expect(events.rows).toHaveLength(expectedEvents.length);
      expect(events.rows).toEqual(expect.arrayContaining(expectedEvents));

      const settlement = await admin.query(
        `INSERT INTO ${table('usage_settlements')} (tenant_id, reservation_id, currency)
         VALUES ($1, $2, 'USD')
         RETURNING settled_units, settled_cost_micros, released_units, released_cost_micros`,
        [tenantId, reservationId],
      );
      expect(settlement.rows).toEqual([
        {
          settled_units: '9.5000',
          settled_cost_micros: '1600',
          released_units: '10.5000',
          released_cost_micros: '400',
        },
      ]);
    } finally {
      await postgres.close();
    }
  });
});
