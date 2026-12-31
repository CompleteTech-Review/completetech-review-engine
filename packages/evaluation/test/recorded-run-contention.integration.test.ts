import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { evaluationDocumentDigest, openEvaluationStore, type TenantDatabase } from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import { evaluationHeadSha, type LoadedEvaluationCorpus } from '../src/corpus.js';
import { runRecordedEvaluation } from '../src/recorded-run.js';

const enabled = Boolean(process.env['CTR_FIXTURE_TESTS'] || process.env['DB_TESTS_REQUIRED']);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe.skipIf(!enabled)('recorded evaluation claim contention with owned PostgreSQL', () => {
  it('serializes busy claims, replays identical evidence, and conflicts on changed scored evidence', async () => {
    const fixturePath = fileURLToPath(
      new URL('../../db/test/support/evaluation-fixture.ts', import.meta.url),
    );
    const { startEvaluationFixture } = await import(fixturePath);
    const fixture = await startEvaluationFixture();
    try {
      const tenantId = await fixture.seedTenant();
      const otherTenantId = await fixture.seedTenant();
      const items = ['case-z', 'case-a'].map((id) => ({
        id,
        caseDigest: hash(`${id}-case`),
        baseDigest: hash(`${id}-base`),
        headDigest: hash(`${id}-head`),
        diffDigest: hash(`${id}-diff`),
        repository: 'synthetic/synthetic-review-example' as const,
        path: `${id}.ts`,
        headContent: `export const ${id.replace('-', '_')} = 1;`,
        expected: [] as const,
      }));
      const corpus: LoadedEvaluationCorpus = {
        id: 'recorded-contention-corpus',
        revision: 'v1',
        cases: items,
        provenance: {
          id: 'recorded-contention-corpus',
          revision: 'v1',
          format: 'companion-v1+exact-matchers/v1',
          manifestDigest: hash('contention-manifest'),
          cases: items.map((item) => ({
            id: item.id,
            caseDigest: item.caseDigest,
            baseDigest: item.baseDigest,
            headDigest: item.headDigest,
            diffDigest: item.diffDigest,
            expectedFindings: 0,
          })),
        },
      };
      const configuration = {
        mode: 'recorded-reference-v1' as const,
        agent: 'synthetic-agent',
        agentVersion: 'v1',
        preset: 'synthetic-preset',
        presetVersion: 'v1',
        model: 'synthetic-model',
        modelVersion: 'v1',
        perCaseTimeoutMs: 1000,
        totalTimeoutMs: 10000,
      };
      const runtimeProvenance = {
        runnerVersion: 'ctr-eval/recorded-reference-v1' as const,
        nodeVersion: process.version,
        executableDigest: hash('recorded-contention-runtime'),
      };
      const records = await Promise.all(
        items.map(async (item) => {
          const result = await runMockReview({
            tenantId,
            repository: item.repository,
            pullRequestNumber: 1,
            headSha: evaluationHeadSha(item.headDigest),
            files: [{ path: item.path, content: item.headContent }],
          });
          return {
            caseId: item.id,
            caseDigest: item.caseDigest,
            headDigest: item.headDigest,
            corpusDigest: evaluationDocumentDigest(corpus.provenance),
            configurationDigest: evaluationDocumentDigest(configuration),
            result,
            publication: composeConsolidatedReview(result),
            elapsedMs: 3,
          };
        }),
      );
      const request = (runId: string, evidence = records) => ({
        tenantId,
        runId,
        corpus,
        configuration,
        runtimeProvenance,
        records: evidence,
      });
      const store = openEvaluationStore(fixture.database);
      const inspect = async (runId: string) => {
        const rows = await fixture.postgres.admin.query(
          `SELECT tenant_id,run_id,status,lease_epoch,evidence_digest FROM ${fixture.table('eval_runs')} WHERE tenant_id=$1 AND run_id=$2`,
          [tenantId, runId],
        );
        const results = await fixture.postgres.admin.query(
          `SELECT case_id,result FROM ${fixture.table('eval_results')} WHERE tenant_id=$1 AND run_id=$2 ORDER BY case_id COLLATE "C"`,
          [tenantId, runId],
        );
        return { runs: rows.rows, results: results.rows };
      };
      const claimBarrier = () => {
        const claimed = deferred();
        const release = deferred();
        let paused = false;
        const database: TenantDatabase = {
          transaction: async (tenant, operation, signal, trackCompletion) => {
            const result = await fixture.database.transaction(
              tenant,
              operation,
              signal,
              trackCompletion,
            );
            if (
              !paused &&
              result &&
              typeof result === 'object' &&
              'kind' in result &&
              result.kind === 'claimed'
            ) {
              paused = true;
              claimed.resolve();
              await release.promise;
            }
            return result;
          },
          close: async () => {},
        };
        return { database, claimed: claimed.promise, release: release.resolve };
      };

      const replayRunId = randomUUID();
      const replayBarrier = claimBarrier();
      const firstReplay = runRecordedEvaluation(request(replayRunId), replayBarrier.database);
      await replayBarrier.claimed;
      expect(await inspect(replayRunId)).toMatchObject({
        runs: [{ status: 'running', lease_epoch: '1' }],
        results: [],
      });
      await expect(
        runRecordedEvaluation(request(replayRunId), fixture.database),
      ).rejects.toMatchObject({
        reason: 'busy',
      });
      replayBarrier.release();
      const committedReplay = await firstReplay;
      expect(committedReplay.outcome.status).toBe('completed');
      expect(committedReplay.epoch).toBe('1');
      const replayed = await runRecordedEvaluation(request(replayRunId), fixture.database);
      expect(replayed.replayed).toBe(true);
      expect(replayed.epoch).toBe(committedReplay.epoch);
      expect(replayed.evidenceDigest).toBe(committedReplay.evidenceDigest);
      expect(replayed.results).toEqual(committedReplay.results);
      const replayRows = await inspect(replayRunId);
      expect(replayRows.runs).toHaveLength(1);
      expect(replayRows.runs[0]?.lease_epoch).toBe('1');
      expect(replayRows.results.map((row: { case_id: string }) => row.case_id)).toEqual([
        'case-a',
        'case-z',
      ]);
      expect(replayRows.results.map((row: { result: unknown }) => row.result)).toEqual(
        committedReplay.results,
      );

      const conflictRunId = randomUUID();
      const changedRecords = records.map((record) => ({
        ...record,
        elapsedMs: record.elapsedMs + 7,
      }));
      const conflictBarrier = claimBarrier();
      const firstConflict = runRecordedEvaluation(request(conflictRunId), conflictBarrier.database);
      await conflictBarrier.claimed;
      await expect(
        runRecordedEvaluation(request(conflictRunId, changedRecords), fixture.database),
      ).rejects.toMatchObject({ reason: 'busy' });
      conflictBarrier.release();
      const committedOriginal = await firstConflict;
      expect(committedOriginal.outcome.status).toBe('completed');
      expect(changedRecords).not.toEqual(records);
      await expect(
        runRecordedEvaluation(request(conflictRunId, changedRecords), fixture.database),
      ).rejects.toMatchObject({ reason: 'conflict' });
      const conflictRows = await inspect(conflictRunId);
      expect(conflictRows.runs).toHaveLength(1);
      expect(conflictRows.runs[0]?.status).toBe('completed');
      expect(conflictRows.runs[0]?.lease_epoch).toBe('1');
      expect(conflictRows.results).toHaveLength(2);
      expect(await store.read({ tenantId: otherTenantId, runId: conflictRunId })).toBeUndefined();
      expect(await store.read({ tenantId: otherTenantId, runId: replayRunId })).toBeUndefined();
      const otherTenantRows = await fixture.postgres.admin.query(
        `SELECT run_id FROM ${fixture.table('eval_runs')} WHERE tenant_id=$1 AND run_id=ANY($2::uuid[])`,
        [otherTenantId, [replayRunId, conflictRunId]],
      );
      expect(otherTenantRows.rows).toEqual([]);
    } finally {
      await fixture.close();
    }
  }, 125000);
});
