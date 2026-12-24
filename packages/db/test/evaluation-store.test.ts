import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { QueryResultRow } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  evaluationDocumentDigest,
  openEvaluationStore,
  type EvaluationBeginRequest,
  type EvaluationCaseResult,
  type EvaluationMetrics,
  type EvaluationOutcome,
} from '../src/evaluation-store.js';
import type { TenantDatabase, TenantQueries } from '../src/tenant-database.js';
import { startEvaluationFixture } from './support/evaluation-fixture.js';

function request(tenantId = randomUUID(), runId = randomUUID()): EvaluationBeginRequest {
  const corpusProvenance = {
    id: 'synthetic-eval',
    revision: 'fixture-not-production',
    format: 'companion-v1+exact-matchers/v1' as const,
    manifestDigest: 'a'.repeat(64),
    cases: [
      {
        id: 'case-positive',
        caseDigest: 'b'.repeat(64),
        baseDigest: 'c'.repeat(64),
        headDigest: 'd'.repeat(64),
        diffDigest: 'e'.repeat(64),
        expectedFindings: 1,
      },
    ],
  };
  const configuration = {
    mode: 'mock-default-v1' as const,
    agent: 'mock-reviewer' as const,
    agentVersion: '1.0.0' as const,
    model: 'ctr-mock/heuristic-v1' as const,
    preset: 'default' as const,
    perCaseTimeoutMs: 1000,
    totalTimeoutMs: 1000,
  };
  return {
    tenantId,
    runId,
    corpusDigest: evaluationDocumentDigest(corpusProvenance),
    configurationDigest: evaluationDocumentDigest(configuration),
    corpusProvenance,
    configuration,
    runtimeProvenance: {
      runnerVersion: 'ctr-eval/mock-default-v1',
      nodeVersion: process.version,
      executableDigest: 'f'.repeat(64),
    },
    leaseMs: 5000,
  };
}
function result(): EvaluationCaseResult {
  return {
    caseId: 'case-positive',
    caseDigest: 'b'.repeat(64),
    headDigest: 'd'.repeat(64),
    resultDigest: '9'.repeat(64),
    status: 'completed',
    truePositives: 1,
    falsePositives: 0,
    falseNegatives: 0,
    blockingTruePositives: 1,
    blockingFalsePositives: 0,
    expectedFindings: 1,
    actualFindings: 1,
    clean: false,
    falseBlock: false,
    inlineComments: 1,
    elapsedMs: 12,
    inputTokens: 40,
    outputTokens: 24,
  };
}
const metrics: EvaluationMetrics = {
  truePositives: 1,
  falsePositives: 0,
  falseNegatives: 0,
  precision: 1,
  recall: 1,
  blockingTruePositives: 1,
  blockingFalsePositives: 0,
  blockingPrecision: 1,
  cleanCases: 0,
  falseBlocks: 0,
  falseBlockRate: null,
  inlineCommentsPerPr: 1,
  meanLatencyMs: 12,
  inputTokens: 40,
  outputTokens: 24,
  cost: null,
  costStatus: 'not_measured',
};
const completed: EvaluationOutcome = { status: 'completed', metrics };

