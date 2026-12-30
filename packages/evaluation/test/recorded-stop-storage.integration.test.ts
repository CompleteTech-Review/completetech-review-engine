import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  evaluationDocumentDigest,
  openEvaluationStore,
  type EvaluationCaseResult,
  type TenantDatabase,
} from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import { evaluationHeadSha, type LoadedEvaluationCorpus } from '../src/corpus.js';
import { runRecordedEvaluation } from '../src/recorded-run.js';

const enabled = Boolean(process.env['CTR_FIXTURE_TESTS'] || process.env['DB_TESTS_REQUIRED']);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

describe.skipIf(!enabled)('recorded stop persistence with owned PostgreSQL', () => {
  it('persists cancellation and deadline after claim, replays stops, and completes a fresh run', async () => {
    const fixturePath = fileURLToPath(
      new URL('../../db/test/support/evaluation-fixture.ts', import.meta.url),
    );
    const { startEvaluationFixture } = await import(fixturePath);
    const fixture = await startEvaluationFixture();
    const clock = vi.spyOn(performance, 'now');
    try {
      const tenantId = await fixture.seedTenant();
      const items = ['first', 'second'].map((id) => ({
        id,
        caseDigest: hash(`${id}-case`),
        baseDigest: hash(`${id}-base`),
        headDigest: hash(`${id}-head`),
        diffDigest: hash(`${id}-diff`),
        repository: 'synthetic/synthetic-review-example' as const,
        path: `${id}.ts`,
        headContent: `export const ${id} = 1;`,
        expected: [] as const,
      }));
      const corpus: LoadedEvaluationCorpus = {
        id: 'recorded-stop-corpus',
        revision: 'v1',
        cases: items,
        provenance: {
          id: 'recorded-stop-corpus',
          revision: 'v1',
          format: 'companion-v1+exact-matchers/v1',
          manifestDigest: hash('manifest'),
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
        agent: 'agent',
        agentVersion: 'v1',
        preset: 'preset',
        presetVersion: 'v1',
        model: 'model',
        modelVersion: 'v1',
        perCaseTimeoutMs: 1000,
        totalTimeoutMs: 10000,
      };
      const runtimeProvenance = {
        runnerVersion: 'ctr-eval/recorded-reference-v1' as const,
        nodeVersion: process.version,
        executableDigest: hash('runtime'),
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
      const request = (runId: string) => ({
        tenantId,
        runId,
        corpus,
        configuration,
        runtimeProvenance,
        records,
      });
      const store = openEvaluationStore(fixture.database);
      const inspect = async (runId: string) => {
        const run = await store.read({ tenantId, runId });
        const rows = await fixture.postgres.admin.query(
          `SELECT result FROM ${fixture.table('eval_results')} WHERE tenant_id=$1 AND run_id=$2 ORDER BY case_id`,
          [tenantId, runId],
        );
        const results = rows.rows.map((row: { result: EvaluationCaseResult }) => row.result);
        return { run, results };
      };
      const afterClaim = (action: () => void): TenantDatabase => ({
        transaction: async (tenant, operation, signal, track) => {
          const result = await fixture.database.transaction(tenant, operation, signal, track);
          if (
            !actionTaken &&
            result &&
            typeof result === 'object' &&
            'kind' in result &&
            result.kind === 'claimed'
          ) {
            actionTaken = true;
            action();
          }
          return result;
        },
        close: async () => {},
      });
      let actionTaken = false;

      const cancelledId = randomUUID();
      const cancel = new AbortController();
      actionTaken = false;
      await expect(
        runRecordedEvaluation(
          request(cancelledId),
          afterClaim(() => cancel.abort()),
          cancel.signal,
        ),
      ).rejects.toMatchObject({ reason: 'cancelled' });
      expect(actionTaken).toBe(true);
      const cancelled = await inspect(cancelledId);
      expect(cancelled.run?.outcome).toEqual({ status: 'cancelled', metrics: null });
      expect(cancelled.run?.results).toHaveLength(2);
      expect(cancelled.run?.results.map((result) => result.status)).toEqual(['not_run', 'not_run']);
      expect(
        cancelled.run?.results.every(
          (result: EvaluationCaseResult) =>
            result.resultDigest === null && result.inputTokens === 0 && result.outputTokens === 0,
        ),
      ).toBe(true);
      expect(cancelled.results).toHaveLength(2);
      expect(
        cancelled.results.every(
          (result: EvaluationCaseResult) =>
            result.status === 'not_run' &&
            result.resultDigest === null &&
            result.inputTokens === 0 &&
            result.outputTokens === 0,
        ),
      ).toBe(true);
      const cancelledRetry = await runRecordedEvaluation(request(cancelledId), fixture.database);
      expect(cancelledRetry.replayed).toBe(true);
      expect(cancelledRetry.outcome).toEqual({ status: 'cancelled', metrics: null });
      expect((await inspect(cancelledId)).run?.outcome.status).toBe('cancelled');

      const deadlineId = randomUUID();
      clock.mockReturnValue(0);
      actionTaken = false;
      await expect(
        runRecordedEvaluation(
          request(deadlineId),
          afterClaim(() => clock.mockReturnValue(configuration.totalTimeoutMs)),
        ),
      ).rejects.toMatchObject({ reason: 'timed_out' });
      expect(actionTaken).toBe(true);
      const timedOut = await inspect(deadlineId);
      expect(timedOut.run?.outcome).toEqual({ status: 'timed_out', metrics: null });
      expect(timedOut.run?.results.map((result) => result.status)).toEqual(['not_run', 'not_run']);
      expect(
        timedOut.results.every(
          (result: EvaluationCaseResult) =>
            result.resultDigest === null && result.inputTokens === 0 && result.outputTokens === 0,
        ),
      ).toBe(true);
      const deadlineRetry = await runRecordedEvaluation(request(deadlineId), fixture.database);
      expect(deadlineRetry.replayed).toBe(true);
      expect(deadlineRetry.outcome.status).toBe('timed_out');
      expect((await inspect(deadlineId)).run?.outcome.status).toBe('timed_out');

      clock.mockReturnValue(0);
      const successId = randomUUID();
      const completed = await runRecordedEvaluation(request(successId), fixture.database);
      expect(completed.outcome.status).toBe('completed');
      expect(completed.results.map((result) => result.status)).toEqual(['completed', 'completed']);
      expect((await inspect(successId)).run?.outcome.status).toBe('completed');
    } finally {
      clock.mockRestore();
      await fixture.close();
    }
  }, 125000);
});
