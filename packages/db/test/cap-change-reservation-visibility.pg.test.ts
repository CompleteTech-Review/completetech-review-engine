import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { evaluateSpendGate } from '@ctr/core';
import type { PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import { configureSpendCaps } from '../src/spend-cap-configuration.js';
import { runMigrations } from '../src/migrations.js';
import { readSpendHeadroom, spendCapViolation } from '../src/spend-caps.js';
import type { TenantDatabase } from '../src/tenant-database.js';
import { startDisposablePostgres } from './support/disposable-postgres.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

describe.runIf(enabled)('committed cap visibility to reservations on owned PostgreSQL', () => {
  it.each(['commit', 'rollback'] as const)(
    'makes the %s cap edit visible to blocked admission and existing headroom',
    async (finishEdit) => {
      const postgres = await startDisposablePostgres();
      let editor: PoolClient | undefined;
      let admission: PoolClient | undefined;
      try {
        const { schema, admin } = postgres;
        const t = (name: string) => `"${schema}"."${name}"`;
        await runMigrations(postgres.worker, {
          directory: fileURLToPath(new URL('../migrations/', import.meta.url)),
          schema,
        });

        const seed = async (slug: string) => {
          const tenantId = randomUUID();
          await admin.query(
            `INSERT INTO ${t('tenants')} (id, slug, name) VALUES ($1, $2, 'Caps')`,
            [tenantId, `${slug}-${tenantId}`],
          );
          const account = await admin.query<{ id: string }>(
            `INSERT INTO ${t('usage_ledger_accounts')}
               (tenant_id, review_unit_balance, monetary_balance_micros, safety_reserve_units,
                daily_cost_cap_micros, monthly_cost_cap_micros, run_max_cost_micros)
             VALUES ($1, 1000, 1000000, 0, 1000, 2000, 1000) RETURNING id`,
            [tenantId],
          );
          const org = await admin.query<{ id: string }>(
            `INSERT INTO ${t('organizations')} (tenant_id, github_org_id, login)
             VALUES ($1, $2, $3) RETURNING id`,
            [tenantId, Math.floor(Math.random() * 1_000_000_000), slug],
          );
          const installation = await admin.query<{ id: string }>(
            `INSERT INTO ${t('installations')}
               (tenant_id, organization_id, github_installation_id, app_slug)
             VALUES ($1, $2, $3, 'completetech-review') RETURNING id`,
            [tenantId, org.rows[0]!.id, Math.floor(Math.random() * 1_000_000_000)],
          );
          const repository = await admin.query<{ id: string }>(
            `INSERT INTO ${t('repositories')}
               (tenant_id, organization_id, installation_id, github_repo_id, full_name)
             VALUES ($1, $2, $3, $4, $5) RETURNING id`,
            [
              tenantId,
              org.rows[0]!.id,
              installation.rows[0]!.id,
              Math.floor(Math.random() * 1_000_000_000),
              `${slug}/repo`,
            ],
          );
          const pr = await admin.query<{ id: string }>(
            `INSERT INTO ${t('pull_requests')}
               (tenant_id, repository_id, github_pr_number, title, author_login, base_ref, head_ref, state)
             VALUES ($1, $2, 1, 'Caps', 'author', 'main', 'feature', 'open') RETURNING id`,
            [tenantId, repository.rows[0]!.id],
          );
          const snapshot = await admin.query<{ id: string }>(
            `INSERT INTO ${t('commit_snapshots')}
               (tenant_id, repository_id, pull_request_id, head_sha, base_sha, files)
             VALUES ($1, $2, $3, $4, $5, '[]'::jsonb) RETURNING id`,
            [tenantId, repository.rows[0]!.id, pr.rows[0]!.id, 'a'.repeat(40), 'b'.repeat(40)],
          );
          const run = await admin.query<{ id: string }>(
            `INSERT INTO ${t('review_runs')}
               (tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha, idempotency_key)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
            [
              tenantId,
              repository.rows[0]!.id,
              pr.rows[0]!.id,
              snapshot.rows[0]!.id,
              'a'.repeat(40),
              `cap-visibility-${slug}-${tenantId}`,
            ],
          );
          return { tenantId, accountId: account.rows[0]!.id, runId: run.rows[0]!.id };
        };
        const target = await seed('target');
        const other = await seed('control');
        const reserve = (
          tenantId: string,
          accountId: string,
          runId: string,
          key: string,
          cost: number,
        ) =>
          admin
            .query<{ id: string }>(
              `SELECT ${t('reserve_usage')}($1, $2, $3::uuid, $4, 1, $5) AS id`,
              [tenantId, accountId, runId, key, cost],
            )
            .then((result) => result.rows[0]!.id);
        const initial = await reserve(
          target.tenantId,
          target.accountId,
          target.runId,
          'initial',
          400,
        );
        const controlReservation = await reserve(
          other.tenantId,
          other.accountId,
          other.runId,
          'control',
          100,
        );

        editor = await admin.connect();
        admission = await admin.connect();
        await editor.query('BEGIN');
        await editor.query(`SET LOCAL search_path TO "${schema}", pg_catalog`);
        await admission.query(`SET search_path TO "${schema}", pg_catalog`);
        const editorPid = await editor.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        const initialHeadroom = await readSpendHeadroom(editor, target.tenantId, initial);
        const controlBefore = await readSpendHeadroom(
          admission,
          other.tenantId,
          controlReservation,
        );
        expect(initialHeadroom).toMatchObject({
          dailyRemainingMicros: 600,
          monthlyRemainingMicros: 1600,
          runRemainingMicros: 600,
        });

        const enteredEdit = barrier();
        const holdEdit = barrier();
        const database = {
          transaction: async (
            _tenantId: string,
            operation: (queries: PoolClient) => Promise<void>,
          ) => {
            await operation(editor!);
            enteredEdit.release();
            await holdEdit.promise;
          },
          close: async () => {},
        } as TenantDatabase;
        const authorize = async () => ({
          tenantId: target.tenantId,
          actor: { type: 'user' as const, id: 'synthetic-cap-admin' },
        });
        const edit = configureSpendCaps(database, authorize, {
          tenantId: target.tenantId,
          accountId: target.accountId,
          caps: { daily: 600, monthly: 700, run: 600 },
        });
        await enteredEdit.promise;

        const admissionPid = await admission.query<{ pid: number }>(
          'SELECT pg_backend_pid() AS pid',
        );
        const candidate = admission
          .query<{ id: string }>(
            `SELECT ${t('reserve_usage')}($1, $2, $3::uuid, $4, 1, $5) AS id`,
            [target.tenantId, target.accountId, target.runId, 'during-edit', 200],
          )
          .then((result) => result.rows[0]!.id);
        let blocked = false;
        for (let attempt = 0; attempt < 100; attempt += 1) {
          const state = await admin.query<{ blocked: boolean }>(
            'SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS blocked',
            [editorPid.rows[0]!.pid, admissionPid.rows[0]!.pid],
          );
          if (state.rows[0]!.blocked) {
            blocked = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(blocked).toBe(true);

        const controlAdmission = await reserve(
          other.tenantId,
          other.accountId,
          other.runId,
          'control-during-edit',
          50,
        );
        expect(await readSpendHeadroom(admission, other.tenantId, controlReservation)).toEqual(
          controlBefore,
        );
        expect(
          (await readSpendHeadroom(admission, other.tenantId, controlAdmission))
            .dailyRemainingMicros,
        ).toBe(850);

        if (finishEdit === 'commit') await editor.query('COMMIT');
        else await editor.query('ROLLBACK');
        holdEdit.release();
        await edit;
        const outcome = await candidate.then(
          (id) => ({ kind: 'admitted' as const, id }),
          (error: unknown) => ({ kind: spendCapViolation(error) ?? 'error' }),
        );

        const events = await admin.query<{
          old_daily: string;
          old_monthly: string;
          old_run: string;
          new_daily: string;
          new_monthly: string;
          new_run: string;
        }>(
          `SELECT details->>'old_daily' AS old_daily, details->>'old_monthly' AS old_monthly,
                  details->>'old_run' AS old_run, details->>'new_daily' AS new_daily,
                  details->>'new_monthly' AS new_monthly, details->>'new_run' AS new_run
             FROM ${t('audit_events')} WHERE tenant_id = $1
               AND action = 'configuration.spend_caps_updated' AND resource_id = $2`,
          [target.tenantId, target.accountId],
        );
        if (finishEdit === 'commit') {
          expect(outcome.kind).toBe('admitted');
          expect(events.rows).toEqual([
            {
              old_daily: '1000',
              old_monthly: '2000',
              old_run: '1000',
              new_daily: '600',
              new_monthly: '700',
              new_run: '600',
            },
          ]);
          const after = await readSpendHeadroom(admission, target.tenantId, initial);
          expect(after).toMatchObject({
            dailyRemainingMicros: 0,
            monthlyRemainingMicros: 0,
            runRemainingMicros: 0,
          });
          expect(evaluateSpendGate(after, 1).allowed).toBe(false);
          expect(
            await reserve(target.tenantId, target.accountId, target.runId, 'over-boundary', 1).then(
              () => 'admitted',
              (error: unknown) => spendCapViolation(error),
            ),
          ).toBe('run');
        } else {
          expect(outcome.kind).toBe('admitted');
          expect(events.rows).toEqual([]);
          const after = await readSpendHeadroom(admission, target.tenantId, initial);
          expect(after).toMatchObject({
            dailyRemainingMicros: 400,
            monthlyRemainingMicros: 1400,
            runRemainingMicros: 400,
          });
          expect(evaluateSpendGate(after, 400).allowed).toBe(true);
          expect(evaluateSpendGate(after, 401).allowed).toBe(false);
        }
        expect(await readSpendHeadroom(admission, other.tenantId, controlReservation)).toEqual(
          controlBefore,
        );
      } finally {
        editor?.release();
        admission?.release();
        await postgres.close();
      }
    },
  );
});