// These assertions exercise input refusal before a connection, not a SQL emulation.
describe('evaluation store plain metadata boundary', () => {
  const transaction = vi.fn();
  const db = { transaction, close: async () => {} } as TenantDatabase;
  it('canonicalizes object keys and refuses hooks, hidden properties and sparse arrays', () => {
    expect(evaluationDocumentDigest({ z: 1, a: 2 })).toBe(evaluationDocumentDigest({ a: 2, z: 1 }));
    const hook = vi.fn(() => 1);
    expect(() =>
      evaluationDocumentDigest({
        get value() {
          return hook();
        },
      }),
    ).toThrow();
    expect(hook).not.toHaveBeenCalled();
    const trap = vi.fn();
    expect(() =>
      evaluationDocumentDigest(
        new Proxy(
          {},
          {
            getPrototypeOf() {
              trap();
              return Object.prototype;
            },
          },
        ),
      ),
    ).toThrow();
    expect(trap).not.toHaveBeenCalled();
    expect(() =>
      evaluationDocumentDigest(Object.defineProperty({}, 'hidden', { value: 'secret' })),
    ).toThrow();
    const sparse: number[] = [];
    sparse[1] = 1;
    expect(() => evaluationDocumentDigest(sparse)).toThrow();
    expect(() => evaluationDocumentDigest({ value: 'x'.repeat(140000) })).toThrow();
    expect(() =>
      evaluationDocumentDigest(Array.from({ length: 100 }, () => 'x'.repeat(2000))),
    ).toThrow();
    expect(() => evaluationDocumentDigest({ value: '\ud800' })).toThrow();
  });
  it('refuses fake live identities and mismatched digest before acquiring a connection', async () => {
    transaction.mockClear();
    const store = openEvaluationStore(db);
    const r = request();
    await expect(
      store.begin({
        ...r,
        configuration: { ...r.configuration, mode: 'live' } as unknown as typeof r.configuration,
      }),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    await expect(store.begin({ ...r, configurationDigest: '1'.repeat(64) })).rejects.toMatchObject({
      reason: 'invalid_input',
    });
    expect(transaction).not.toHaveBeenCalled();
  });
  it('refuses more inline comments than actual findings before acquiring a connection', async () => {
    transaction.mockClear();
    const r = request();
    await expect(
      openEvaluationStore(db).finish({
        tenantId: r.tenantId,
        runId: r.runId,
        epoch: '1',
        outcome: { status: 'completed', metrics: { ...metrics, inlineCommentsPerPr: 2 } },
        results: [{ ...result(), inlineComments: 2 }],
      }),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    expect(transaction).not.toHaveBeenCalled();
  });
  it('refuses passing ratios for absent results and any raw-body metric field', async () => {
    transaction.mockClear();
    const store = openEvaluationStore(db);
    const r = request();
    await expect(
      store.finish({
        tenantId: r.tenantId,
        runId: r.runId,
        epoch: '1',
        outcome: completed,
        results: [],
      }),
    ).rejects.toMatchObject({ reason: 'invalid_outcome' });
    await expect(
      store.finish({
        tenantId: r.tenantId,
        runId: r.runId,
        epoch: '1',
        outcome: {
          status: 'completed',
          metrics: { ...metrics, body: 'must not persist' } as EvaluationMetrics,
        },
        results: [result()],
      }),
    ).rejects.toMatchObject({ reason: 'invalid_outcome' });
    expect(transaction).not.toHaveBeenCalled();
  });
});

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
describe.skipIf(!enabled)('evaluation metadata through real restricted PostgreSQL roles', () => {
  let fixture: Awaited<ReturnType<typeof startEvaluationFixture>>;
  let store: ReturnType<typeof openEvaluationStore>;
  beforeAll(async () => {
    fixture = await startEvaluationFixture();
    store = openEvaluationStore(fixture.database);
  }, 30000);
  afterAll(async () => {
    await fixture?.close();
  });
  async function seeded() {
    return request(await fixture.seedTenant());
  }
  async function finish(r: EvaluationBeginRequest, epoch = '1') {
    return store.finish({
      tenantId: r.tenantId,
      runId: r.runId,
      epoch,
      outcome: completed,
      results: [result()],
    });
  }
  it('commits a scored receipt and converges begin/finish replay with original runtime provenance', async () => {
    const r = await seeded();
    const grants = await fixture.postgres.admin.query<{ can_update: boolean }>(
      "SELECT pg_catalog.has_table_privilege($1,$2,'UPDATE') AS can_update",
      [fixture.role, fixture.table('eval_corpora')],
    );
    expect(grants.rows[0]?.can_update).toBe(false);
    expect(await store.begin(r)).toEqual({ kind: 'claimed', epoch: '1' });
    const first = await finish(r);
    expect(first.replayed).toBe(false);
    const again = await store.begin({
      ...r,
      runtimeProvenance: { ...r.runtimeProvenance, executableDigest: '8'.repeat(64) },
    });
    expect(again).toEqual({ kind: 'replayed', receipt: { ...first, replayed: true } });
    expect(await finish(r)).toEqual({ ...first, replayed: true });
    expect(await store.read({ tenantId: r.tenantId, runId: r.runId })).toEqual({
      ...first,
      replayed: true,
    });
    expect(
      await fixture.postgres.admin.query(
        `SELECT 1 FROM ${fixture.table('eval_results')} WHERE tenant_id=$1 AND run_id=$2`,
        [r.tenantId, r.runId],
      ),
    ).toMatchObject({ rowCount: 1 });
  });
  it('serializes concurrent equal claims and preserves typed identity conflicts outside factory redaction', async () => {
    const r = await seeded();
    const claimed = await Promise.all([store.begin(r), store.begin(r)]);
    expect(claimed.map((c) => c.kind).sort()).toEqual(['busy', 'claimed']);
    const cfg = { ...r.configuration, totalTimeoutMs: 2000 };
    await expect(
      store.begin({ ...r, configuration: cfg, configurationDigest: evaluationDocumentDigest(cfg) }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    await expect(
      store.begin({
        ...r,
        runtimeProvenance: { ...r.runtimeProvenance, executableDigest: '7'.repeat(64) },
      }),
    ).rejects.toMatchObject({ reason: 'conflict' });
  });
  it('fences an expired owner and permits a fresh exact-provenance claim', async () => {
    const r = { ...(await seeded()), leaseMs: 20 };
    await store.begin(r);
    // Observe actual server expiry rather than assuming a scheduler delay.
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      const row = await fixture.postgres.admin.query<{ expired: boolean }>(
        `SELECT lease_until<=clock_timestamp() AS expired FROM ${fixture.table('eval_runs')} WHERE tenant_id=$1 AND run_id=$2`,
        [r.tenantId, r.runId],
      );
      if (row.rows[0]?.expired) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const next = await store.begin({ ...r, leaseMs: 5000 });
    expect(next).toEqual({ kind: 'claimed', epoch: '2' });
    await expect(finish(r, '1')).rejects.toMatchObject({ reason: 'stale_lease' });
    expect((await finish(r, '2')).outcome.status).toBe('completed');
  });
  it('binds baseline references to completed exact corpus/config and same tenant', async () => {
    const r = await seeded();
    await store.begin(r);
    const prior = await finish(r);
    const next = {
      ...r,
      runId: randomUUID(),
      baselineRunId: r.runId,
      runtimeProvenance: { ...r.runtimeProvenance, executableDigest: '6'.repeat(64) },
    };
    expect(await store.begin(next)).toEqual({ kind: 'claimed', epoch: '1' });
    expect((await finish(next)).baselineRunId).toBe(r.runId);
    expect(
      await store.baseline(r.tenantId, r.runId, r.corpusDigest, r.configurationDigest),
    ).toEqual({ ...prior, replayed: true });
    const foreign = await seeded();
    await expect(store.begin({ ...foreign, baselineRunId: r.runId })).rejects.toMatchObject({
      reason: 'invalid_baseline',
    });
    await expect(
      store.baseline(r.tenantId, r.runId, '5'.repeat(64), r.configurationDigest),
    ).rejects.toMatchObject({ reason: 'invalid_baseline' });
  });
  it('cannot observe or finalize another tenant run and enforces RLS on every evaluation table', async () => {
    const a = await seeded(),
      b = await seeded();
    await store.begin(a);
    await finish(a);
    expect(await store.read({ tenantId: b.tenantId, runId: a.runId })).toBeUndefined();
    await expect(
      store.finish({
        tenantId: b.tenantId,
        runId: a.runId,
        epoch: '1',
        outcome: completed,
        results: [result()],
      }),
    ).rejects.toMatchObject({ reason: 'stale_lease' });
    await fixture.database.transaction(b.tenantId, async (q) => {
      for (const table of ['eval_corpora', 'eval_runs', 'eval_results'])
        expect(
          (await q.query(`SELECT 1 FROM ${table} WHERE tenant_id=$1`, [a.tenantId])).rowCount,
        ).toBe(0);
    });
  });
  it('refuses changed corpus/result identity and fabricated or incomplete metrics without partial writes', async () => {
    const r = await seeded();
    await store.begin(r);
    await expect(
      store.finish({
        tenantId: r.tenantId,
        runId: r.runId,
        epoch: '1',
        outcome: completed,
        results: [{ ...result(), caseDigest: '4'.repeat(64) }],
      }),
    ).rejects.toMatchObject({ reason: 'invalid_outcome' });
    await expect(
      store.finish({
        tenantId: r.tenantId,
        runId: r.runId,
        epoch: '1',
        outcome: { status: 'completed', metrics: { ...metrics, precision: 0 } },
        results: [result()],
      }),
    ).rejects.toMatchObject({ reason: 'invalid_outcome' });
    expect(
      (
        await fixture.postgres.admin.query(
          `SELECT 1 FROM ${fixture.table('eval_results')} WHERE tenant_id=$1 AND run_id=$2`,
          [r.tenantId, r.runId],
        )
      ).rowCount,
    ).toBe(0);
    expect((await finish(r)).outcome.status).toBe('completed');
  });
  it('rejects direct result writes whose inline counts exceed findings', async () => {
    const r = await seeded();
    await store.begin(r);
    await expect(
      fixture.database.transaction(r.tenantId, (q) =>
        q.query(
          'INSERT INTO eval_results(tenant_id,run_id,case_id,result) VALUES($1,$2,$3,$4::jsonb)',
          [
            r.tenantId,
            r.runId,
            'case-positive',
            JSON.stringify({ ...result(), inlineComments: 2 }),
          ],
        ),
      ),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect(
      (
        await fixture.postgres.admin.query(
          `SELECT 1 FROM ${fixture.table('eval_results')} WHERE tenant_id=$1 AND run_id=$2`,
          [r.tenantId, r.runId],
        )
      ).rowCount,
    ).toBe(0);
    expect((await finish(r)).outcome.status).toBe('completed');
  });
  it('persists cancellation/incomplete and explicit not-run labels without inventing a quality score', async () => {
    const r = await seeded();
    await store.begin(r);
    const untouched: EvaluationCaseResult = {
      ...result(),
      status: 'not_run',
      resultDigest: null,
      truePositives: 0,
      blockingTruePositives: 0,
      actualFindings: 0,
      inlineComments: 0,
      elapsedMs: 0,
      inputTokens: 0,
      outputTokens: 0,
    };
    const receipt = await store.finish({
      tenantId: r.tenantId,
      runId: r.runId,
      epoch: '1',
      outcome: { status: 'cancelled', metrics: null },
      results: [untouched],
    });
    expect(receipt.outcome).toEqual({ status: 'cancelled', metrics: null });
    await expect(
      store.baseline(r.tenantId, r.runId, r.corpusDigest, r.configurationDigest),
    ).rejects.toMatchObject({ reason: 'invalid_baseline' });
  });
  it('uses confirmed COMMIT: a swallowed post-operation SQL error cannot report completion', async () => {
    const r = await seeded();
    await store.begin(r);
    const aborted: TenantDatabase = {
      close: async () => {},
      transaction: (tenantId, operation, signal) =>
        fixture.database.transaction(
          tenantId,
          async (q) => {
            const value = await operation(q);
            await q.query('SELECT 1/0').catch(() => undefined);
            return value;
          },
          signal,
        ),
    };
    await expect(
      openEvaluationStore(aborted).finish({
        tenantId: r.tenantId,
        runId: r.runId,
        epoch: '1',
        outcome: completed,
        results: [result()],
      }),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect(
      (
        await fixture.postgres.admin.query(
          `SELECT status FROM ${fixture.table('eval_runs')} WHERE tenant_id=$1 AND run_id=$2`,
          [r.tenantId, r.runId],
        )
      ).rows[0],
    ).toEqual({ status: 'running' });
    expect(
      (
        await fixture.postgres.admin.query(
          `SELECT 1 FROM ${fixture.table('eval_results')} WHERE tenant_id=$1 AND run_id=$2`,
          [r.tenantId, r.runId],
        )
      ).rowCount,
    ).toBe(0);
  });
  it('cancels between insert and final CAS without committing partial evidence', async () => {
    const r = await seeded();
    await store.begin(r);
    const controller = new AbortController();
    const cancelled: TenantDatabase = {
      close: async () => {},
      transaction: (tenantId, operation, signal) =>
        fixture.database.transaction(
          tenantId,
          async (q) => {
            const guarded: TenantQueries = {
              query: async <R extends QueryResultRow>(sql: string, values?: unknown[]) => {
                const value = await q.query<R>(sql, values);
                if (sql.startsWith('INSERT INTO eval_results')) controller.abort();
                return value;
              },
            };
            return operation(guarded);
          },
          signal,
        ),
    };
    await expect(
      openEvaluationStore(cancelled).finish(
        {
          tenantId: r.tenantId,
          runId: r.runId,
          epoch: '1',
          outcome: completed,
          results: [result()],
        },
        controller.signal,
      ),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect(
      (
        await fixture.postgres.admin.query(
          `SELECT 1 FROM ${fixture.table('eval_results')} WHERE tenant_id=$1 AND run_id=$2`,
          [r.tenantId, r.runId],
        )
      ).rowCount,
    ).toBe(0);
  });
  it('refuses terminal/corpus/result mutation even when a test grants broad table DML', async () => {
    const r = await seeded();
    await store.begin(r);
    await finish(r);
    await fixture.postgres.admin.query(
      `GRANT UPDATE,DELETE ON ${fixture.table('eval_corpora')},${fixture.table('eval_results')} TO ${fixture.role}`,
    );
    for (const [table, sql] of [
      ['eval_corpora', 'SET provenance=provenance'],
      ['eval_runs', "SET status='running',outcome=NULL,evidence_digest=NULL,completed_at=NULL"],
      ['eval_results', 'SET result=result'],
    ]) {
      await expect(
        fixture.database.transaction(r.tenantId, (q) =>
          q.query(`UPDATE ${table} ${sql} WHERE tenant_id=$1`, [r.tenantId]),
        ),
      ).rejects.toMatchObject({ reason: 'unavailable' });
      await expect(
        fixture.database.transaction(r.tenantId, (q) =>
          q.query(`DELETE FROM ${table} WHERE tenant_id=$1`, [r.tenantId]),
        ),
      ).rejects.toMatchObject({ reason: 'unavailable' });
    }
  });
  it('refuses owner direct and cascading truncation and atomically refuses retained-evidence inverse', async () => {
    const r = await seeded();
    await store.begin(r);
    await finish(r);
    const owner = await fixture.postgres.worker.connect();
    try {
      // Check each definition independently: a different cascade trigger can fire first.
      const triggers = await fixture.postgres.admin.query<{
        relation: string;
        trigger_name: string;
        tgtype: number;
        tgenabled: string;
        function_schema: string;
        function_name: string;
      }>(
        `SELECT c.relname AS relation, t.tgname AS trigger_name, t.tgtype::integer AS tgtype,
                t.tgenabled, pn.nspname AS function_schema, p.proname AS function_name
           FROM pg_catalog.pg_trigger t
           JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
           JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid
           JOIN pg_catalog.pg_namespace pn ON pn.oid = p.pronamespace
          WHERE n.nspname = $1 AND c.relname = ANY($2::text[])
            AND NOT t.tgisinternal AND t.tgname = c.relname || '_no_truncate'
          ORDER BY c.relname`,
        [fixture.schema, ['eval_corpora', 'eval_runs', 'eval_results']],
      );
      // tgtype 34 is BEFORE | TRUNCATE, with no ROW or other event bits.
      expect(triggers.rows).toEqual(
        ['eval_corpora', 'eval_results', 'eval_runs'].map((relation) => ({
          relation,
          trigger_name: `${relation}_no_truncate`,
          tgtype: 34,
          tgenabled: 'O',
          function_schema: fixture.schema,
          function_name: 'evaluation_immutable',
        })),
      );
      for (const table of ['eval_corpora', 'eval_runs', 'eval_results']) {
        // CASCADE reaches dependent tables even when the targeted table itself has FKs.
        await expect(owner.query(`TRUNCATE ${fixture.table(table)} CASCADE`)).rejects.toMatchObject(
          {
            code: '23514',
            message: 'evaluation evidence is immutable',
            where: expect.stringContaining('evaluation_immutable()'),
          },
        );
      }
      await expect(owner.query(`TRUNCATE ${fixture.table('eval_results')}`)).rejects.toMatchObject({
        code: '23514',
        message: 'evaluation evidence is immutable',
        where: expect.stringContaining('evaluation_immutable()'),
      });
      // A direct statement listing all FK-related tables must also fail.
      await expect(
        owner.query(
          `TRUNCATE ${fixture.table('eval_corpora')}, ${fixture.table('eval_runs')}, ${fixture.table('eval_results')}`,
        ),
      ).rejects.toMatchObject({
        code: '23514',
        message: 'evaluation evidence is immutable',
        where: expect.stringContaining('evaluation_immutable()'),
      });
      // Existing guards on other tables may refuse this upstream cascade first.
      await expect(owner.query(`TRUNCATE ${fixture.table('tenants')} CASCADE`)).rejects.toThrow();
      await owner.query('BEGIN');
      try {
        await owner.query(`SET LOCAL search_path TO "${fixture.schema}", pg_catalog`);
        const down = readFileSync(
          fileURLToPath(new URL('../migrations/0041_evaluation_runtime.down.sql', import.meta.url)),
          'utf8',
        );
        await expect(owner.query(down)).rejects.toMatchObject({ code: '55000' });
      } finally {
        await owner.query('ROLLBACK');
      }
      const flags = await fixture.postgres.admin.query<{
        relname: string;
        relforcerowsecurity: boolean;
      }>(
        `SELECT relname, relforcerowsecurity FROM pg_catalog.pg_class WHERE oid = ANY($1::regclass[]) ORDER BY relname`,
        [['eval_corpora', 'eval_runs', 'eval_results'].map((table) => fixture.table(table))],
      );
      expect(flags.rows).toHaveLength(3);
      expect(flags.rows.every((row) => row.relforcerowsecurity)).toBe(true);
      for (const table of ['eval_corpora', 'eval_runs', 'eval_results']) {
        const rows = await fixture.postgres.admin.query(
          `SELECT 1 FROM ${fixture.table(table)} WHERE tenant_id=$1`,
          [r.tenantId],
        );
        expect(rows.rowCount).toBe(1);
      }
    } finally {
      owner.release();
    }
  });
});
