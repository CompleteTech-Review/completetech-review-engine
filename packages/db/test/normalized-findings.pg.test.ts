import { randomUUID } from 'node:crypto';
import {
  AgentManifestV1Schema,
  computeAgentDecision,
  type EvidenceRecord,
  type Finding,
} from '@ctr/core';
import { canonicalManifest } from '../src/agent-manifest-canonical.js';
import { openDecisionVoteReader, readDecisionVotes } from '../src/decision-votes.js';
import type { AgentManifestLoader } from '../src/agent-manifest-binding.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { persistNormalizedFindings, verifyNormalizedFindings } from '../src/normalized-findings.js';
import { openTenantDatabase, type TenantQueries } from '../src/tenant-database.js';
import { maximumNormalizedFindingBatch } from './support/normalized-findings-batch.js';
import { startNormalizedFindingsFixture } from './support/normalized-findings-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const observedAt = '2026-11-17T10:20:30.456Z';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Fixture = Awaited<ReturnType<typeof startNormalizedFindingsFixture>>;
type Binding = Awaited<ReturnType<Fixture['seed']>>;
function observation(binding: Binding, id = 'producer-1') {
  const finding: Finding = {
    id,
    fingerprint: `fingerprint-${id}`,
    agentId: binding.agentKey,
    title: `Finding ${id}`,
    body: 'Synthetic static analysis observation.',
    severity: 'high',
    evidenceLevel: 'static_tool',
    confidence: 0.75,
    file: 'src/a.ts',
    line: 1,
    status: 'open',
    headSha: binding.headSha,
  };
  const record: EvidenceRecord = {
    source: 'static_tool',
    evidenceLevel: 'static_tool',
    tier: 0,
    summary: 'Synthetic rule output.',
    details: { rule: 'fixture-rule', nested: { values: [1, true] } },
  };
  return { finding, evidence: [{ record, observedAt }] };
}

