import { createHash, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  workflowHandoffDigest,
  workflowHandoffInput,
  type WorkflowAdmissionReceipt,
  type WorkflowHandoff,
} from '@ctr/queue';
import type { QueryResultRow } from 'pg';
import {
  TenantDatabaseError,
  type TenantDatabase,
  type TenantQueries,
} from '../src/tenant-database.js';
import type { ConsumerRouting } from '../src/workflow-consumer-routing.js';
import {
  cancelWorkflowHandoffBeforeStart,
  openWorkflowHandoffStore,
  type QueuedReviewDelivery,
} from '../src/workflow-handoff.js';

const tenantId = randomUUID();
const referenceId = randomUUID();
const repositoryId = randomUUID();
const headSha = 'a'.repeat(40);
const topology = {
  namespace: 'ctr-reference',
  orchestratorQueue: 'orchestrator',
  agentQueue: 'agents',
};
const receipt: WorkflowAdmissionReceipt = {
  tenantId,
  runId: randomUUID(),
  snapshotId: randomUUID(),
  headSha,
  contentHash: 'b'.repeat(64),
  repository: 'fixture/repo',
  pullNumber: 7,
};
const expected: QueuedReviewDelivery = {
  referenceId,
  tenantId,
  repositoryId,
  app: 'review',
  pullNumber: 7,
  headSha,
};

/** SQL protocol model. The separately gated PG tests prove real locks, RLS and triggers. */
function fixture() {
  const payload = {
    action: 'opened',
    number: 7,
    installation: { id: 11 },
    repository: { id: 23 },
    pull_request: { number: 7, state: 'open', draft: false, head: { sha: headSha } },
  };
  const rawBody = Buffer.from(JSON.stringify(payload));
  const delivery = {
    state: 'queued',
    app: 'review',
    event: 'pull_request',
    action: 'opened',
    payload,
    rawBody,
    rawHash: createHash('sha256').update(rawBody).digest('hex'),
    signatureValid: true,
    retainedHeaders: { 'content-type': 'application/json', 'x-github-event': 'pull_request' },
    githubInstallationId: '11',
    installationId: randomUUID(),
    githubAppId: '41',
  };
  let handoff: Record<string, unknown> | undefined;
  let linked = false;
  let failCommit = false;
  let badSql = false;
  let admitted = true;
  let calls = 0;
  let chain = Promise.resolve();
  const routing: ConsumerRouting = {
    resolve: async () => ({ tenantId, app: 'review' }),
    close: async () => {},
  };
  const queries: TenantQueries = {
    async query<R extends QueryResultRow>(sql: string, values: unknown[] = []) {
      calls++;
      if (badSql) throw new Error('postgres://username:private-password@host/database');
      let rows: unknown[] = [];
      if (sql.startsWith('SET LOCAL lock_timeout')) rows = [];
      else if (sql.includes('pg_advisory_xact_lock')) rows = [];
      else if (sql.includes('FROM review_draft_cancellations')) rows = [];
      else if (sql.includes('SELECT installation_id AS'))
        rows = [{ installationId: delivery.installationId }];
      else if (sql.includes('SELECT id FROM installations'))
        rows = [{ id: delivery.installationId }];
      else if (sql.includes('SELECT id FROM repositories')) rows = [{ id: repositoryId }];
      else if (sql.includes('FROM webhook_outbox o JOIN webhook_deliveries')) rows = [delivery];
      else if (sql.includes('FROM repositories r JOIN repository_installation_bindings'))
        rows = [{ id: repositoryId }];
      else if (sql.includes('SELECT r.id FROM review_runs'))
        rows = admitted ? [{ id: receipt.runId }] : [];
      else if (sql.includes('INSERT INTO review_workflow_handoffs')) {
        handoff ??= {
          runId: values[0],
          tenantId: values[1],
          snapshotId: values[2],
          headSha: values[3],
          contentHash: values[4],
          repository: values[5],
          pullNumber: values[6],
          workflowId: values[7],
          namespace: values[8],
          orchestratorQueue: values[9],
          agentQueue: values[10],
          inputDigest: values[11],
          state: 'prepared',
          attemptedAt: null,
          temporalRunId: null,
          cancelledAt: null,
        };
      } else if (sql.includes('INSERT INTO webhook_workflow_receipts')) linked = true;
      else if (sql.includes('SELECT state,attempted_at')) {
        rows = handoff ? [{ state: handoff['state'], attempted_at: handoff['attemptedAt'] }] : [];
      } else if (sql.includes('FROM review_workflow_handoffs h')) {
        rows =
          handoff && (!sql.includes('JOIN webhook_workflow_receipts') || linked)
            ? [{ ...handoff }]
            : [];
      } else if (sql.includes("SET state='starting'")) {
        if (handoff?.['state'] === 'prepared')
          Object.assign(handoff, { state: 'starting', attemptedAt: new Date() });
        rows = handoff ? [{ run_id: receipt.runId }] : [];
      } else if (sql.includes("SET state='started'")) {
        if (handoff?.['state'] === 'starting')
          Object.assign(handoff, { state: 'started', temporalRunId: values[2] });
        rows = handoff ? [{ run_id: receipt.runId }] : [];
      } else if (sql.includes("SET state='cancelled'")) {
        if (handoff?.['state'] === 'prepared') {
          Object.assign(handoff, { state: 'cancelled', cancelledAt: new Date() });
          rows = [{ run_id: receipt.runId }];
        }
      } else throw new Error(`Unexpected server query: ${sql}`);
      return { rows: rows as R[], command: 'SELECT', rowCount: rows.length, oid: 0, fields: [] };
    },
  };
  const database: TenantDatabase = {
    async transaction<T>(
      id: string,
      operation: (q: TenantQueries) => Promise<T>,
      signal?: AbortSignal,
    ) {
      if (id !== tenantId || signal?.aborted) throw new TenantDatabaseError('unavailable');
      const previous = chain;
      let release!: () => void;
      chain = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      const old = handoff ? { ...handoff } : undefined;
      const wasLinked = linked;
      try {
        const value = await operation(queries);
        if (failCommit) throw new Error('COMMIT returned ROLLBACK');
        return value;
      } catch {
        handoff = old;
        linked = wasLinked;
        throw new TenantDatabaseError('unavailable');
      } finally {
        release();
      }
    },
    close: async () => {},
  };
  return {
    store: openWorkflowHandoffStore(database, routing, { tenantId }),
    database,
    queries,
    routing,
    delivery,
    calls: () => calls,
    setFailCommit(value = true) {
      failCommit = value;
    },
    setBadSql(value = true) {
      badSql = value;
    },
    setAdmitted(value: boolean) {
      admitted = value;
    },
  };
}

