import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { evaluationDocumentDigest, openEvaluationStore, type TenantDatabase } from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import { evaluationHeadSha, type LoadedEvaluationCorpus } from '../src/corpus.js';
import { groupedReceiptReport } from '../src/grouped-receipt-report.js';
import { runRecordedEvaluation } from '../src/recorded-run.js';

const enabled = Boolean(process.env['CTR_FIXTURE_TESTS'] || process.env['DB_TESTS_REQUIRED']);
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
describe.skipIf(!enabled)('recorded persistence with owned PostgreSQL', () => {
  it('commits, replays, isolates tenants and rejects conflicts and invalid recordings', async () => {
    const fixturePath = fileURLToPath(
      new URL('../../db/test/support/evaluation-fixture.ts', import.meta.url),
    );
    const { startEvaluationFixture } = await import(fixturePath);
    const fixture = await startEvaluationFixture();
    try {
      const tenantId = await fixture.seedTenant();
      const other = await fixture.seedTenant();
      const item = {
        id: 'case',
        caseDigest: hash('case'),
        baseDigest: hash('base'),
        headDigest: hash('head'),
        diffDigest: hash('diff'),
        repository: 'synthetic/synthetic-review-example' as const,
        path: 'example.ts',
        headContent: 'export const x = 1;',
        expected: [],
      };
      const corpus: LoadedEvaluationCorpus = {
        id: 'corpus',
        revision: 'v1',
        cases: [item],
        provenance: {
          id: 'corpus',
          revision: 'v1',
          format: 'companion-v1+exact-matchers/v1',
          manifestDigest: hash('manifest'),
          cases: [
            {
              id: item.id,
              caseDigest: item.caseDigest,
              baseDigest: item.baseDigest,
              headDigest: item.headDigest,
              diffDigest: item.diffDigest,
              expectedFindings: 0,
            },
          ],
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
      const result = await runMockReview({
        tenantId,
        repository: item.repository,
        pullRequestNumber: 1,
        headSha: evaluationHeadSha(item.headDigest),
        files: [{ path: item.path, content: item.headContent }],
      });
      const record = {
        caseId: item.id,
        caseDigest: item.caseDigest,
        headDigest: item.headDigest,
        corpusDigest: evaluationDocumentDigest(corpus.provenance),
        configurationDigest: evaluationDocumentDigest(configuration),
        result,
        publication: composeConsolidatedReview(result),
        elapsedMs: 3,
      };
      const runId = randomUUID();
      const request = {
        tenantId,
        runId,
        corpus,
        configuration,
        runtimeProvenance,
        records: [record],
      };
      const first = await runRecordedEvaluation(request, fixture.database);
      expect(first.outcome.status).toBe('completed');
      expect(
        groupedReceiptReport([{ receipt: first, configuration }]).groups[0]?.completedCases,
      ).toBe(1);
      const store = openEvaluationStore(fixture.database);
      expect((await store.read({ tenantId, runId }))?.evidenceDigest).toBe(first.evidenceDigest);
      expect(await store.read({ tenantId: other, runId })).toBeUndefined();
      const retry = await runRecordedEvaluation(request, fixture.database);
      expect(retry.replayed).toBe(true);
      expect(retry.evidenceDigest).toBe(first.evidenceDigest);
      await expect(
        runRecordedEvaluation(
          { ...request, records: [{ ...record, elapsedMs: record.elapsedMs + 1 }] },
          fixture.database,
        ),
      ).rejects.toMatchObject({ reason: 'conflict' });
      const changed = { ...configuration, modelVersion: 'v2' };
      await expect(
        runRecordedEvaluation(
          {
            ...request,
            configuration: changed,
            records: [{ ...record, configurationDigest: evaluationDocumentDigest(changed) }],
          },
          fixture.database,
        ),
      ).rejects.toMatchObject({ reason: 'conflict' });
      const invalidRun = randomUUID();
      await expect(
        runRecordedEvaluation(
          { ...request, runId: invalidRun, records: [{ ...record, headDigest: hash('wrong') }] },
          fixture.database,
        ),
      ).rejects.toThrow();
      expect(await store.read({ tenantId, runId: invalidRun })).toBeUndefined();
      await expect(
        runRecordedEvaluation({ ...request, tenantId: other }, fixture.database),
      ).rejects.toThrow();
      const failedRun = randomUUID();
      let transactions = 0;
      const failingDatabase: TenantDatabase = {
        transaction: async (tenant, operation, signal, track) => {
          if (++transactions === 2) throw new Error('synthetic finish failure');
          return fixture.database.transaction(tenant, operation, signal, track);
        },
        close: async () => {},
      };
      await expect(
        runRecordedEvaluation({ ...request, runId: failedRun }, failingDatabase),
      ).rejects.toMatchObject({ reason: 'unavailable' });
      const pending = await fixture.postgres.admin.query(
        `SELECT status,lease_epoch FROM ${fixture.table('eval_runs')} WHERE tenant_id=$1 AND run_id=$2`,
        [tenantId, failedRun],
      );
      expect(pending.rows[0]?.status).toBe('running');
      expect(pending.rows[0]?.lease_epoch).toBe('1');
      await expect(
        runRecordedEvaluation({ ...request, runId: failedRun }, fixture.database),
      ).rejects.toMatchObject({ reason: 'busy' });
      const lease = await fixture.postgres.admin.query(
        `SELECT GREATEST(0, ceil(extract(epoch FROM lease_until - clock_timestamp()) * 1000))::int AS remaining_ms
         FROM ${fixture.table('eval_runs')} WHERE tenant_id=$1 AND run_id=$2 AND status='running'`,
        [tenantId, failedRun],
      );
      expect(lease.rowCount).toBe(1);
      await new Promise((resolve) =>
        setTimeout(resolve, Number(lease.rows[0]?.remaining_ms ?? 0) + 250),
      );
      const recovered = await runRecordedEvaluation(
        { ...request, runId: failedRun },
        fixture.database,
      );
      expect(recovered.outcome.status).toBe('completed');
      expect(recovered.epoch).toBe('2');
      expect(recovered.replayed).toBe(false);
      await expect(
        store.finish({
          tenantId,
          runId: failedRun,
          epoch: pending.rows[0]!.lease_epoch,
          outcome: recovered.outcome,
          results: recovered.results,
        }),
      ).rejects.toMatchObject({ reason: 'stale_lease' });
      const recoveredRetry = await runRecordedEvaluation(
        { ...request, runId: failedRun },
        fixture.database,
      );
      expect(recoveredRetry.replayed).toBe(true);
      expect(recoveredRetry.evidenceDigest).toBe(recovered.evidenceDigest);
      const recoveredRead = await store.read({ tenantId, runId: failedRun });
      expect(recoveredRead?.evidenceDigest).toBe(recovered.evidenceDigest);
      expect(await store.read({ tenantId: other, runId: failedRun })).toBeUndefined();
      const recoveredResults = await fixture.postgres.admin.query(
        `SELECT case_id FROM ${fixture.table('eval_results')} WHERE tenant_id=$1 AND run_id=$2 ORDER BY case_id`,
        [tenantId, failedRun],
      );
      expect(recoveredResults.rows).toEqual([{ case_id: item.id }]);
      const terminalBeforeTenantRead = await fixture.postgres.admin.query(
        `SELECT status,lease_epoch,outcome,evidence_digest,completed_at FROM ${fixture.table('eval_runs')} WHERE tenant_id=$1 AND run_id=$2`,
        [tenantId, failedRun],
      );
      await store.read({ tenantId: other, runId: failedRun });
      const terminalAfterTenantRead = await fixture.postgres.admin.query(
        `SELECT status,lease_epoch,outcome,evidence_digest,completed_at FROM ${fixture.table('eval_runs')} WHERE tenant_id=$1 AND run_id=$2`,
        [tenantId, failedRun],
      );
      expect(terminalAfterTenantRead.rows).toEqual(terminalBeforeTenantRead.rows);
      const storedResults = await fixture.postgres.admin.query(
        `SELECT result FROM ${fixture.table('eval_results')} WHERE tenant_id=$1 AND run_id=$2`,
        [tenantId, runId],
      );
      expect(storedResults.rowCount).toBe(1);
      expect(JSON.stringify(storedResults.rows)).not.toContain(item.headContent);
      const rows = await fixture.postgres.admin.query(
        `SELECT outcome, configuration, runtime_provenance FROM ${fixture.table('eval_runs')} WHERE tenant_id=$1 AND run_id=$2`,
        [tenantId, runId],
      );
      expect(JSON.stringify(rows.rows)).not.toContain(item.headContent);
      expect(JSON.stringify(rows.rows)).not.toContain('publication');
    } finally {
      await fixture.close();
    }
  }, 125000);
});
