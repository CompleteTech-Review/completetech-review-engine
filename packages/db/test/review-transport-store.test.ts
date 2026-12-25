import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { workflowHandoffDigest, workflowHandoffInput, type WorkflowHandoff } from '@ctr/queue';
import { openTenantDatabase } from '../src/tenant-database.js';
import { openReviewTransportStore } from '../src/review-transport-store.js';
import {
  openReviewExecutionStore,
  type ReviewExecutionSnapshot,
} from '../src/review-execution-store.js';
import { startReviewExecutionFixture } from './support/review-execution-fixture.js';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';
describe.skipIf(!enabled)('review transport reconciliation with PostgreSQL', () => {
  let fixture: Awaited<ReturnType<typeof startReviewExecutionFixture>>;
  beforeAll(async () => {
    fixture = await startReviewExecutionFixture();
  });
  afterAll(async () => {
    await fixture?.close();
  });
  async function handoff() {
    const seed = await fixture.seed();
    const value = {
      referenceId: randomUUID(),
      tenantId: seed.tenantId,
      runId: seed.runId,
      snapshotId: seed.snapshotId,
      headSha: seed.expectedHeadSha,
      contentHash: 'b'.repeat(64),
      repository: seed.expectedRepository,
      pullNumber: seed.expectedPullRequestNumber,
      workflowId: `ctr-queued-review-v1-${seed.runId}`,
      namespace: 'reference',
      orchestratorQueue: 'orchestration',
      agentQueue: 'agents',
      state: 'started' as const,
      attemptedAt: new Date().toISOString(),
      temporalRunId: randomUUID(),
    };
    const full: WorkflowHandoff = {
      ...value,
      inputDigest: workflowHandoffDigest(workflowHandoffInput(value)),
    };
    await fixture.postgres.admin.query(
      `INSERT INTO ${fixture.table('review_workflow_handoffs')}
      (run_id,tenant_id,snapshot_id,head_sha,content_hash,repository,pull_number,workflow_id,namespace,orchestrator_queue,agent_queue,input_digest)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [
        full.runId,
        full.tenantId,
        full.snapshotId,
        full.headSha,
        full.contentHash,
        full.repository,
        full.pullNumber,
        full.workflowId,
        full.namespace,
        full.orchestratorQueue,
        full.agentQueue,
        full.inputDigest,
      ],
    );
    await fixture.postgres.admin.query(
      `UPDATE ${fixture.table('review_workflow_handoffs')} SET state='starting' WHERE run_id=$1`,
      [full.runId],
    );
    await fixture.postgres.admin.query(
      `UPDATE ${fixture.table('review_workflow_handoffs')} SET state='started', temporal_run_id=$2 WHERE run_id=$1`,
      [full.runId, full.temporalRunId],
    );
    return { seed, full, store: openReviewTransportStore(fixture.database, seed.tenantId, full) };
  }
  async function state(runId: string) {
    return (
      await fixture.postgres.admin.query(
        `SELECT r.status,r.decision,t.transport_status,
      (SELECT count(*)::int FROM ${fixture.table('review_execution_evidence')} e WHERE e.review_run_id=r.id) AS receipts
      FROM ${fixture.table('review_runs')} r LEFT JOIN ${fixture.table('review_transport_outcomes')} t ON t.review_run_id=r.id
      WHERE r.id=$1`,
        [runId],
      )
    ).rows[0];
  }
  it.each([
    ['failed', 'failed'],
    ['cancelled', 'cancelled'],
    ['timed_out', 'failed'],
    ['terminated', 'failed'],
  ] as const)(
    'durably records %s after rollback without inventing execution evidence',
    async (transport, review) => {
      const { seed, full, store } = await handoff();
      let entered = false;
      await expect(
        openReviewExecutionStore(fixture.database).run(
          {
            ...seed,
            configuration: {
              mode: 'mock',
              model: 'ctr-mock/heuristic-v1',
              configurationVersion: 'mock-v1',
              timeoutMs: 1000,
            },
          },
          async () => {
            entered = true;
            throw new Error('synthetic interrupted execution');
          },
        ),
      ).rejects.toThrow();
      expect(entered).toBe(true);
      expect(await state(full.runId)).toEqual({
        status: 'admitted',
        decision: null,
        transport_status: null,
        receipts: 0,
      });
      // Discard the commit response. A fresh client must recover the durable
      // observation without relying on the first worker's in-memory state.
      await store.reconcile(full, transport);
      const reopened = openTenantDatabase({
        connectionString: fixture.serviceConnectionString,
        schema: fixture.schema,
        maxConnections: 1,
      });
      try {
        const restarted = openReviewTransportStore(reopened, seed.tenantId, full);
        expect(await restarted.reconcile(full, transport)).toEqual({ replayed: true });
      } finally {
        await reopened.close();
      }
      expect(await state(full.runId)).toEqual({
        status: review,
        decision: 'incomplete',
        transport_status: transport,
        receipts: 0,
      });
      await expect(store.reconcile(full, 'completed')).rejects.toThrow();
    },
  );
  it('prevents a later execution from replacing an earlier terminal outcome', async () => {
    const { seed, full, store } = await handoff();
    await store.reconcile(full, 'cancelled');
    let invoked = false;
    await expect(
      openReviewExecutionStore(fixture.database).run(
        {
          ...seed,
          configuration: {
            mode: 'mock',
            model: 'ctr-mock/heuristic-v1',
            configurationVersion: 'mock-v1',
            timeoutMs: 1000,
          },
        },
        async () => {
          invoked = true;
          throw new Error('must not execute');
        },
      ),
    ).rejects.toThrow();
    expect(invoked).toBe(false);
    expect(await state(full.runId)).toEqual({
      status: 'cancelled',
      decision: 'incomplete',
      transport_status: 'cancelled',
      receipts: 0,
    });
  });
  it('does not infer a completed review from a completed transport', async () => {
    const { full, store } = await handoff();
    await store.reconcile(full, 'completed');
    expect(await state(full.runId)).toEqual({
      status: 'admitted',
      decision: null,
      transport_status: 'completed',
      receipts: 0,
    });
  });
  it('rejects a different pinned service run without changing either outcome', async () => {
    const { full, store } = await handoff();
    await expect(
      store.reconcile({ ...full, temporalRunId: randomUUID() }, 'failed'),
    ).rejects.toThrow();
    expect(await state(full.runId)).toEqual({
      status: 'admitted',
      decision: null,
      transport_status: null,
      receipts: 0,
    });
  });
  it('waits for the actual execution transaction and preserves its committed blocking decision', async () => {
    const { seed, full, store } = await handoff();
    let entered!: () => void;
    let release!: () => void;
    const inside = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const execution = openReviewExecutionStore(fixture.database).run(
      {
        ...seed,
        configuration: {
          mode: 'mock',
          model: 'ctr-mock/heuristic-v1',
          configurationVersion: 'mock-v1',
          timeoutMs: 1000,
        },
      },
      async (snapshot: ReviewExecutionSnapshot) => {
        entered();
        await gate;
        const runId = createHash('sha256')
          .update(
            [
              snapshot.tenantId,
              snapshot.repository.toLowerCase(),
              snapshot.pullRequestNumber,
              snapshot.headSha,
            ].join(':'),
          )
          .digest('hex')
          .slice(0, 32);
        const identity = {
          tenantId: snapshot.tenantId,
          repository: snapshot.repository,
          pullRequestNumber: snapshot.pullRequestNumber,
          headSha: snapshot.headSha,
          runId,
        };
        return {
          status: 'completed',
          decision: 'blocking',
          result: {
            ...identity,
            execution: { status: 'completed', agent: { key: 'mock-reviewer', version: '1.0.0' } },
            decision: { outcome: 'blocking' },
            findings: [],
          },
          publication: {
            ...identity,
            dryRun: true,
            writes: [],
            summary: {
              headSha: snapshot.headSha,
              decisionOutcome: 'blocking',
              checkConclusion: 'failure',
            },
          },
        };
      },
    );
    await inside;
    const reconciliation = store.reconcile(full, 'timed_out');
    release();
    await execution;
    await reconciliation;
    expect(await state(full.runId)).toEqual({
      status: 'completed',
      decision: 'blocking',
      transport_status: 'timed_out',
      receipts: 1,
    });
  });
  it('scans only receipted handoffs in scope and excludes reconciled runs', async () => {
    const candidate = await handoff();
    const otherTenant = await handoff();
    const addReceipt = async (item: typeof candidate) => {
      await fixture.postgres.admin.query(
        `UPDATE ${fixture.table('installations')} SET app_namespace='review',github_app_id=123
         WHERE tenant_id=$1`,
        [item.seed.tenantId],
      );
      const deliveryId = randomUUID();
      const body = Buffer.from('{}');
      const delivery = await fixture.postgres.admin.query<{ id: string; installation_id: string }>(
        `INSERT INTO ${fixture.table('webhook_deliveries')}
           (tenant_id,app_slug,delivery_id,event,action,payload,signature_valid,installation_id,
            github_app_id,raw_body,raw_sha256,retained_headers,key_generation)
         SELECT $1,'review',$2,'pull_request','opened','{}'::jsonb,true,i.id,123,
                $3,$4,'{}'::jsonb,'current'
         FROM ${fixture.table('installations')} i WHERE i.tenant_id=$1
         RETURNING id,installation_id`,
        [item.seed.tenantId, deliveryId, body, createHash('sha256').update(body).digest('hex')],
      );
      const outbox = await fixture.postgres.admin.query<{ id: string }>(
        `INSERT INTO ${fixture.table('webhook_outbox')}
           (tenant_id,delivery_id,installation_id,app_namespace,state,queued_at)
         VALUES($1,$2,$3,'review','queued',now()) RETURNING id`,
        [item.seed.tenantId, delivery.rows[0]!.id, delivery.rows[0]!.installation_id],
      );
      const referenceId = outbox.rows[0]!.id;
      await fixture.postgres.admin.query(
        `INSERT INTO ${fixture.table('webhook_workflow_receipts')}
           (reference_id,tenant_id,app_namespace,run_id) VALUES($1,$2,'review',$3)`,
        [referenceId, item.seed.tenantId, item.full.runId],
      );
      return referenceId;
    };

    expect(await candidate.store.candidates(undefined)).toEqual([]);
    const referenceId = await addReceipt(candidate);
    await addReceipt(otherTenant);
    const found = await candidate.store.candidates(undefined);
    expect(found).toHaveLength(1);
    const { attemptedAt: _attemptedAt, ...expected } = candidate.full;
    expect(found[0]).toMatchObject({ ...expected, referenceId });
    expect(found[0]!.attemptedAt).toEqual(expect.any(String));
    expect(await candidate.store.candidates(candidate.full.runId)).toEqual([]);
    for (const topology of [
      { ...candidate.full, namespace: 'other' },
      { ...candidate.full, orchestratorQueue: 'other' },
      { ...candidate.full, agentQueue: 'other' },
    ]) {
      expect(
        await openReviewTransportStore(
          fixture.database,
          candidate.seed.tenantId,
          topology,
        ).candidates(undefined),
      ).toEqual([]);
    }
    await candidate.store.reconcile(found[0]!, 'failed');
    expect(await candidate.store.candidates(undefined)).toEqual([]);
  });

  it('rejects a transport pin from a different workflow execution in the database', async () => {
    const { full } = await handoff();
    await expect(
      fixture.postgres.admin.query(
        `INSERT INTO ${fixture.table('review_transport_outcomes')}(tenant_id,review_run_id,temporal_run_id,transport_status)
      VALUES ($1,$2,$3,'failed')`,
        [full.tenantId, full.runId, randomUUID()],
      ),
    ).rejects.toMatchObject({ code: '23503' });
    expect((await state(full.runId)).transport_status).toBeNull();
  });
  it('refuses to discard retained outcomes during owner rollback and preserves forced RLS', async () => {
    const { full, store } = await handoff();
    await store.reconcile(full, 'failed');
    const down = await readFile(
      new URL('../migrations/0069_review_transport_outcomes.down.sql', import.meta.url),
      'utf8',
    );
    const owner = await fixture.postgres.worker.connect();
    try {
      await owner.query('BEGIN');
      await owner.query(`SET LOCAL search_path TO "${fixture.postgres.schema}", pg_catalog`);
      await expect(owner.query(down)).rejects.toMatchObject({
        code: '23514',
        message: 'cannot discard retained review transport outcomes',
      });
    } finally {
      await owner.query('ROLLBACK');
      owner.release();
    }
    const flags = await fixture.postgres.admin.query(
      'SELECT relrowsecurity, relforcerowsecurity FROM pg_catalog.pg_class WHERE oid=$1::regclass',
      [fixture.table('review_transport_outcomes')],
    );
    expect(flags.rows).toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    expect((await state(full.runId)).transport_status).toBe('failed');
  });
});