describe('workflow handoff source contract', () => {
  it('uses a canonical bounded input without raw source or delivery payload', () => {
    const input = workflowHandoffInput({ ...receipt, ...topology });
    expect(Object.keys(input)).toEqual([
      'contractVersion',
      'tenantId',
      'repository',
      'pullRequestNumber',
      'headSha',
      'persistedRunId',
      'snapshotId',
      'contentHash',
      'agentTaskQueue',
    ]);
    expect(Object.isFrozen(input)).toBe(true);
    expect(workflowHandoffDigest(input)).toBe(
      workflowHandoffDigest({ ...input, tenantId: input.tenantId }),
    );
  });

  it('reads payload only after the separate capability confirms configured tenant and app', async () => {
    const f = fixture();
    f.routing.resolve = async () => ({ tenantId: randomUUID(), app: 'review' });
    await expect(f.store.resolve(referenceId)).resolves.toEqual({
      kind: 'unavailable',
      reason: 'unsupported_tenant',
    });
    expect(f.calls()).toBe(0);
    f.routing.resolve = async () => ({ tenantId, app: 'planner' });
    await expect(f.store.resolve(referenceId)).resolves.toEqual({
      kind: 'unavailable',
      reason: 'unsupported_app',
    });
    expect(f.calls()).toBe(0);
  });

  it.each(['not_queued', 'invalid_digest', 'wrong_installation', 'unsupported_event'])(
    'fails closed for %s without preparing a workflow',
    async (kind) => {
      const f = fixture();
      if (kind === 'not_queued') f.delivery.state = 'pending';
      if (kind === 'invalid_digest') f.delivery.rawHash = '0'.repeat(64);
      if (kind === 'wrong_installation') f.delivery.githubInstallationId = '999';
      if (kind === 'unsupported_event') f.delivery.event = 'issues';
      expect((await f.store.resolve(referenceId)).kind).toBe('unavailable');
    },
  );

  it.each(['opened', 'reopened', 'synchronize'])(
    'classifies a signed queued %s draft without permitting preparation',
    async (action) => {
      const f = fixture();
      f.delivery.action = action;
      f.delivery.payload.action = action;
      f.delivery.payload.pull_request.draft = true;
      f.delivery.rawBody = Buffer.from(JSON.stringify(f.delivery.payload));
      f.delivery.rawHash = createHash('sha256').update(f.delivery.rawBody).digest('hex');
      await expect(f.store.resolve(referenceId)).resolves.toEqual({
        kind: 'draft',
        delivery: expected,
      });
      await expect(f.store.prepare(expected, receipt, topology)).rejects.toMatchObject({
        reason: 'not_ready',
      });
      await expect(f.store.find(referenceId)).resolves.toBeUndefined();

      f.delivery.action = 'ready_for_review';
      f.delivery.payload.action = 'ready_for_review';
      f.delivery.payload.pull_request.draft = false;
      f.delivery.rawBody = Buffer.from(JSON.stringify(f.delivery.payload));
      f.delivery.rawHash = createHash('sha256').update(f.delivery.rawBody).digest('hex');
      await expect(f.store.resolve(referenceId)).resolves.toEqual({
        kind: 'ready',
        delivery: expected,
      });
      await expect(f.store.prepare(expected, receipt, topology)).resolves.toMatchObject({
        state: 'prepared',
      });
    },
  );

  it.each([
    ['ready_for_review', true],
    ['opened', undefined],
    ['opened', 'true'],
  ])('rejects invalid draft field for %s', async (action, draft) => {
    const f = fixture();
    f.delivery.action = action as string;
    f.delivery.payload.action = action as string;
    Object.assign(f.delivery.payload.pull_request, { draft });
    f.delivery.rawBody = Buffer.from(JSON.stringify(f.delivery.payload));
    f.delivery.rawHash = createHash('sha256').update(f.delivery.rawBody).digest('hex');
    await expect(f.store.resolve(referenceId)).resolves.toEqual({
      kind: 'unavailable',
      reason: 'invalid_delivery',
    });
  });

  it('classifies only signed converted_to_draft deliveries with draft true', async () => {
    for (const draft of [true, false]) {
      const f = fixture();
      f.delivery.action = 'converted_to_draft';
      f.delivery.payload.action = 'converted_to_draft';
      f.delivery.payload.pull_request.draft = draft;
      f.delivery.rawBody = Buffer.from(JSON.stringify(f.delivery.payload));
      f.delivery.rawHash = createHash('sha256').update(f.delivery.rawBody).digest('hex');
      const result = await f.store.resolve(referenceId);
      if (draft)
        expect(result).toMatchObject({
          kind: 'converted_to_draft',
          delivery: { headSha: 'a'.repeat(40) },
        });
      else expect(result).toEqual({ kind: 'unavailable', reason: 'invalid_delivery' });
    }
  });

  it('does not classify a draft before validating signed bytes and authority', async () => {
    for (const invalid of ['digest', 'installation', 'tenant'] as const) {
      const f = fixture();
      f.delivery.payload.pull_request.draft = true;
      f.delivery.rawBody = Buffer.from(JSON.stringify(f.delivery.payload));
      f.delivery.rawHash = createHash('sha256').update(f.delivery.rawBody).digest('hex');
      if (invalid === 'digest') f.delivery.rawHash = '0'.repeat(64);
      if (invalid === 'installation') f.delivery.githubInstallationId = '999';
      if (invalid === 'tenant')
        f.routing.resolve = async () => ({ tenantId: randomUUID(), app: 'review' });
      expect((await f.store.resolve(referenceId)).kind).toBe('unavailable');
      await expect(f.store.prepare(expected, receipt, topology)).rejects.toMatchObject({
        reason: 'not_ready',
      });
    }
  });

  it('derives execution identity from retained signed bytes rather than a separate payload projection', async () => {
    const f = fixture();
    f.delivery.payload.pull_request.head.sha = 'c'.repeat(40);
    await expect(f.store.resolve(referenceId)).resolves.toEqual({
      kind: 'ready',
      delivery: expected,
    });
  });

  it('preserves ingress-compatible positive bigint string installation and repository IDs', async () => {
    const f = fixture();
    Object.assign(f.delivery.payload.installation, { id: '9007199254740993' });
    Object.assign(f.delivery.payload.repository, { id: '9223372036854775807' });
    f.delivery.githubInstallationId = '9007199254740993';
    f.delivery.rawBody = Buffer.from(JSON.stringify(f.delivery.payload));
    f.delivery.rawHash = createHash('sha256').update(f.delivery.rawBody).digest('hex');
    await expect(f.store.resolve(referenceId)).resolves.toEqual({
      kind: 'ready',
      delivery: expected,
    });
  });

  it.each(['0', '-1', '01', '9223372036854775808', '123secret'])(
    'rejects invalid or overflowing signed GitHub identity %s',
    async (id) => {
      const f = fixture();
      Object.assign(f.delivery.payload.repository, { id });
      f.delivery.rawBody = Buffer.from(JSON.stringify(f.delivery.payload));
      f.delivery.rawHash = createHash('sha256').update(f.delivery.rawBody).digest('hex');
      await expect(f.store.resolve(referenceId)).resolves.toEqual({
        kind: 'unavailable',
        reason: 'invalid_delivery',
      });
    },
  );

  it('supports the actual single-field form transport while retaining the signed execution identity', async () => {
    const f = fixture();
    f.delivery.retainedHeaders['content-type'] = 'application/x-www-form-urlencoded; charset=utf-8';
    f.delivery.rawBody = Buffer.from(
      new URLSearchParams({ payload: JSON.stringify(f.delivery.payload) }).toString(),
    );
    f.delivery.rawHash = createHash('sha256').update(f.delivery.rawBody).digest('hex');
    await expect(f.store.resolve(referenceId)).resolves.toEqual({
      kind: 'ready',
      delivery: expected,
    });
  });

  it.each([
    'invalid_utf8',
    'invalid_json',
    'extra_form_field',
    'wrong_content_type',
    'wrong_event',
  ])('rejects invalid signed transport %s', async (kind) => {
    const f = fixture();
    if (kind === 'invalid_utf8') f.delivery.rawBody = Buffer.from([0xff]);
    if (kind === 'invalid_json') f.delivery.rawBody = Buffer.from('{');
    if (kind === 'extra_form_field') {
      f.delivery.retainedHeaders['content-type'] = 'application/x-www-form-urlencoded';
      f.delivery.rawBody = Buffer.from('payload=%7B%7D&unexpected=1');
    }
    if (kind === 'wrong_content_type') f.delivery.retainedHeaders['content-type'] = 'text/plain';
    if (kind === 'wrong_event') f.delivery.retainedHeaders['x-github-event'] = 'issues';
    f.delivery.rawHash = createHash('sha256').update(f.delivery.rawBody).digest('hex');
    await expect(f.store.resolve(referenceId)).resolves.toEqual({
      kind: 'unavailable',
      reason: 'invalid_delivery',
    });
  });

  it('commits preparation and start attempt before confirming a particular Temporal run', async () => {
    const f = fixture();
    const resolved = await f.store.resolve(referenceId);
    expect(resolved).toEqual({ kind: 'ready', delivery: expected });
    const prepared = await f.store.prepare(expected, receipt, topology);
    expect(prepared.state).toBe('prepared');
    const starting = await f.store.markAttempted(prepared);
    expect(starting.state).toBe('starting');
    expect(starting.attemptedAt).toBeDefined();
    const temporalRunId = randomUUID();
    const started = await f.store.confirmStarted(starting, temporalRunId);
    expect(started).toMatchObject({ state: 'started', temporalRunId });
    await expect(f.store.confirmStarted(prepared, temporalRunId)).resolves.toEqual(started);
    await expect(f.store.confirmStarted(started, randomUUID())).rejects.toMatchObject({
      reason: 'conflict',
    });
    await expect(f.store.find(referenceId)).resolves.toEqual(started);
  });

  it('rejects a different namespace for an already admitted run and rolls back the attempt', async () => {
    const f = fixture();
    const first = await f.store.prepare(expected, receipt, topology);
    await expect(
      f.store.prepare(expected, receipt, { ...topology, namespace: 'other' }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    await expect(f.store.find(referenceId)).resolves.toEqual(first);
  });

  it('preserves only fixed business reasons through the factory redaction boundary', async () => {
    const f = fixture();
    f.setAdmitted(false);
    await expect(f.store.prepare(expected, receipt, topology)).rejects.toMatchObject({
      reason: 'conflict',
    });
    f.setBadSql();
    await expect(f.store.resolve(referenceId)).rejects.toThrow('Workflow handoff unavailable');
    await expect(f.store.resolve(referenceId)).rejects.not.toThrow('private-password');
  });

  it('does not return success when the checked transaction cannot confirm COMMIT', async () => {
    const f = fixture();
    f.setFailCommit();
    await expect(f.store.prepare(expected, receipt, topology)).rejects.toMatchObject({
      reason: 'unavailable',
    });
    f.setFailCommit(false);
    await expect(f.store.find(referenceId)).resolves.toBeUndefined();
  });

  it('captures scalar admission/topology values before metadata awaits', async () => {
    const f = fixture();
    const mutable = { ...receipt };
    const original = f.routing.resolve;
    f.routing.resolve = async (...args) => {
      mutable.repository = 'attacker/repo';
      return original(...args);
    };
    const result = await f.store.prepare(expected, mutable, topology);
    expect(result.repository).toBe(receipt.repository);
  });

  it('cancels only never-attempted work and will never restart that handoff', async () => {
    const f = fixture();
    const prepared = await f.store.prepare(expected, receipt, topology);
    const cancelled = await f.store.cancelBeforeStart(prepared);
    expect(cancelled).toMatchObject({ state: 'cancelled' });
    expect(cancelled.cancelledAt).toBeDefined();
    await expect(f.store.markAttempted(prepared)).rejects.toMatchObject({ reason: 'conflict' });
    await expect(f.store.confirmStarted(prepared, randomUUID())).rejects.toMatchObject({
      reason: 'conflict',
    });
    await expect(f.store.cancelBeforeStart(cancelled)).resolves.toEqual(cancelled);
  });

  it('serializes cancellation versus first attempt rather than releasing an attempted reservation', async () => {
    const f = fixture();
    const prepared = await f.store.prepare(expected, receipt, topology);
    const first = f.store.markAttempted(prepared);
    const cancel = f.database.transaction(tenantId, (q) =>
      cancelWorkflowHandoffBeforeStart(q, prepared),
    );
    await expect(first).resolves.toMatchObject({ state: 'starting' });
    await expect(cancel).resolves.toBe(false);
  });

  it('allows reducing-authority cancellation after ordinary payload processing is unavailable', async () => {
    const f = fixture();
    const prepared = await f.store.prepare(expected, receipt, topology);
    f.delivery.state = 'pending';
    await expect(f.store.find(referenceId)).resolves.toBeUndefined();
    await expect(f.store.findForCancellation(referenceId)).resolves.toEqual(prepared);
    await expect(f.store.cancelBeforeStart(prepared)).resolves.toMatchObject({
      state: 'cancelled',
    });
  });

  it('rejects caller-modified handoff identities before changing persisted state', async () => {
    const f = fixture();
    const prepared = await f.store.prepare(expected, receipt, topology);
    await expect(
      f.store.markAttempted({ ...prepared, inputDigest: 'c'.repeat(64) } as WorkflowHandoff),
    ).rejects.toMatchObject({ reason: 'conflict' });
    await expect(f.store.find(referenceId)).resolves.toMatchObject({ state: 'prepared' });
  });
});
