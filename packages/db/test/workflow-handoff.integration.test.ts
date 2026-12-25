import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import {
  cancelWorkflowHandoffBeforeStart,
  openWorkflowHandoffStore,
} from '../src/workflow-handoff.js';
import { openWorkflowConsumerRouting } from '../src/workflow-consumer-routing.js';
import { openTenantDatabase, type TenantDatabase } from '../src/tenant-database.js';
import { startWorkflowHandoffFixture } from './support/workflow-handoff-fixture.js';

const topology = {
  namespace: 'ctr-reference',
  orchestratorQueue: 'orchestrator',
  agentQueue: 'agents',
};
describe.skipIf(process.env['CTR_FIXTURE_TESTS'] !== '1')(
  'workflow handoff real PostgreSQL boundary',
  () => {
    let fixture: Awaited<ReturnType<typeof startWorkflowHandoffFixture>>;
    beforeAll(async () => {
      fixture = await startWorkflowHandoffFixture();
    }, 60_000);
    afterAll(async () => {
      await fixture?.close();
    }, 15_000);

    async function prepared() {
      const seeded = await fixture.seed();
      const resolved = await seeded.store.resolve(seeded.referenceId);
      if (resolved.kind !== 'ready') throw new Error('Expected verified fixture delivery');
      return {
        ...seeded,
        handoff: await seeded.store.prepare(resolved.delivery, seeded.admission, topology),
      };
    }

    it('routes retained queued references with a real payload-free read-only login', async () => {
      const seeded = await fixture.seed();
      await expect(fixture.routing.resolve(seeded.referenceId)).resolves.toEqual({
        tenantId: seeded.binding.tenantId,
        app: 'review',
      });
      const reader = new Pool({ connectionString: fixture.metadataConnectionString });
      try {
        await expect(
          reader.query(`SELECT payload FROM ${fixture.table('webhook_deliveries')}`),
        ).rejects.toMatchObject({ code: '42501' });
      } finally {
        await reader.end();
      }
    });

    it('uses retained signed JSON/form bytes even when a convenience payload projection disagrees', async () => {
      for (const form of [false, true]) {
        const seeded = await fixture.seed({ projectedHeadSha: 'c'.repeat(40), form });
        const resolved = await seeded.store.resolve(seeded.referenceId);
        expect(resolved).toMatchObject({ kind: 'ready', delivery: { headSha: 'a'.repeat(40) } });
        if (resolved.kind !== 'ready') throw new Error('Expected verified fixture delivery');
        await expect(
          seeded.store.prepare(resolved.delivery, seeded.admission, topology),
        ).resolves.toMatchObject({ headSha: 'a'.repeat(40) });
      }
    });

    it('does not prepare a signed draft and prepares a later ready delivery on the same head', async () => {
      const draft = await fixture.seed({ draft: true });
      const resolved = await draft.store.resolve(draft.referenceId);
      expect(resolved).toMatchObject({ kind: 'draft', delivery: { headSha: 'a'.repeat(40) } });
      if (resolved.kind !== 'draft') throw new Error('Expected verified draft delivery');
      await expect(
        draft.store.prepare(resolved.delivery, draft.admission, topology),
      ).rejects.toMatchObject({ reason: 'not_ready' });
      await expect(draft.store.find(draft.referenceId)).resolves.toBeUndefined();
      const rows = await fixture.postgres.admin.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${fixture.table('review_workflow_handoffs')} WHERE run_id=$1`,
        [draft.admission.runId],
      );
      expect(rows.rows[0]?.n).toBe(0);
      const ready = await fixture.seed({ binding: draft.binding, action: 'ready_for_review' });
      const next = await ready.store.resolve(ready.referenceId);
      if (next.kind !== 'ready') throw new Error('Expected ready delivery');
      await expect(
        ready.store.prepare(next.delivery, ready.admission, topology),
      ).resolves.toMatchObject({ state: 'prepared', headSha: resolved.delivery.headSha });
    });

    it('targets each confirmed prior run once and reports unconfirmed starts while draft', async () => {
      const first = await prepared();
      const started = await first.store.confirmStarted(
        await first.store.markAttempted(first.handoff),
        randomUUID(),
      );
      const duplicate = await fixture.seed({ binding: first.binding });
      const duplicateDelivery = await duplicate.store.resolve(duplicate.referenceId);
      if (duplicateDelivery.kind !== 'ready') throw new Error('Expected ready delivery');
      await duplicate.store.prepare(duplicateDelivery.delivery, duplicate.admission, topology);
      const pending = await fixture.seed({ binding: first.binding, headSha: 'd'.repeat(40) });
      const pendingDelivery = await pending.store.resolve(pending.referenceId);
      if (pendingDelivery.kind !== 'ready') throw new Error('Expected ready delivery');
      const pendingHandoff = await pending.store.prepare(
        pendingDelivery.delivery,
        pending.admission,
        topology,
      );
      const starting = await pending.store.markAttempted(pendingHandoff);
      const untouched = await fixture.seed({ binding: first.binding, headSha: 'e'.repeat(40) });
      const untouchedDelivery = await untouched.store.resolve(untouched.referenceId);
      if (untouchedDelivery.kind !== 'ready') throw new Error('Expected ready delivery');
      await untouched.store.prepare(untouchedDelivery.delivery, untouched.admission, topology);
      const conversion = await fixture.seed({
        binding: first.binding,
        action: 'converted_to_draft',
        draft: true,
      });
      let liveDraft = true;
      const store = openWorkflowHandoffStore(fixture.database, fixture.routing, {
        tenantId: first.binding.tenantId,
        readReviewReadiness: async () => ({ draft: liveDraft, headSha: 'f'.repeat(40) }),
      });
      await expect(
        store.draftCancellationTargets(conversion.referenceId, topology),
      ).resolves.toEqual({
        kind: 'current',
        targets: expect.arrayContaining([started, starting]),
      });
      expect(
        (await store.draftCancellationTargets(conversion.referenceId, topology)).targets,
      ).toHaveLength(2);
      await expect(store.markAttempted(starting)).resolves.toMatchObject({
        state: 'starting',
        confirmOnly: true,
      });
      liveDraft = false;
      // The original request might have been accepted before a crash. Its
      // intent survives a ready transition, including for unknown attempts.
      await expect(
        store.draftCancellationTargets(conversion.referenceId, topology),
      ).resolves.toEqual({
        kind: 'current',
        targets: expect.arrayContaining([started, starting]),
      });
      const stale = await fixture.seed({
        binding: first.binding,
        action: 'converted_to_draft',
        draft: true,
      });
      await expect(store.draftCancellationTargets(stale.referenceId, topology)).resolves.toEqual({
        kind: 'superseded',
        targets: [],
      });
    });

    it('keeps an unresolved start fenced across ready and a late Temporal response', async () => {
      const initial = await prepared();
      const starting = await initial.store.markAttempted(initial.handoff);
      const conversion = await fixture.seed({
        binding: initial.binding,
        action: 'converted_to_draft',
        draft: true,
      });
      let draft = true;
      const reader = openWorkflowHandoffStore(fixture.database, fixture.routing, {
        tenantId: initial.binding.tenantId,
        readReviewReadiness: async () => ({ draft, headSha: starting.headSha }),
      });
      const plan = await reader.draftCancellationTargets(conversion.referenceId, topology);
      expect(plan.targets).toEqual([starting]);
      // Nothing was yet visible in Temporal. Ready arrives before the next poll.
      draft = false;
      await expect(reader.markAttempted(starting)).resolves.toMatchObject({
        state: 'starting',
        confirmOnly: true,
      });
      await expect(
        reader.draftCancellationTargets(conversion.referenceId, topology),
      ).resolves.toEqual(plan);
      const temporalRunId = randomUUID();
      await expect(initial.store.confirmStarted(starting, temporalRunId)).resolves.toMatchObject({
        draftCancellation: 'pending',
      });
      const recovered = await reader.draftCancellationTargets(conversion.referenceId, topology);
      expect(recovered.targets).toEqual([{ ...starting, state: 'started', temporalRunId }]);
      await expect(initial.store.confirmStarted(starting, randomUUID())).rejects.toMatchObject({
        reason: 'conflict',
      });
    });

    it('fences a same-head ready replay until the exact cancellation has a reconciled outcome', async () => {
      const prior = await prepared();
      const temporalRunId = randomUUID();
      const started = await prior.store.confirmStarted(
        await prior.store.markAttempted(prior.handoff),
        temporalRunId,
      );
      const conversion = await fixture.seed({
        binding: prior.binding,
        action: 'converted_to_draft',
        draft: true,
      });
      const reader = openWorkflowHandoffStore(fixture.database, fixture.routing, {
        tenantId: prior.binding.tenantId,
        readReviewReadiness: async () => ({ draft: true, headSha: started.headSha }),
      });
      await expect(
        reader.draftCancellationTargets(conversion.referenceId, {
          ...topology,
          namespace: 'other',
        }),
      ).rejects.toMatchObject({ reason: 'conflict' });
      expect(
        (await prior.store.confirmStarted(started, temporalRunId)).draftCancellation,
      ).toBeUndefined();
      await reader.draftCancellationTargets(conversion.referenceId, topology);
      const ready = await fixture.seed({ binding: prior.binding, action: 'ready_for_review' });
      const resolved = await ready.store.resolve(ready.referenceId);
      if (resolved.kind !== 'ready') throw new Error('Expected ready delivery');
      const replay = await ready.store.prepare(resolved.delivery, ready.admission, topology);
      expect(replay.runId).toBe(started.runId);
      await expect(ready.store.confirmStarted(replay, temporalRunId)).resolves.toMatchObject({
        draftCancellation: 'pending',
      });
      const name = fixture.table('review_draft_cancellations');
      for (const statement of [
        `UPDATE ${name} SET reference_id=reference_id`,
        `DELETE FROM ${name}`,
        `TRUNCATE ${name}`,
      ]) {
        await expect(fixture.postgres.admin.query(statement)).rejects.toMatchObject({
          code: '23514',
        });
      }
      const inverse = await readFile(
        new URL('../migrations/0071_review_draft_cancellations.down.sql', import.meta.url),
        'utf8',
      );
      for (const [pool, code] of [
        [fixture.postgres.admin, '42501'],
        [fixture.postgres.worker, '23514'],
      ] as const) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL search_path="${fixture.schema}",pg_catalog`);
          await expect(client.query(inverse)).rejects.toMatchObject({ code });
        } finally {
          await client.query('ROLLBACK');
          client.release();
        }
      }
      expect(
        (
          await fixture.postgres.admin.query(
            'SELECT relforcerowsecurity FROM pg_class WHERE oid=$1::regclass',
            [name],
          )
        ).rows[0]?.relforcerowsecurity,
      ).toBe(true);
      await fixture.postgres.admin.query(
        `INSERT INTO ${fixture.table('review_transport_outcomes')}(tenant_id,review_run_id,temporal_run_id,transport_status) VALUES ($1,$2,$3,'cancelled')`,
        [started.tenantId, started.runId, temporalRunId],
      );
      await expect(ready.store.confirmStarted(replay, temporalRunId)).resolves.toMatchObject({
        draftCancellation: 'terminal',
      });
    });

    it('rejects cancellation without current conversion authority or valid live metadata', async () => {
      const conversion = await fixture.seed({ action: 'converted_to_draft', draft: true });
      const wrongAction = await fixture.seed({ binding: conversion.binding });
      const store = openWorkflowHandoffStore(fixture.database, fixture.routing, {
        tenantId: conversion.binding.tenantId,
        readReviewReadiness: async () => ({ draft: true, headSha: 'invalid' }),
      });
      await expect(
        conversion.store.draftCancellationTargets(conversion.referenceId, topology),
      ).rejects.toThrow();
      await expect(
        store.draftCancellationTargets(conversion.referenceId, topology),
      ).rejects.toThrow();
      await expect(
        store.draftCancellationTargets(wrongAction.referenceId, topology),
      ).rejects.toThrow();
      await fixture.postgres.admin.query(
        `UPDATE ${fixture.table('installations')} SET suspended_at=now() WHERE id=$1`,
        [conversion.binding.installationId],
      );
      await expect(
        store.draftCancellationTargets(conversion.referenceId, topology),
      ).rejects.toThrow();
    });

    it('excludes a ready run that starts during the live conversion check', async () => {
      const prior = await prepared();
      const running = await prior.store.confirmStarted(
        await prior.store.markAttempted(prior.handoff),
        randomUUID(),
      );
      const conversion = await fixture.seed({
        binding: prior.binding,
        action: 'converted_to_draft',
        draft: true,
      });
      const next = await fixture.seed({
        binding: prior.binding,
        headSha: 'd'.repeat(40),
        action: 'ready_for_review',
      });
      const ready = await next.store.resolve(next.referenceId);
      if (ready.kind !== 'ready') throw new Error('Expected ready delivery');
      const store = openWorkflowHandoffStore(fixture.database, fixture.routing, {
        tenantId: prior.binding.tenantId,
        readReviewReadiness: async () => {
          // The already-observed draft response arrives after another consumer
          // has started the next ready run. It cannot authorize its cancellation.
          const later = await next.store.prepare(ready.delivery, next.admission, topology);
          await next.store.confirmStarted(await next.store.markAttempted(later), randomUUID());
          return { draft: true, headSha: 'a'.repeat(40) };
        },
      });
      await expect(
        store.draftCancellationTargets(conversion.referenceId, topology),
      ).resolves.toEqual({
        kind: 'current',
        targets: [running],
      });
    });

    it('holds a prepared attempt during live draft and starts it after readiness returns', async () => {
      const seeded = await prepared();
      let draft = true;
      const store = openWorkflowHandoffStore(fixture.database, fixture.routing, {
        tenantId: seeded.binding.tenantId,
        readReviewReadiness: async () => ({ draft, headSha: 'a'.repeat(40) }),
      });
      await expect(store.markAttempted(seeded.handoff)).resolves.toEqual(seeded.handoff);
      await expect(store.find(seeded.referenceId)).resolves.toEqual(seeded.handoff);
      draft = false;
      await expect(store.markAttempted(seeded.handoff)).resolves.toMatchObject({
        state: 'starting',
      });
    });

    it('does not classify drafts after installation or repository authority is revoked', async () => {
      for (const target of ['installation', 'repository'] as const) {
        const seeded = await fixture.seed({ draft: true });
        if (target === 'installation')
          await fixture.postgres.admin.query(
            `UPDATE ${fixture.table('installations')} SET suspended_at=now() WHERE id=$1`,
            [seeded.binding.installationId],
          );
        else
          await fixture.postgres.admin.query(
            `UPDATE ${fixture.table('repositories')} SET archived=true WHERE id=$1`,
            [seeded.binding.repositoryId],
          );
        expect((await seeded.store.resolve(seeded.referenceId)).kind).toBe('unavailable');
      }
    });

    it('commits exact start identity and converges repeated confirmations', async () => {
      const seeded = await prepared();
      const attempt = await seeded.store.markAttempted(seeded.handoff);
      expect(attempt.state).toBe('starting');
      const temporalRunId = randomUUID();
      const started = await seeded.store.confirmStarted(attempt, temporalRunId);
      await expect(seeded.store.confirmStarted(seeded.handoff, temporalRunId)).resolves.toEqual(
        started,
      );
      await expect(seeded.store.confirmStarted(started, randomUUID())).rejects.toMatchObject({
        reason: 'conflict',
      });
      await expect(seeded.store.find(seeded.referenceId)).resolves.toEqual(started);
    });

    it('converges separate delivery references for the same captured run', async () => {
      const first = await prepared();
      const second = await fixture.seed({ binding: first.binding });
      const resolved = await second.store.resolve(second.referenceId);
      if (resolved.kind !== 'ready') throw new Error('Expected verified fixture delivery');
      const handoff = await second.store.prepare(resolved.delivery, second.admission, topology);
      expect(handoff.runId).toBe(first.handoff.runId);
      expect(handoff.workflowId).toBe(first.handoff.workflowId);
      expect(handoff.inputDigest).toBe(first.handoff.inputDigest);
      expect(handoff.referenceId).not.toBe(first.handoff.referenceId);
      const rows = await fixture.postgres.admin.query(
        `SELECT count(*)::int AS n FROM ${fixture.table('review_workflow_handoffs')} WHERE run_id=$1`,
        [handoff.runId],
      );
      expect(rows.rows[0]?.['n']).toBe(1);
    });

    it('converges concurrent first preparations across every canonical unique key', async () => {
      const indexes = await fixture.postgres.admin.query<{ indexdef: string }>(
        `SELECT indexdef FROM pg_indexes WHERE schemaname=$1 AND tablename='review_workflow_handoffs'`,
        [fixture.schema],
      );
      for (const columns of ['(run_id)', '(run_id, tenant_id)', '(workflow_id)'])
        expect(
          indexes.rows.some(
            ({ indexdef }) => indexdef.includes(`UNIQUE INDEX`) && indexdef.endsWith(columns),
          ),
        ).toBe(true);
      const databases = Array.from({ length: 4 }, () =>
        openTenantDatabase({
          connectionString: fixture.serviceConnectionString,
          schema: fixture.schema,
          maxConnections: 1,
          transactionTimeoutMs: 60_000,
        }),
      );
      let rejected = 0;
      const insertionErrors: string[] = [];
      try {
        for (const distinctReferences of [false, true]) {
          for (let round = 0; round < 20; round++) {
            const first = await fixture.seed();
            const deliveries = [first];
            for (let index = 1; index < 4; index++)
              deliveries.push(
                distinctReferences ? await fixture.seed({ binding: first.binding }) : first,
              );
            const resolved = await Promise.all(
              deliveries.map((seeded) => seeded.store.resolve(seeded.referenceId)),
            );
            let arrivals = 0;
            let release!: () => void;
            const barrier = new Promise<void>((resolve) => {
              release = resolve;
            });
            const stores = databases.map((database) =>
              openWorkflowHandoffStore(
                {
                  transaction: (tenantId, operation, signal) =>
                    database.transaction(
                      tenantId,
                      (queries) =>
                        operation({
                          query: async (sql, values) => {
                            if (sql.includes('pg_advisory_xact_lock')) {
                              if (++arrivals === 4) release();
                              await barrier;
                            }
                            try {
                              return await queries.query(sql, values);
                            } catch (error) {
                              if (sql.startsWith('INSERT INTO review_workflow_handoffs')) {
                                const detail = error as { code?: string; constraint?: string };
                                insertionErrors.push(`${detail.code}:${detail.constraint}`);
                              }
                              throw error;
                            }
                          },
                        }),
                      signal,
                    ),
                  close: async () => {},
                },
                fixture.routing,
                { tenantId: first.binding.tenantId },
              ),
            );
            const result = await Promise.allSettled(
              stores.map((store, index) => {
                const delivery = resolved[index]!;
                if (delivery.kind !== 'ready')
                  throw new Error('Expected verified fixture delivery');
                return store.prepare(delivery.delivery, first.admission, topology);
              }),
            );
            rejected += result.filter((value) => value.status === 'rejected').length;
            for (const value of result)
              if (value.status === 'fulfilled')
                expect(value.value.runId).toBe(first.admission.runId);
            const retained = await fixture.postgres.admin.query<{
              handoffs: number;
              receipts: number;
            }>(
              `SELECT (SELECT count(*)::int FROM ${fixture.table('review_workflow_handoffs')} WHERE run_id=$1) AS handoffs,
                (SELECT count(*)::int FROM ${fixture.table('webhook_workflow_receipts')} WHERE run_id=$1) AS receipts`,
              [first.admission.runId],
            );
            expect(retained.rows[0]?.handoffs).toBe(1);
            // Count failures across all fresh identities before asserting, to retain a useful reproduction rate.
            if (result.every((value) => value.status === 'fulfilled'))
              expect(retained.rows[0]?.receipts).toBe(distinctReferences ? 4 : 1);
          }
        }
        expect(
          rejected,
          `failed equal prepares out of 160 calls on 40 fresh runs: ${insertionErrors.join(', ')}`,
        ).toBe(0);
      } finally {
        await Promise.all(databases.map((database) => database.close()));
      }
    }, 120_000);

    it('rejects competing topology and forged tenant/payload without retargeting the canonical handoff', async () => {
      const first = await fixture.seed();
      const peers = [first];
      for (let index = 1; index < 4; index++)
        peers.push(await fixture.seed({ binding: first.binding }));
      const resolved = await Promise.all(
        peers.map((seeded) => seeded.store.resolve(seeded.referenceId)),
      );
      const database = openTenantDatabase({
        connectionString: fixture.serviceConnectionString,
        schema: fixture.schema,
        maxConnections: 4,
        transactionTimeoutMs: 60_000,
      });
      let arrivals = 0;
      let release!: () => void;
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      const store = openWorkflowHandoffStore(
        {
          transaction: (tenantId, operation, signal) =>
            database.transaction(
              tenantId,
              (queries) =>
                operation({
                  query: async (sql, values) => {
                    if (sql.includes('pg_advisory_xact_lock')) {
                      if (++arrivals === 4) release();
                      await barrier;
                    }
                    return queries.query(sql, values);
                  },
                }),
              signal,
            ),
          close: async () => {},
        },
        fixture.routing,
        { tenantId: first.binding.tenantId },
      );
      try {
        const choices = [
          topology,
          topology,
          { ...topology, agentQueue: 'other-agents' },
          { ...topology, agentQueue: 'other-agents' },
        ];
        const results = await Promise.allSettled(
          resolved.map((delivery, index) => {
            if (delivery.kind !== 'ready') throw new Error('Expected verified fixture delivery');
            return store.prepare(delivery.delivery, first.admission, choices[index]!);
          }),
        );
        expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(2);
        for (const result of results)
          if (result.status === 'rejected')
            expect(result.reason).toMatchObject({ reason: 'conflict' });
        const accepted = results.find((result) => result.status === 'fulfilled');
        if (accepted?.status !== 'fulfilled') throw new Error('Expected canonical handoff');
        const canonical = accepted.value;
        const delivery = resolved[0]!;
        if (delivery.kind !== 'ready') throw new Error('Expected verified fixture delivery');
        for (const changed of [
          { ...first.admission, tenantId: randomUUID() },
          { ...first.admission, contentHash: 'f'.repeat(64) },
          { ...first.admission, snapshotId: randomUUID() },
        ]) {
          await expect(
            first.store.prepare(delivery.delivery, changed, topology),
          ).rejects.toMatchObject({
            reason: changed.tenantId !== first.binding.tenantId ? 'input' : 'conflict',
          });
        }
        await expect(first.store.find(canonical.referenceId)).resolves.toEqual(canonical);
        const links = await fixture.postgres.admin.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM ${fixture.table('webhook_workflow_receipts')} WHERE run_id=$1`,
          [first.admission.runId],
        );
        expect(links.rows[0]?.n).toBe(2);
      } finally {
        await database.close();
      }
    }, 30_000);

    it('does not read foreign tenant payload or accept an unconfirmed queue send', async () => {
      const a = await fixture.seed(),
        b = await fixture.seed({ queued: false });
      await expect(a.store.resolve(b.referenceId)).resolves.toEqual({
        kind: 'unavailable',
        reason: 'unsupported_tenant',
      });
      await expect(b.store.resolve(b.referenceId)).resolves.toEqual({
        kind: 'unavailable',
        reason: 'not_queued',
      });
    });

    it('rechecks repository authority after admission and before every transition', async () => {
      const seeded = await prepared();
      await fixture.postgres.admin.query(
        `UPDATE ${fixture.table('installations')} SET suspended_at=now() WHERE id=$1`,
        [seeded.binding.installationId],
      );
      await expect(seeded.store.markAttempted(seeded.handoff)).rejects.toMatchObject({
        reason: 'not_ready',
      });
      await expect(seeded.store.find(seeded.referenceId)).resolves.toBeUndefined();
      await expect(seeded.store.findForCancellation(seeded.referenceId)).resolves.toEqual(
        seeded.handoff,
      );
      await expect(seeded.store.cancelBeforeStart(seeded.handoff)).resolves.toMatchObject({
        state: 'cancelled',
      });
    });

    it('rechecks installation and repository authority after waiting for concurrent changes', async () => {
      for (const target of ['installation', 'repository'] as const) {
        const seeded = await fixture.seed();
        const resolved = await seeded.store.resolve(seeded.referenceId);
        if (resolved.kind !== 'ready') throw new Error('Expected verified fixture delivery');
        const admin = await fixture.postgres.admin.connect();
        let reached!: () => void;
        const atLock = new Promise<void>((resolve) => {
          reached = resolve;
        });
        try {
          await admin.query('BEGIN');
          if (target === 'installation')
            await admin.query(
              `UPDATE ${fixture.table('installations')} SET suspended_at=now() WHERE id=$1`,
              [seeded.binding.installationId],
            );
          else
            await admin.query(
              `UPDATE ${fixture.table('repositories')} SET archived=true WHERE id=$1`,
              [seeded.binding.repositoryId],
            );
          const database: TenantDatabase = {
            transaction: (tenantId, operation, signal) =>
              fixture.database.transaction(
                tenantId,
                (queries) =>
                  operation({
                    query: async (sql, values) => {
                      if (
                        sql.includes(
                          target === 'installation'
                            ? 'SELECT id FROM installations'
                            : 'SELECT id FROM repositories WHERE tenant_id=$1 AND id=$2 FOR SHARE',
                        )
                      )
                        reached();
                      return queries.query(sql, values);
                    },
                  }),
                signal,
              ),
            close: async () => {},
          };
          const store = openWorkflowHandoffStore(database, fixture.routing, {
            tenantId: seeded.binding.tenantId,
          });
          const pending = store.prepare(resolved.delivery, seeded.admission, topology);
          // Observe the rejection before COMMIT can release the row lock.
          await Promise.all([
            expect(pending).rejects.toMatchObject({ reason: 'not_ready' }),
            atLock.then(() => admin.query('COMMIT')),
          ]);
          const saved = await fixture.postgres.admin.query(
            `SELECT count(*)::int AS n FROM ${fixture.table('review_workflow_handoffs')} WHERE run_id=$1`,
            [seeded.admission.runId],
          );
          expect(saved.rows[0]?.n).toBe(0);
        } finally {
          await admin.query('ROLLBACK').catch(() => {});
          admin.release();
        }
      }
    }, 30_000);

    it('preserves a fixed conflict reason through actual checked-factory error redaction', async () => {
      const seeded = await prepared();
      const resolved = await seeded.store.resolve(seeded.referenceId);
      if (resolved.kind !== 'ready') throw new Error('Expected verified fixture delivery');
      await expect(
        seeded.store.prepare(resolved.delivery, seeded.admission, {
          ...topology,
          namespace: 'different',
        }),
      ).rejects.toMatchObject({ reason: 'conflict' });
    });

    it('does not report a prepared handoff when actual COMMIT returns ROLLBACK', async () => {
      const seeded = await fixture.seed();
      const rollback: TenantDatabase = {
        transaction: (tenantId, operation, signal) =>
          fixture.database.transaction(
            tenantId,
            async (queries) => {
              const value = await operation(queries);
              try {
                await queries.query('SELECT 1/0');
              } catch {
                /* Leave the real transaction aborted. */
              }
              return value;
            },
            signal,
          ),
        close: async () => {},
      };
      const store = openWorkflowHandoffStore(rollback, fixture.routing, {
        tenantId: seeded.binding.tenantId,
      });
      const resolved = await seeded.store.resolve(seeded.referenceId);
      if (resolved.kind !== 'ready') throw new Error('Expected verified fixture delivery');
      await expect(
        store.prepare(resolved.delivery, seeded.admission, topology),
      ).rejects.toMatchObject({ reason: 'unavailable' });
      await expect(seeded.store.find(seeded.referenceId)).resolves.toBeUndefined();
    });

    it('serializes never-started cancellation against a competing first attempt', async () => {
      const seeded = await prepared();
      const result = await Promise.allSettled([
        seeded.store.markAttempted(seeded.handoff),
        seeded.store.cancelBeforeStart(seeded.handoff),
      ]);
      expect(result.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const actual = await seeded.store.find(seeded.referenceId);
      expect(['starting', 'cancelled']).toContain(actual?.state);
      if (actual?.state === 'cancelled')
        await expect(seeded.store.markAttempted(actual)).rejects.toMatchObject({
          reason: 'conflict',
        });
      else
        await expect(
          fixture.database.transaction(seeded.binding.tenantId, (q) =>
            cancelWorkflowHandoffBeforeStart(q, seeded.handoff),
          ),
        ).resolves.toBe(false);
    });

    it('makes canonical identity, receipt links and cancelled starts immutable in SQL', async () => {
      const seeded = await prepared();
      const cancelled = await seeded.store.cancelBeforeStart(seeded.handoff);
      await expect(
        fixture.database.transaction(seeded.binding.tenantId, (q) =>
          q.query(
            "UPDATE review_workflow_handoffs SET state='prepared',cancelled_at=NULL WHERE run_id=$1",
            [cancelled.runId],
          ),
        ),
      ).rejects.toMatchObject({ reason: 'unavailable' });
      await expect(
        fixture.database.transaction(seeded.binding.tenantId, (q) =>
          q.query("UPDATE review_workflow_handoffs SET namespace='retargeted' WHERE run_id=$1", [
            cancelled.runId,
          ]),
        ),
      ).rejects.toMatchObject({ reason: 'unavailable' });
      await expect(
        fixture.database.transaction(seeded.binding.tenantId, (q) =>
          q.query('DELETE FROM webhook_workflow_receipts WHERE reference_id=$1', [
            seeded.referenceId,
          ]),
        ),
      ).rejects.toMatchObject({ reason: 'unavailable' });
    });

    it('rejects table and column metadata access on the ordinary tenant credential', async () => {
      const seeded = await fixture.seed();
      for (const grant of ['SELECT', 'SELECT (routing_tenant)']) {
        await fixture.postgres.admin.query(
          `GRANT ${grant} ON ${fixture.table('webhook_consumer_routes')} TO snapshot_admission_service`,
        );
        try {
          await expect(
            fixture.database.transaction(seeded.binding.tenantId, (q) => q.query('SELECT 1')),
          ).rejects.toMatchObject({ reason: 'unsafe_role' });
        } finally {
          await fixture.postgres.admin.query(
            `REVOKE ${grant} ON ${fixture.table('webhook_consumer_routes')} FROM snapshot_admission_service`,
          );
        }
      }
    });

    it('rejects metadata credentials with extra tenant-column grants or tenant-write capability', async () => {
      const seeded = await fixture.seed();
      await fixture.postgres.admin.query(
        `GRANT SELECT(payload) ON ${fixture.table('webhook_deliveries')} TO workflow_consumer_route`,
      );
      try {
        await expect(fixture.routing.resolve(seeded.referenceId)).rejects.toThrow(
          'Workflow consumer routing unavailable',
        );
      } finally {
        await fixture.postgres.admin.query(
          `REVOKE SELECT(payload) ON ${fixture.table('webhook_deliveries')} FROM workflow_consumer_route`,
        );
      }
      const owner = openWorkflowConsumerRouting({
        connectionString: fixture.serviceConnectionString,
        schema: fixture.schema,
      });
      try {
        await expect(owner.resolve(seeded.referenceId)).rejects.toThrow(
          'Workflow consumer routing unavailable',
        );
      } finally {
        await owner.close();
      }
    });

    it('refuses a destructive downgrade and preserves FORCE RLS after transaction rollback', async () => {
      await prepared();
      const sql = await readFile(
        new URL('../migrations/0035_workflow_handoff.down.sql', import.meta.url),
        'utf8',
      );
      const client = await fixture.postgres.admin.connect();
      try {
        await client.query('BEGIN');
        await client.query(`SET LOCAL search_path="${fixture.schema}",pg_catalog`);
        await expect(client.query(sql)).rejects.toMatchObject({ code: '23514' });
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
      const checked = await fixture.postgres.admin.query(
        `SELECT bool_and(c.relforcerowsecurity) AS forced FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname IN ('review_workflow_handoffs','webhook_workflow_receipts')`,
        [fixture.schema],
      );
      expect(checked.rows[0]?.['forced']).toBe(true);
    });
  },
);