describe.runIf(enabled)(
  'normalized finding persistence through checked PostgreSQL sessions',
  () => {
    let f: Fixture;
    beforeAll(async () => {
      f = await startNormalizedFindingsFixture();
    }, 120_000);
    afterAll(async () => {
      await f?.close();
    }, 120_000);
    // TenantDatabase deliberately wraps callback failures as unavailable. Capture the
    // adapter's original error while still letting the checked transaction abort.
    async function transaction<T>(tenantId: string, operation: (q: TenantQueries) => Promise<T>) {
      let callbackError: unknown;
      try {
        return await f.database.transaction(tenantId, async (q) => {
          try {
            return await operation(q);
          } catch (error) {
            callbackError = error;
            throw error;
          }
        });
      } catch (error) {
        throw callbackError ?? error;
      }
    }
    const persist = (b: Binding, batch = [observation(b)]) =>
      transaction(b.tenantId, (q) => persistNormalizedFindings(q, b, batch));
    const counts = async (b: Binding) =>
      (
        await f.postgres.admin.query(
          `SELECT (SELECT count(*)::int FROM ${f.table('findings')} WHERE review_run_id=$1) AS findings,
     (SELECT count(*)::int FROM ${f.table('finding_evidence')} e JOIN ${f.table('findings')} f ON f.id=e.finding_id WHERE f.review_run_id=$1) AS evidence,
     (SELECT count(*)::int FROM ${f.table('finding_votes')} WHERE review_run_id=$1) AS votes`,
          [b.runId],
        )
      ).rows[0];

    it('verifies retained rows and rejects absent or administrator-lost batches without recreation', async () => {
      const b = await f.seed();
      const batch = [observation(b)];
      const verify = () => transaction(b.tenantId, (q) => verifyNormalizedFindings(q, b, batch));
      await expect(verify()).rejects.toMatchObject({ reason: 'conflict' });
      expect(await counts(b)).toEqual({ findings: 0, evidence: 0, votes: 0 });
      const receipt = await persist(b, batch);
      expect(await verify()).toEqual(receipt);
      await expect(
        f.postgres.admin.query(`DELETE FROM ${f.table('findings')} WHERE review_run_id=$1`, [
          b.runId,
        ]),
      ).rejects.toMatchObject({ code: '23503' });
      await expect(
        f.postgres.admin.query(`DELETE FROM ${f.table('finding_evidence')} WHERE finding_id=$1`, [
          receipt[0]!.persistedFindingId,
        ]),
      ).rejects.toMatchObject({ code: 'P0001', message: 'finding_evidence is append-only' });
      // Simulate out-of-band administrator loss only inside this disposable fixture.
      // Runtime deletion remains forbidden; restore the append-only trigger before
      // testing the checked application capability, without disabling any FK.
      const owner = await f.postgres.admin.connect();
      try {
        await owner.query('BEGIN');
        await owner.query(
          `LOCK TABLE ${f.table('findings')}, ${f.table('finding_evidence')} IN ACCESS EXCLUSIVE MODE`,
        );
        await owner.query(
          `ALTER TABLE ${f.table('finding_evidence')} DISABLE TRIGGER finding_evidence_append_only`,
        );
        await owner.query(`DELETE FROM ${f.table('finding_evidence')} WHERE finding_id=$1`, [
          receipt[0]!.persistedFindingId,
        ]);
        await owner.query(`DELETE FROM ${f.table('findings')} WHERE review_run_id=$1`, [b.runId]);
        await owner.query(
          `ALTER TABLE ${f.table('finding_evidence')} ENABLE TRIGGER finding_evidence_append_only`,
        );
        await owner.query('COMMIT');
      } catch (error) {
        await owner.query('ROLLBACK');
        throw error;
      } finally {
        owner.release();
      }
      expect(
        (
          await f.postgres.admin.query(
            `SELECT tgenabled FROM pg_trigger WHERE tgrelid=$1::regclass AND tgname='finding_evidence_append_only'`,
            [f.table('finding_evidence')],
          )
        ).rows,
      ).toEqual([{ tgenabled: 'O' }]);
      await expect(verify()).rejects.toMatchObject({ reason: 'conflict' });
      expect(await counts(b)).toEqual({ findings: 0, evidence: 0, votes: 0 });
    });

    it('persists exact finding/evidence projections and composes terminal writes in one transaction', async () => {
      const b = await f.seed();
      const input = [observation(b), observation(b, 'producer-2')];
      // Optional properties must be absent in plain JSON.
      delete input[1]!.finding.line;
      const receipt = await transaction(b.tenantId, async (q) => {
        const stored = await persistNormalizedFindings(q, b, input);
        await q.query("UPDATE review_run_agents SET status='completed' WHERE id=$1", [
          b.runAgentId,
        ]);
        return stored;
      });
      expect(receipt.map((r) => r.findingId)).toEqual(input.map((o) => o.finding.id));
      for (const [index, r] of receipt.entries()) {
        expect(r.persistedFindingId).toMatch(uuid);
        expect(r.evidenceIds).toHaveLength(1);
        expect(r.evidenceIds[0]).toMatch(uuid);
        const finding = input[index]!.finding;
        expect(
          (
            await f.postgres.admin.query(
              `SELECT id,tenant_id,review_run_id,review_run_agent_id,agent_manifest_id,fingerprint,title,body,
         severity,evidence_level,confidence,file_path,line,status,head_sha FROM ${f.table('findings')} WHERE id=$1`,
              [r.persistedFindingId],
            )
          ).rows,
        ).toEqual([
          {
            id: r.persistedFindingId,
            tenant_id: b.tenantId,
            review_run_id: b.runId,
            review_run_agent_id: b.runAgentId,
            agent_manifest_id: b.agentManifestId,
            fingerprint: finding.fingerprint,
            title: finding.title,
            body: finding.body,
            severity: finding.severity,
            evidence_level: finding.evidenceLevel,
            confidence: finding.confidence,
            file_path: finding.file,
            line: finding.line ?? null,
            status: 'open',
            head_sha: b.headSha,
          },
        ]);
        expect(
          (
            await f.postgres.admin.query(
              `SELECT id,tenant_id,finding_id,source,evidence_level,evidence_tier,summary,details,observed_at
         FROM ${f.table('finding_evidence')} WHERE finding_id=$1`,
              [r.persistedFindingId],
            )
          ).rows,
        ).toEqual([
          {
            id: r.evidenceIds[0],
            tenant_id: b.tenantId,
            finding_id: r.persistedFindingId,
            source: 'static_tool',
            evidence_level: 'static_tool',
            evidence_tier: 0,
            summary: input[index]!.evidence[0]!.record.summary,
            details: input[index]!.evidence[0]!.record.details,
            observed_at: new Date(observedAt),
          },
        ]);
      }
      expect(await persist(b, input)).toEqual(receipt);
      expect(await counts(b)).toEqual({ findings: 2, evidence: 2, votes: 0 });
      expect(
        (
          await f.postgres.admin.query(
            `SELECT status FROM ${f.table('review_run_agents')} WHERE id=$1`,
            [b.runAgentId],
          )
        ).rows,
      ).toEqual([{ status: 'completed' }]);
    });

    it('rejects altered, reduced, extended and evidence-changed whole-run retries without changing storage', async () => {
      const b = await f.seed();
      const original = [observation(b), observation(b, 'producer-2')];
      const receipts = await persist(b, original);
      const changedTitle = structuredClone(original);
      changedTitle[0]!.finding.title = 'Changed';
      const changedDetails = structuredClone(original);
      changedDetails[0]!.evidence[0]!.record.details = { changed: true };
      const changedTime = structuredClone(original);
      changedTime[0]!.evidence[0]!.observedAt = '2026-11-17T10:20:30.457Z';
      const changedId = structuredClone(original);
      changedId[0]!.finding.id = 'new-producer-id';
      const extraEvidence = structuredClone(original);
      extraEvidence[0]!.evidence.push({
        ...extraEvidence[0]!.evidence[0]!,
        observedAt: '2026-11-17T10:20:31.456Z',
      });
      for (const batch of [
        original.slice(0, 1),
        [...original, observation(b, 'producer-3')],
        changedTitle,
        changedDetails,
        changedTime,
        changedId,
        extraEvidence,
      ]) {
        await expect(persist(b, batch)).rejects.toMatchObject({ reason: 'conflict' });
        expect(await counts(b)).toEqual({ findings: 2, evidence: 2, votes: 0 });
      }
      expect(await persist(b, original)).toEqual(receipts);
    });

    it('rejects retained JSONB decimals that the Node parser rounds to the same number', async () => {
      const b = await f.seed();
      const input = observation(b);
      input.evidence[0]!.record.details = { nested: { amount: 0.1 } };
      let staged: Awaited<ReturnType<typeof persist>> | undefined;
      // Obtain the public identity mapping, then abort: no normalized row survives.
      await expect(
        transaction(b.tenantId, async (q) => {
          staged = await persistNormalizedFindings(q, b, [input]);
          throw new Error('discard synthetic staging');
        }),
      ).rejects.toThrow('discard synthetic staging');
      expect(await counts(b)).toEqual({ findings: 0, evidence: 0, votes: 0 });
      const ids = staged![0]!;
      const finding = input.finding;
      const { record } = input.evidence[0]!;
      // Seed a legitimate alternative writer's retained projection through the
      // disposable administrator. Every normal FK, CHECK and trigger stays enabled.
      const owner = await f.postgres.admin.connect();
      try {
        await owner.query('BEGIN');
        await owner.query(
          `INSERT INTO ${f.table('findings')}
           (id,tenant_id,review_run_id,review_run_agent_id,agent_manifest_id,fingerprint,
            title,body,severity,evidence_level,confidence,file_path,line,status,head_sha)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [
            ids.persistedFindingId,
            b.tenantId,
            b.runId,
            b.runAgentId,
            b.agentManifestId,
            finding.fingerprint,
            finding.title,
            finding.body,
            finding.severity,
            finding.evidenceLevel,
            finding.confidence,
            finding.file,
            finding.line,
            finding.status,
            b.headSha,
          ],
        );
        await owner.query(
          `INSERT INTO ${f.table('finding_evidence')}
           (id,tenant_id,finding_id,source,evidence_level,evidence_tier,summary,details,observed_at)
           VALUES($1,$2,$3,$4,$5,$6,$7,
             '{"nested":{"amount":0.100000000000000001}}'::jsonb,$8)`,
          [
            ids.evidenceIds[0],
            b.tenantId,
            ids.persistedFindingId,
            record.source,
            record.evidenceLevel,
            record.tier,
            record.summary,
            observedAt,
          ],
        );
        await owner.query('COMMIT');
      } catch (error) {
        await owner.query('ROLLBACK');
        throw error;
      } finally {
        owner.release();
      }
      expect(
        (
          await f.postgres.admin.query(
            `SELECT details,details #>> '{nested,amount}' AS exact
             FROM ${f.table('finding_evidence')} WHERE id=$1`,
            [ids.evidenceIds[0]],
          )
        ).rows,
      ).toEqual([{ details: record.details, exact: '0.100000000000000001' }]);
      for (const operation of [persistNormalizedFindings, verifyNormalizedFindings])
        await expect(
          transaction(b.tenantId, (q) => operation(q, b, [input])),
        ).rejects.toMatchObject({ reason: 'conflict' });
      expect(await counts(b)).toEqual({ findings: 1, evidence: 1, votes: 0 });
    });

    it('checks existing tenant, run, snapshot, assignment and manifest authority', async () => {
      const a = await f.seed(),
        b = await f.seed();
      for (const change of [
        { runId: randomUUID() },
        { commitSnapshotId: randomUUID() },
        { runAgentId: randomUUID() },
        { agentManifestId: randomUUID() },
        { headSha: 'c'.repeat(40) },
        { runId: b.runId },
        { commitSnapshotId: b.commitSnapshotId },
        { runAgentId: b.runAgentId },
        { agentManifestId: b.agentManifestId },
      ]) {
        const binding = { ...a, ...change };
        await expect(persist(binding, [observation(binding)])).rejects.toMatchObject({
          reason: 'binding_mismatch',
        });
      }
      await expect(
        transaction(b.tenantId, (q) => persistNormalizedFindings(q, a, [observation(a)])),
      ).rejects.toMatchObject({ reason: 'binding_mismatch' });
      expect(await counts(a)).toEqual({ findings: 0, evidence: 0, votes: 0 });
      expect(await counts(b)).toEqual({ findings: 0, evidence: 0, votes: 0 });
    });

    it('requires explicit truthful evidence and full persisted file text', async () => {
      const a = await f.seed();
      const invalid = [observation(a)];
      invalid[0]!.evidence = [];
      const wrongAgent = [observation(a)];
      wrongAgent[0]!.finding.agentId = 'other-specialist';
      const wrongHead = [observation(a)];
      wrongHead[0]!.finding.headSha = 'd'.repeat(40);
      const wrongLevel = [observation(a)];
      wrongLevel[0]!.finding.evidenceLevel = 'runtime_verified';
      for (const batch of [[], invalid, wrongAgent, wrongHead, wrongLevel]) {
        await expect(persist(a, batch)).rejects.toMatchObject({ reason: 'invalid_input' });
      }
      for (const files of [
        [],
        [{ filename: 'src/a.ts' }],
        [{ filename: 'src/a.ts', content: null }],
        [{ filename: 'src/other.ts', content: 'full text' }],
      ]) {
        const b = await f.seed(files);
        await expect(persist(b)).rejects.toMatchObject({ reason: 'binding_mismatch' });
        expect(await counts(b)).toEqual({ findings: 0, evidence: 0, votes: 0 });
      }
      expect(await counts(a)).toEqual({ findings: 0, evidence: 0, votes: 0 });
    });

    it('enforces plain bounded JSON, explicit defaults and canonical UTC observation times', async () => {
      const b = await f.seed();
      const base = observation(b);
      const missingStatus = structuredClone(base),
        missingDetails = structuredClone(base);
      Reflect.deleteProperty(missingStatus.finding, 'status');
      Reflect.deleteProperty(missingDetails.evidence[0]!.record, 'details');
      const candidates: unknown[] = [
        [missingStatus],
        [missingDetails],
        [{ ...base, finding: { ...base.finding, status: undefined } }],
        [{ ...base, finding: { ...base.finding, status: 'resolved' } }],
        [{ ...base, extra: 'unrecognized' }],
        [
          {
            ...base,
            evidence: [{ record: { ...base.evidence[0]!.record, details: undefined }, observedAt }],
          },
        ],
        [
          {
            ...base,
            evidence: [
              { record: { ...base.evidence[0]!.record, summary: ' padded ' }, observedAt },
            ],
          },
        ],
        [{ ...base, finding: { ...base.finding, body: 'x'.repeat(1024 * 1024) } }],
        [
          {
            ...base,
            evidence: [
              {
                ...base.evidence[0]!,
                record: { ...base.evidence[0]!.record, summary: 'x'.repeat(2001) },
              },
            ],
          },
        ],
        Array.from({ length: 1001 }, (_, i) => observation(b, String(i))),
        [{ ...base, evidence: Array.from({ length: 101 }, () => base.evidence[0]!) }],
        ...[
          '2026-11-17T10:20:30Z',
          '2026-11-17T10:20:30.456+00:00',
          '2026-02-30T10:20:30.456Z',
        ].map((time) => [{ ...base, evidence: [{ ...base.evidence[0]!, observedAt: time }] }]),
        [
          {
            ...base,
            evidence: [
              {
                ...base.evidence[0]!,
                record: { ...base.evidence[0]!.record, details: { date: new Date() } },
              },
            ],
          },
        ],
      ];
      for (const input of candidates) {
        await expect(persist(b, input as Parameters<typeof persist>[1])).rejects.toMatchObject({
          reason: 'invalid_input',
        });
      }
      expect(await counts(b)).toEqual({ findings: 0, evidence: 0, votes: 0 });
    });

    it('rejects a failing set-based findings statement without retaining rows or terminal writes', async () => {
      const b = await f.seed();
      await f.postgres.admin.query(
        `ALTER TABLE ${f.table('findings')} ADD CONSTRAINT fixture_sql_failure CHECK (title <> 'Reject second write')`,
      );
      const batch = [observation(b), observation(b, 'producer-2')];
      batch[1]!.finding.title = 'Reject second write';
      let databaseError: unknown;
      try {
        await expect(
          transaction(b.tenantId, async (q) => {
            try {
              await persistNormalizedFindings(q, b, batch);
            } catch (error) {
              databaseError = error;
              throw error;
            }
            await q.query("UPDATE review_run_agents SET status='completed' WHERE id=$1", [
              b.runAgentId,
            ]);
          }),
        ).rejects.toMatchObject({ code: '23514' });
        expect(databaseError).toMatchObject({ code: '23514', constraint: 'fixture_sql_failure' });
        expect(await counts(b)).toEqual({ findings: 0, evidence: 0, votes: 0 });
        expect(
          (
            await f.postgres.admin.query(
              `SELECT status FROM ${f.table('review_run_agents')} WHERE id=$1`,
              [b.runAgentId],
            )
          ).rows,
        ).toEqual([{ status: 'running' }]);
      } finally {
        await f.postgres.admin.query(
          `ALTER TABLE ${f.table('findings')} DROP CONSTRAINT fixture_sql_failure`,
        );
      }
      expect(await persist(b)).toHaveLength(1);
    });

    it('rolls back successful persistence if a composed terminal write fails', async () => {
      const b = await f.seed();
      let staged: Awaited<ReturnType<typeof persist>> | undefined;
      await expect(
        transaction(b.tenantId, async (q) => {
          staged = await persistNormalizedFindings(q, b, [observation(b)]);
          await q.query("UPDATE review_run_agents SET status='not-a-status' WHERE id=$1", [
            b.runAgentId,
          ]);
        }),
      ).rejects.toMatchObject({ code: '23514' });
      expect(await counts(b)).toEqual({ findings: 0, evidence: 0, votes: 0 });
      expect(staged).toHaveLength(1);
      expect(await persist(b)).toEqual(staged);
    });

    it('rejects finding vote invocation links from another run or an invocation with no run', async () => {
      const b = await f.seed();
      const [finding] = await persist(b);
      const admin = f.postgres.admin;
      const otherRunId = randomUUID();
      await admin.query(
        `INSERT INTO ${f.table('review_runs')}
           (id, tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha,
            idempotency_key)
         SELECT $1, tenant_id, repository_id, pull_request_id, commit_snapshot_id, head_sha,
                'fixture-other-run'
         FROM ${f.table('review_runs')} WHERE id = $2`,
        [otherRunId, b.runId],
      );
      const accountId = randomUUID();
      await admin.query(
        `INSERT INTO ${f.table('usage_ledger_accounts')}
           (id, tenant_id, review_unit_balance, monetary_balance_micros,
            safety_reserve_units, safety_reserve_micros)
         VALUES ($1, $2, 100, 1000, 0, 0)`,
        [accountId, b.tenantId],
      );

      async function insertInvocation(runId: string | null, key: string) {
        const reservationId = randomUUID();
        await admin.query(
          `INSERT INTO ${f.table('usage_reservations')}
             (id, tenant_id, account_id, review_run_id, idempotency_key,
              requested_units, requested_cost_micros)
           VALUES ($1, $2, $3, $4, $5, 10, 0)`,
          [reservationId, b.tenantId, accountId, runId ?? b.runId, key],
        );
        const invocationId = randomUUID();
        await admin.query(
          `INSERT INTO ${f.table('model_invocations')}
             (id, tenant_id, reservation_id, review_run_id, agent_manifest_id, provider,
              model, input_tokens, output_tokens, cost_micros, billable_units, status,
              idempotency_key)
           VALUES ($1, $2, $3, $4, $5, 'anthropic', 'fixture-model', 1, 1, 0, 1,
                   'completed', $6)`,
          [invocationId, b.tenantId, reservationId, runId, b.agentManifestId, key],
        );
        return invocationId;
      }

      // Use the fixture administrator to exercise the FK independently of the
      // checked runtime role's lack of vote permissions.
      const insertVote = (invocationId: string) =>
        admin.query(
          `INSERT INTO ${f.table('finding_votes')}
             (tenant_id, finding_id, review_run_id, review_run_agent_id, agent_manifest_id,
              model_invocation_id, idempotency_key, vote, severity, evidence_level,
              confidence, rationale)
           VALUES ($1, $2, $3, $4, $5, $6, 'fixture-vote', 'agree', 'high', 'static_tool',
                   0.75, 'Synthetic vote rationale.')`,
          [
            b.tenantId,
            finding!.persistedFindingId,
            b.runId,
            b.runAgentId,
            b.agentManifestId,
            invocationId,
          ],
        );

      const wrongRun = await insertInvocation(otherRunId, 'other-run');
      const noRun = await insertInvocation(null, 'no-run');
      for (const invocationId of [wrongRun, noRun]) {
        await expect(insertVote(invocationId)).rejects.toMatchObject({
          code: '23503',
          constraint: 'finding_votes_model_invocation_id_review_run_id_tenant_id_fkey',
        });
      }
      expect(await counts(b)).toEqual({ findings: 1, evidence: 1, votes: 0 });

      const sameRun = await insertInvocation(b.runId, 'same-run');
      expect((await insertVote(sameRun)).rowCount).toBe(1);
      expect(await counts(b)).toEqual({ findings: 1, evidence: 1, votes: 1 });

      // The parent side of the same composite FK preserves an established link.
      // An unreferenced invocation is a control for the fixture's delete path.
      expect(
        (await admin.query(`DELETE FROM ${f.table('model_invocations')} WHERE id=$1`, [wrongRun]))
          .rowCount,
      ).toBe(1);
      for (const query of [
        { sql: `DELETE FROM ${f.table('model_invocations')} WHERE id=$1`, params: [sameRun] },
        {
          sql: `UPDATE ${f.table('model_invocations')} SET review_run_id=$2 WHERE id=$1`,
          params: [sameRun, otherRunId],
        },
        {
          sql: `UPDATE ${f.table('model_invocations')} SET review_run_id=NULL WHERE id=$1`,
          params: [sameRun],
        },
      ]) {
        await expect(admin.query(query.sql, query.params)).rejects.toMatchObject({
          code: '23503',
          constraint: 'finding_votes_model_invocation_id_review_run_id_tenant_id_fkey',
        });
      }
      const retained = await admin.query(
        `SELECT v.model_invocation_id, i.review_run_id FROM ${f.table('finding_votes')} v
         JOIN ${f.table('model_invocations')} i ON i.id=v.model_invocation_id
         WHERE v.finding_id=$1`,
        [finding!.persistedFindingId],
      );
      expect(retained.rows).toEqual([{ model_invocation_id: sameRun, review_run_id: b.runId }]);
      expect(await counts(b)).toEqual({ findings: 1, evidence: 1, votes: 1 });
    });

    it('reads a persisted vote with validated specialist identity into the decision', async () => {
      const b = await f.seed();
      const other = await f.seed();
      const finding = observation(b).finding;
      const [receipt] = await persist(b);
      const voteId = randomUUID();
      await f.postgres.admin.query(
        `INSERT INTO ${f.table('finding_votes')}
         (id,tenant_id,finding_id,review_run_id,review_run_agent_id,agent_manifest_id,idempotency_key,vote,severity,evidence_level,confidence,rationale,details)
         VALUES($1,$2,$3,$4,$5,$6,'vote-1','disagree','medium','static_tool',0.8,'Fixture rationale', '{"source":"fixture"}')`,
        [voteId, b.tenantId, receipt!.persistedFindingId, b.runId, b.runAgentId, b.agentManifestId],
      );
      const manifest = f.manifests.get(b.agentManifestId)!;
      const registry = { load: async () => manifest };
      const binding = {
        tenantId: b.tenantId,
        runId: b.runId,
        runAgentId: b.runAgentId,
        headSha: b.headSha,
        manifestKey: manifest.key,
        manifestVersion: manifest.version,
      };
      const read = (
        tenantId = b.tenantId,
        value = binding,
        loader: AgentManifestLoader = registry,
      ) => f.voteDatabase.transaction(tenantId, (q) => readDecisionVotes(q, loader, value));
      const reader = openDecisionVoteReader(f.voteOptions, registry);
      const votes = await reader.read(binding).finally(() => reader.close());
      expect(votes).toHaveLength(1);
      // A different catalog can return a valid document with the same UUID, key and version.
      const alternate = AgentManifestV1Schema.parse({
        ...manifest.document,
        name: 'Alternate specialist',
      });
      const foreignRecord = {
        ...manifest,
        name: alternate.name,
        document: alternate,
        checksum: canonicalManifest(alternate).checksum,
      };
      expect(foreignRecord.checksum).not.toBe(manifest.checksum);
      const wrong = { load: async () => foreignRecord };
      const otherCatalog = openDecisionVoteReader(f.voteOptions, wrong);
      await expect(
        otherCatalog.read(binding).finally(() => otherCatalog.close()),
      ).rejects.toMatchObject({ reason: 'unavailable' });
      // The checked transaction redacts errors. Confirm the precise rejection inside it.
      await f.voteDatabase.transaction(b.tenantId, async (q) => {
        await expect(readDecisionVotes(q, wrong, binding)).rejects.toMatchObject({
          reason: 'binding_mismatch',
        });
      });
      // A catalog adapter may recycle its result while the SQL query is in flight.
      // Never relabel a persisted assessment with a later catalog identity.
      const mutable = { ...manifest };
      const observed = await f.voteDatabase.transaction(b.tenantId, (q) =>
        readDecisionVotes(
          {
            query(sql, values) {
              mutable.key = 'different-specialist';
              mutable.id = other.agentManifestId;
              return q.query(sql, values);
            },
          },
          { load: async () => mutable },
          binding,
        ),
      );
      expect(observed).toEqual(votes);
      expect(votes[0]!.vote).toEqual({
        agentId: b.agentKey,
        findingId: receipt!.persistedFindingId,
        vote: 'disagree',
        severity: 'medium',
        evidenceLevel: 'static_tool',
        confidence: 0.8,
        rationale: 'Fixture rationale',
      });
      expect(votes[0]!.provenance).toMatchObject({
        id: voteId,
        tenantId: b.tenantId,
        runId: b.runId,
        runAgentId: b.runAgentId,
        agentManifestId: b.agentManifestId,
        modelInvocationId: null,
        idempotencyKey: 'vote-1',
        details: { source: 'fixture' },
      });
      const decision = computeAgentDecision({
        findings: [{ ...finding, id: receipt!.persistedFindingId }],
        votes: votes.map((v) => v.vote),
      });
      expect(decision.voteSummaries).toEqual([
        { findingId: receipt!.persistedFindingId, agree: 0, disagree: 1, abstain: 0, total: 1 },
      ]);
      for (const [tenantId, value, loader] of [
        [other.tenantId, binding, registry],
        [b.tenantId, { ...binding, runId: other.runId }, registry],
        [b.tenantId, { ...binding, runAgentId: other.runAgentId }, registry],
        [b.tenantId, { ...binding, headSha: 'b'.repeat(40) }, registry],
        [b.tenantId, binding, { load: async () => undefined }],
        [b.tenantId, binding, { load: async () => ({ ...manifest, id: other.agentManifestId }) }],
      ] as const)
        await expect(read(tenantId, value, loader)).rejects.toThrow();
      const empty = await f.voteDatabase.transaction(other.tenantId, (q) =>
        readDecisionVotes(
          q,
          { load: async () => f.manifests.get(other.agentManifestId) },
          {
            tenantId: other.tenantId,
            runId: other.runId,
            runAgentId: other.runAgentId,
            headSha: other.headSha,
            manifestKey: other.agentKey,
            manifestVersion: f.manifests.get(other.agentManifestId)!.version,
          },
        ),
      );
      expect(empty).toEqual([]);
    });

    it('rejects a vote login for ordinary transactions and rejects excess vote reader grants', async () => {
      const b = await f.seed();
      const ordinary = openTenantDatabase(f.voteOptions);
      try {
        await expect(ordinary.transaction(b.tenantId, async () => 1)).rejects.toMatchObject({
          reason: 'unsafe_role',
        });
      } finally {
        await ordinary.close();
      }
      for (const grant of [
        `SELECT (document) ON ${f.table('agent_manifests')}`,
        `UPDATE (key) ON ${f.table('agent_manifests')}`,
        `SELECT ON ${f.table('findings')}`,
        `INSERT ON ${f.table('finding_votes')}`,
      ]) {
        await f.postgres.admin.query(`GRANT ${grant} TO vote_reader`);
        try {
          await expect(f.voteDatabase.transaction(b.tenantId, async () => 1)).rejects.toMatchObject(
            { reason: 'unsafe_role' },
          );
        } finally {
          await f.postgres.admin.query(`REVOKE ${grant} FROM vote_reader`);
        }
      }
      expect(await f.voteDatabase.transaction(b.tenantId, async () => 1)).toBe(1);
    });

    it('enforces tenant isolation and denies catalog and vote reads to the restricted role', async () => {
      const a = await f.seed(),
        b = await f.seed();
      await persist(a);
      await transaction(b.tenantId, async (q) => {
        expect((await q.query('SELECT * FROM findings')).rows).toEqual([]);
        expect((await q.query('SELECT * FROM finding_evidence')).rows).toEqual([]);
        expect(
          (
            await q.query(
              `SELECT current_user,rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`,
            )
          ).rows,
        ).toEqual([
          { current_user: 'mock_execution_service', rolsuper: false, rolbypassrls: false },
        ]);
      });
      const columns = await f.voteDatabase.transaction(a.tenantId, (q) =>
        q.query(
          `SELECT attname FROM pg_catalog.pg_attribute
         WHERE attrelid='agent_manifests'::regclass AND attnum > 0 AND NOT attisdropped
           AND pg_catalog.has_column_privilege(current_user, attrelid, attnum, 'SELECT')
         ORDER BY attname`,
        ),
      );
      expect(columns.rows.map((row) => row['attname'])).toEqual([
        'checksum',
        'id',
        'key',
        'version',
      ]);
      for (const sql of ['SELECT * FROM agent_manifests', 'SELECT * FROM finding_votes']) {
        await expect(transaction(a.tenantId, (q) => q.query(sql))).rejects.toMatchObject({
          code: '42501',
        });
      }
      await expect(
        transaction(a.tenantId, (q) =>
          q.query(
            "INSERT INTO finding_evidence(id,tenant_id,finding_id,source,evidence_level,evidence_tier,summary) VALUES($1,$2,$3,'static_tool','static_tool',0,'foreign')",
            [randomUUID(), b.tenantId, randomUUID()],
          ),
        ),
      ).rejects.toMatchObject({ code: '42501' });
    });

    it('detaches observations before its first awaited SQL operation', async () => {
      const b = await f.seed();
      const batch = [observation(b)];
      const original = structuredClone(batch);
      await transaction(b.tenantId, async (q) => {
        let first = true;
        const paused: TenantQueries = {
          async query(sql, values) {
            if (first) {
              first = false;
              batch[0]!.finding.title = 'Mutation after call';
              batch[0]!.evidence[0]!.record.details = { changed: true };
              batch.push(observation(b, 'injected'));
            }
            return q.query(sql, values);
          },
        };
        await persistNormalizedFindings(paused, b, batch);
      });
      expect(await counts(b)).toEqual({ findings: 1, evidence: 1, votes: 0 });
      expect(await persist(b, original)).toHaveLength(1);
    });

    it('holds existing run, snapshot and assignment authority locks until caller commit', async () => {
      const b = await f.seed();
      await transaction(b.tenantId, async (q) => {
        await persistNormalizedFindings(q, b, [observation(b)]);
        const other = await f.postgres.admin.connect();
        try {
          for (const [table, id] of [
            ['review_runs', b.runId],
            ['commit_snapshots', b.commitSnapshotId],
            ['review_run_agents', b.runAgentId],
          ]) {
            await other.query('BEGIN');
            await other.query("SET LOCAL lock_timeout='100ms'");
            await expect(
              other.query(`SELECT id FROM ${f.table(table!)} WHERE id=$1 FOR UPDATE`, [id]),
            ).rejects.toMatchObject({ code: '55P03' });
            await other.query('ROLLBACK');
          }
        } finally {
          await other.query('ROLLBACK');
          other.release();
        }
      });
      expect(await counts(b)).toEqual({ findings: 1, evidence: 1, votes: 0 });
    });

    it.each([
      [1000, 5000],
      [75, 7000],
    ])(
      'persists a documented-maximum batch of %i findings within the default transaction deadline',
      async (findings, minimumEvidence) => {
        const b = await f.seed();
        const batch = maximumNormalizedFindingBatch(b, findings);
        const evidence = batch.reduce((n, o) => n + o.evidence.length, 0);
        expect(evidence).toBeGreaterThan(minimumEvidence);
        // The shared fixture raises the deadline to 30 s; use the 10 s default here.
        const database = openTenantDatabase({
          connectionString: f.serviceConnectionString,
          schema: f.schema,
          maxConnections: 1,
        });
        try {
          let callbackError: unknown;
          const run = <T>(operation: (q: TenantQueries) => Promise<T>) =>
            database
              .transaction(b.tenantId, async (q) => {
                try {
                  return await operation(q);
                } catch (error) {
                  callbackError = error;
                  throw error;
                }
              })
              .catch((error: unknown) => {
                throw callbackError ?? error;
              });
          const receipt = await run((q) => persistNormalizedFindings(q, b, batch));
          expect(receipt.map((r) => r.findingId)).toEqual(batch.map((o) => o.finding.id));
          expect(await counts(b)).toEqual({ findings, evidence, votes: 0 });
          expect(await run((q) => verifyNormalizedFindings(q, b, batch))).toEqual(receipt);
          expect(await run((q) => persistNormalizedFindings(q, b, batch))).toEqual(receipt);
          expect(await counts(b)).toEqual({ findings, evidence, votes: 0 });
        } finally {
          await database.close();
        }
      },
      120_000,
    );

    it('returns receipts in caller input order for fingerprints that are not sorted', async () => {
      const b = await f.seed();
      const batch = ['c', 'a', 'b'].map((key) => observation(b, `producer-${key}`));
      const receipt = await persist(b, batch);
      expect(receipt.map((r) => r.findingId)).toEqual(['producer-c', 'producer-a', 'producer-b']);
      for (const r of receipt) {
        expect(
          (
            await f.postgres.admin.query(
              `SELECT fingerprint FROM ${f.table('findings')} WHERE id=$1`,
              [r.persistedFindingId],
            )
          ).rows,
        ).toEqual([{ fingerprint: `fingerprint-${r.findingId}` }]);
      }
      const permuted = [batch[2]!, batch[0]!, batch[1]!];
      expect(
        await transaction(b.tenantId, (q) => verifyNormalizedFindings(q, b, permuted)),
      ).toEqual([receipt[2], receipt[0], receipt[1]]);
    });

    it('rejects a new batch for a sealed run without writing, but replays a retained one', async () => {
      const seal = (b: Binding) =>
        f.postgres.admin.query(
          `INSERT INTO ${f.table('review_execution_evidence')}
           (tenant_id,review_run_id,head_sha,input_digest,configuration_digest,evidence_digest,
            input_document,configuration,outcome,execution_status,decision)
           VALUES($1,$2,$3,$4,$4,$4,'{}'::jsonb,'{}'::jsonb,
             '{"status":"completed","decision":"non_blocking"}'::jsonb,'completed','non_blocking')`,
          [b.tenantId, b.runId, b.headSha, 'e'.repeat(64)],
        );
      const sealed = await f.seed();
      await seal(sealed);
      await expect(persist(sealed)).rejects.toMatchObject({ reason: 'conflict' });
      expect(await counts(sealed)).toEqual({ findings: 0, evidence: 0, votes: 0 });

      // A batch committed before the seal is still verifiable and replayable read-only.
      const retained = await f.seed();
      const receipt = await persist(retained);
      await f.postgres.admin.query(
        `UPDATE ${f.table('review_run_agents')} SET status='completed' WHERE id=$1`,
        [retained.runAgentId],
      );
      await seal(retained);
      expect(await persist(retained)).toEqual(receipt);
      expect(
        await transaction(retained.tenantId, (q) =>
          verifyNormalizedFindings(q, retained, [observation(retained)]),
        ),
      ).toEqual(receipt);
      expect(await counts(retained)).toEqual({ findings: 1, evidence: 1, votes: 0 });
    });

    it.each(['pending', 'completed', 'failed', 'skipped'])(
      'rejects a new batch for a %s run agent without writing',
      async (status) => {
        const b = await f.seed();
        await f.postgres.admin.query(
          `UPDATE ${f.table('review_run_agents')} SET status=$2 WHERE id=$1`,
          [b.runAgentId, status],
        );
        await expect(persist(b)).rejects.toMatchObject({ reason: 'conflict' });
        expect(await counts(b)).toEqual({ findings: 0, evidence: 0, votes: 0 });
      },
    );

    it('uses snapshot filename precedence and excludes removed files', async () => {
      const content = 'export const a = 1;';
      for (const files of [
        [{ filename: 'src/other.ts', path: 'src/a.ts', content }],
        [{ filename: null, path: 'src/a.ts', content }],
        [{ filename: 'src/a.ts', status: 'removed', content }],
        [['src/a.ts']],
        { filename: 'src/a.ts', content },
      ]) {
        const b = await f.seed(files);
        await expect(persist(b)).rejects.toMatchObject({ reason: 'binding_mismatch' });
        expect(await counts(b)).toEqual({ findings: 0, evidence: 0, votes: 0 });
      }
      for (const files of [
        [{ path: 'src/a.ts', content }],
        [{ filename: 'src/a.ts', path: 'src/other.ts', status: 'modified', content }],
      ]) {
        const b = await f.seed(files);
        expect(await persist(b)).toHaveLength(1);
      }
    });

    it('compares replayed confidence exactly regardless of extra_float_digits', async () => {
      const b = await f.seed();
      const batch = [observation(b)];
      batch[0]!.finding.confidence = 0.1 + 0.2;
      const receipt = await persist(b, batch);
      const replay = (input: typeof batch) =>
        transaction(b.tenantId, async (q) => {
          await q.query('SET LOCAL extra_float_digits = 0');
          return verifyNormalizedFindings(q, b, input);
        });
      expect(await replay(batch)).toEqual(receipt);
      const rounded = structuredClone(batch);
      rounded[0]!.finding.confidence = 0.3;
      await expect(replay(rounded)).rejects.toMatchObject({ reason: 'conflict' });
      expect(
        (
          await f.postgres.admin.query(
            `SELECT confidence FROM ${f.table('findings')} WHERE review_run_id=$1`,
            [b.runId],
          )
        ).rows,
      ).toEqual([{ confidence: 0.1 + 0.2 }]);
    });
  },
);
