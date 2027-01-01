import process from 'node:process';
import { startReviewExecutionFixture } from '../../../packages/db/test/support/review-execution-fixture.ts';
import { createAgentManifestRegistry } from '../../../packages/db/src/agent-manifest-registry.ts';
import { createMockAgentBinding } from '../../../packages/db/src/mock-agent-binding.ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { observedManifest } from './support/observed-manifest.mjs';
import { prepareReview } from '../src/activities.ts';
import { createMockReviewExecutor, readMockWorkerConfiguration } from '../src/mock-execution.ts';

const stages = vi.hoisted(() => ({ fixed: vi.fn(), observed: vi.fn() }));

vi.mock('@ctr/review', async (importOriginal) => ({
  ...(await importOriginal()),
  executeMockStage: stages.fixed,
  executeObservedMockStage: stages.observed,
}));

const enabled =
  process.env['CTR_FIXTURE_TESTS'] === '1' || process.env['DB_TESTS_REQUIRED'] === '1';
const firstMarker = 'first-stage-passing-publication';

function firstStagePassingResult(headSha) {
  return {
    executionStatus: 'completed',
    decision: 'non_blocking',
    headSha,
    evidence: {
      model: 'ctr-mock/heuristic-v1',
      result: { marker: 'first-stage-result' },
      publication: { marker: firstMarker, dryRun: true, headSha, writes: [] },
    },
  };
}

function failedObservedResult(headSha) {
  return {
    executionStatus: 'failed',
    decision: 'incomplete',
    headSha,
    evidence: { model: 'ctr-mock/heuristic-v1', reason: 'execution_failed' },
  };
}

afterEach(() => {
  stages.fixed.mockReset();
  stages.observed.mockReset();
});

describe.skipIf(!enabled)('durable observed second-stage failure replay', () => {
  it('persists incomplete, hides first-stage output, and does not rerun either stage', async () => {
    const fixture = await startReviewExecutionFixture();
    try {
      const seed = await fixture.seed([
        { path: 'src/unsafe.ts', content: 'export const run = (input: string) => eval(input);\n' },
      ]);
      const registry = createAgentManifestRegistry(fixture.postgres.admin, {
        schema: fixture.schema,
        registrar: 'owned-second-stage-replay-test',
      });
      const registered = await registry.register(observedManifest);
      const binding = createMockAgentBinding(registry, {
        id: registered.id,
        checksum: registered.checksum,
      });
      const configuration = readMockWorkerConfiguration({
        CTR_REVIEW_EXECUTION_MODE: 'mock',
        CTR_MOCK_TENANT_DATABASE_URL: fixture.serviceConnectionString,
        CTR_MOCK_TENANT_ID: seed.tenantId,
        CTR_MOCK_DATABASE_SCHEMA: fixture.schema,
      });
      const prepared = await prepareReview({
        tenantId: seed.tenantId,
        repository: seed.expectedRepository,
        pullRequestNumber: seed.expectedPullRequestNumber,
        headSha: seed.expectedHeadSha,
        persistedRunId: seed.runId,
      });
      const events = [];
      const measurements = {
        beginExecution() {
          events.push({ type: 'begin' });
          return { finish: (outcome) => events.push({ type: 'finish', outcome }) };
        },
      };
      stages.fixed.mockImplementation(async (input) => firstStagePassingResult(input.headSha));
      stages.observed.mockImplementation(async (input) => failedObservedResult(input.headSha));

      const makeExecutor = () =>
        createMockReviewExecutor(
          configuration,
          fixture.database,
          undefined,
          binding,
          undefined,
          measurements,
        );
      const first = await makeExecutor().execute(prepared);
      expect(first.status).toBe('failed');
      expect(first.decision).toBe('incomplete');
      expect(first.replayed).toBe(false);
      expect(stages.fixed).toHaveBeenCalledTimes(1);
      expect(stages.observed).toHaveBeenCalledTimes(1);
      expect(events).toEqual([{ type: 'begin' }, { type: 'finish', outcome: 'failed' }]);

      const saved = (
        await fixture.postgres.admin.query(
          `SELECT status,decision FROM ${fixture.table('review_runs')} WHERE id=$1`,
          [seed.runId],
        )
      ).rows[0];
      expect(saved).toEqual({ status: 'failed', decision: 'incomplete' });
      const persisted = (
        await fixture.postgres.admin.query(
          `SELECT outcome,evidence_digest FROM ${fixture.table('review_execution_evidence')} WHERE review_run_id=$1`,
          [seed.runId],
        )
      ).rows[0];
      expect(persisted.outcome).toEqual({
        status: 'failed',
        decision: 'incomplete',
        result: null,
        publication: null,
        observations: [],
        reason: 'execution_failed',
      });
      expect(JSON.stringify(persisted)).not.toContain(firstMarker);
      expect(
        (
          await fixture.postgres.admin.query(
            `SELECT count(*)::int AS findings FROM ${fixture.table('findings')} WHERE review_run_id=$1`,
            [seed.runId],
          )
        ).rows[0].findings,
      ).toBe(0);

      const replay = await makeExecutor().execute(prepared);
      expect(replay.status).toBe('failed');
      expect(replay.decision).toBe('incomplete');
      expect(replay.replayed).toBe(true);
      expect(replay.evidenceDigest).toBe(first.evidenceDigest);
      expect(stages.fixed).toHaveBeenCalledTimes(1);
      expect(stages.observed).toHaveBeenCalledTimes(1);
      expect(events).toEqual([
        { type: 'begin' },
        { type: 'finish', outcome: 'failed' },
        { type: 'begin' },
        { type: 'finish', outcome: 'replayed' },
      ]);
    } finally {
      await fixture.close();
    }
  }, 125000);
});
