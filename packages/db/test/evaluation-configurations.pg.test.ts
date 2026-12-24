import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  evaluationDocumentDigest,
  openEvaluationStore,
  type EvaluationBeginRequest,
  type EvaluationCaseProvenance,
  type EvaluationCaseResult,
  type EvaluationConfiguration,
  type EvaluationCorpusProvenance,
  type EvaluationOutcome,
} from '../src/evaluation-store.js';
import { startEvaluationFixture } from './support/evaluation-fixture.js';

const cleanCase: EvaluationCaseProvenance = {
  id: 'clean-case',
  caseDigest: 'a'.repeat(64),
  baseDigest: 'b'.repeat(64),
  headDigest: 'c'.repeat(64),
  diffDigest: 'd'.repeat(64),
  expectedFindings: 0,
};
const corpusProvenance: EvaluationCorpusProvenance = {
  id: 'configuration-fixture',
  revision: 'synthetic-v1',
  format: 'companion-v1+exact-matchers/v1',
  manifestDigest: 'e'.repeat(64),
  cases: [cleanCase],
};
const cleanResult: EvaluationCaseResult = {
  caseId: cleanCase.id,
  caseDigest: cleanCase.caseDigest,
  headDigest: cleanCase.headDigest,
  resultDigest: 'f'.repeat(64),
  status: 'completed',
  truePositives: 0,
  falsePositives: 0,
  falseNegatives: 0,
  blockingTruePositives: 0,
  blockingFalsePositives: 0,
  expectedFindings: 0,
  actualFindings: 0,
  clean: true,
  falseBlock: false,
  inlineComments: 0,
  elapsedMs: 10,
  inputTokens: 0,
  outputTokens: 0,
};
const outcome: EvaluationOutcome = {
  status: 'completed',
  metrics: {
    truePositives: 0,
    falsePositives: 0,
    falseNegatives: 0,
    precision: null,
    recall: null,
    blockingTruePositives: 0,
    blockingFalsePositives: 0,
    blockingPrecision: null,
    cleanCases: 1,
    falseBlocks: 0,
    falseBlockRate: 0,
    inlineCommentsPerPr: 0,
    meanLatencyMs: 10,
    inputTokens: 0,
    outputTokens: 0,
    cost: null,
    costStatus: 'not_measured',
  },
};

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
describe.skipIf(!enabled)('evaluation configuration identity in PostgreSQL', () => {
  let fixture: Awaited<ReturnType<typeof startEvaluationFixture>>;

  beforeAll(async () => {
    fixture = await startEvaluationFixture();
  }, 30000);

  afterAll(async () => {
    await fixture?.close();
  });

  it('returns a retained mock configuration after upgrading existing evidence', async () => {
    const tenantId = await fixture.seedTenant();
    const store = openEvaluationStore(fixture.database);
    const configuration: EvaluationConfiguration = {
      mode: 'mock-default-v1',
      agent: 'mock-reviewer',
      agentVersion: '1.0.0',
      model: 'ctr-mock/heuristic-v1',
      preset: 'default',
      perCaseTimeoutMs: 1000,
      totalTimeoutMs: 1000,
    };
    const request: EvaluationBeginRequest = {
      tenantId,
      runId: randomUUID(),
      corpusDigest: evaluationDocumentDigest(corpusProvenance),
      corpusProvenance,
      configuration,
      configurationDigest: evaluationDocumentDigest(configuration),
      runtimeProvenance: {
        runnerVersion: 'ctr-eval/mock-default-v1',
        nodeVersion: process.version,
        executableDigest: '0'.repeat(64),
      },
      leaseMs: 30000,
    };
    const owner = await fixture.postgres.worker.connect();
    const sql = (name: string) =>
      readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8');
    try {
      await owner.query('BEGIN');
      await owner.query("SELECT set_config('search_path', $1, true)", [`"${fixture.schema}"`]);
      await owner.query(sql('0051_evaluation_configuration_references.down.sql'));
      await owner.query('COMMIT');
      expect(await store.begin(request)).toEqual({ kind: 'claimed', epoch: '1' });
      await store.finish({
        tenantId,
        runId: request.runId,
        epoch: '1',
        outcome,
        results: [cleanResult],
      });
      await owner.query('BEGIN');
      await owner.query("SELECT set_config('search_path', $1, true)", [`"${fixture.schema}"`]);
      await owner.query(sql('0051_evaluation_configuration_references.sql'));
      await owner.query('COMMIT');
      expect(await store.read({ tenantId, runId: request.runId })).toMatchObject({ configuration });
      expect(
        await store.baseline(
          tenantId,
          request.runId,
          request.corpusDigest,
          request.configurationDigest,
        ),
      ).toMatchObject({ configuration });
    } finally {
      await owner.query('ROLLBACK');
      owner.release();
    }
  });

  it('stores distinct versioned references and isolates their pinned baselines', async () => {
    const store = openEvaluationStore(fixture.database);
    const tenantId = await fixture.seedTenant();
    const otherTenant = await fixture.seedTenant();
    const configuration: EvaluationConfiguration = {
      mode: 'recorded-reference-v1',
      agent: 'synthetic-agent-a',
      agentVersion: '1.0.0',
      preset: 'careful',
      presetVersion: '2',
      model: 'synthetic/model-a',
      modelVersion: '2026.1',
      perCaseTimeoutMs: 1000,
      totalTimeoutMs: 2000,
    };
    const other = {
      ...configuration,
      agent: 'synthetic-agent-b',
      agentVersion: '2.0.0',
      preset: 'fast',
      presetVersion: '3',
      model: 'synthetic/model-b',
      modelVersion: '2026.2',
    };
    const request: EvaluationBeginRequest = {
      tenantId,
      runId: randomUUID(),
      corpusDigest: evaluationDocumentDigest(corpusProvenance),
      corpusProvenance,
      configuration,
      configurationDigest: evaluationDocumentDigest(configuration),
      runtimeProvenance: {
        runnerVersion: 'ctr-eval/recorded-reference-v1',
        nodeVersion: process.version,
        executableDigest: '0'.repeat(64),
      },
      leaseMs: 30000,
    };
    const alternate: EvaluationBeginRequest = {
      ...request,
      runId: randomUUID(),
      configuration: other,
      configurationDigest: evaluationDocumentDigest(other),
    };
    const complete = async (r: EvaluationBeginRequest) => {
      expect(await store.begin(r)).toEqual({ kind: 'claimed', epoch: '1' });
      return store.finish({
        tenantId: r.tenantId,
        runId: r.runId,
        epoch: '1',
        outcome,
        results: [cleanResult],
      });
    };
    const a = await complete(request);
    const b = await complete(alternate);
    expect(a.runtimeProvenance.runnerVersion).toBe('ctr-eval/recorded-reference-v1');
    expect(a.configuration).toEqual(configuration);
    expect(b.configuration).toEqual(other);
    expect(await store.read({ tenantId, runId: a.runId })).toMatchObject({ configuration });
    expect(await store.read({ tenantId: otherTenant, runId: a.runId })).toBeUndefined();
    expect(b.configurationDigest).toBe(alternate.configurationDigest);
    const pin = await complete({
      ...alternate,
      runId: randomUUID(),
      baselineRunId: alternate.runId,
    });
    expect(pin.baselineRunId).toBe(alternate.runId);
    await expect(
      store.begin({ ...alternate, runId: randomUUID(), baselineRunId: request.runId }),
    ).rejects.toMatchObject({ reason: 'invalid_baseline' });
    await expect(
      store.baseline(otherTenant, request.runId, request.corpusDigest, request.configurationDigest),
    ).rejects.toMatchObject({ reason: 'invalid_baseline' });
    await expect(
      store.begin({
        ...request,
        runId: randomUUID(),
        runtimeProvenance: {
          ...request.runtimeProvenance,
          runnerVersion: 'ctr-eval/mock-default-v1',
        },
      }),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    const malformed = { ...configuration, modelVersion: '' };
    await expect(
      store.begin({
        ...request,
        runId: randomUUID(),
        configuration: malformed,
        configurationDigest: evaluationDocumentDigest(malformed),
      }),
    ).rejects.toMatchObject({ reason: 'invalid_input' });
    const stored = await fixture.database.transaction(tenantId, (q) =>
      q.query('SELECT configuration FROM eval_runs WHERE tenant_id=$1 AND run_id IN ($2,$3)', [
        tenantId,
        request.runId,
        alternate.runId,
      ]),
    );
    expect(stored.rows).toEqual(
      expect.arrayContaining([{ configuration }, { configuration: other }]),
    );
    const owner = await fixture.postgres.worker.connect();
    try {
      await owner.query('BEGIN');
      await owner.query(
        "SELECT set_config('search_path', $1, true), set_config('app.tenant_id', $2, true)",
        [`"${fixture.schema}"`, tenantId],
      );
      await expect(
        owner.query('UPDATE eval_runs SET configuration=$3 WHERE tenant_id=$1 AND run_id=$2', [
          tenantId,
          request.runId,
          other,
        ]),
      ).rejects.toMatchObject({ code: '23514' });
      await owner.query('ROLLBACK');
      await owner.query('BEGIN');
      await owner.query(
        "SELECT set_config('search_path', $1, true), set_config('app.tenant_id', $2, true)",
        [`"${fixture.schema}"`, tenantId],
      );
      // A forged shared digest cannot pin different actual references, even via SQL.
      await expect(
        owner.query(
          `INSERT INTO eval_runs (tenant_id, run_id, corpus_digest, configuration_digest, configuration,
          runtime_provenance, baseline_run_id, lease_until)
         VALUES ($1,$2,$3,$4,$5,$6,$7,clock_timestamp()+interval '30 seconds')`,
          [
            tenantId,
            randomUUID(),
            request.corpusDigest,
            request.configurationDigest,
            other,
            request.runtimeProvenance,
            request.runId,
          ],
        ),
      ).rejects.toMatchObject({
        code: '23514',
        message: 'evaluation baseline configuration mismatch',
      });
      await owner.query('ROLLBACK');
      // A standalone run can carry a forged digest when inserted directly; baseline
      // lookup must verify its JSON even without a pinned child run.
      const forgedRunId = randomUUID();
      await owner.query('BEGIN');
      await owner.query(
        "SELECT set_config('search_path', $1, true), set_config('app.tenant_id', $2, true)",
        [`"${fixture.schema}"`, tenantId],
      );
      await owner.query(
        `INSERT INTO eval_runs (tenant_id, run_id, corpus_digest, configuration_digest, configuration,
          runtime_provenance, lease_until)
         VALUES ($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '30 seconds')`,
        [
          tenantId,
          forgedRunId,
          request.corpusDigest,
          request.configurationDigest,
          other,
          request.runtimeProvenance,
        ],
      );
      await owner.query('COMMIT');
      await store.finish({
        tenantId,
        runId: forgedRunId,
        epoch: '1',
        outcome,
        results: [cleanResult],
      });
      await expect(
        store.baseline(tenantId, forgedRunId, request.corpusDigest, request.configurationDigest),
      ).rejects.toMatchObject({ reason: 'invalid_baseline' });
      await owner.query('BEGIN');
      await owner.query("SELECT set_config('search_path', $1, true)", [`"${fixture.schema}"`]);
      const down = readFileSync(
        new URL('../migrations/0051_evaluation_configuration_references.down.sql', import.meta.url),
        'utf8',
      );
      await expect(owner.query(down)).rejects.toMatchObject({ code: '55000' });
      await owner.query('ROLLBACK');
    } finally {
      await owner.query('ROLLBACK');
      owner.release();
    }
  });

  it('persists both valid configurations and requires an exact configuration for replay and baselines', async () => {
    const store = openEvaluationStore(fixture.database);
    const tenantId = await fixture.seedTenant();
    const configuration: EvaluationConfiguration = {
      mode: 'mock-default-v1',
      agent: 'mock-reviewer',
      agentVersion: '1.0.0',
      model: 'ctr-mock/heuristic-v1',
      preset: 'default',
      perCaseTimeoutMs: 1000,
      totalTimeoutMs: 1000,
    };
    const original: EvaluationBeginRequest = {
      tenantId,
      runId: randomUUID(),
      corpusDigest: evaluationDocumentDigest(corpusProvenance),
      corpusProvenance,
      configuration,
      configurationDigest: evaluationDocumentDigest(configuration),
      runtimeProvenance: {
        runnerVersion: 'ctr-eval/mock-default-v1',
        nodeVersion: process.version,
        executableDigest: '0'.repeat(64),
      },
      leaseMs: 30000,
    };
    // Keep the tenant, corpus and runtime identical so only configuration can distinguish them.
    const longerTimeout = { ...configuration, totalTimeoutMs: 2000 };
    const alternate: EvaluationBeginRequest = {
      ...original,
      runId: randomUUID(),
      configuration: longerTimeout,
      configurationDigest: evaluationDocumentDigest(longerTimeout),
    };

    async function complete(request: EvaluationBeginRequest) {
      expect(await store.begin(request)).toEqual({ kind: 'claimed', epoch: '1' });
      return store.finish({
        tenantId,
        runId: request.runId,
        epoch: '1',
        outcome,
        results: [cleanResult],
      });
    }

    const originalReceipt = await complete(original);
    // Bypass the store to model a caller that reuses a digest for different JSON.
    // The database must independently protect a regression baseline's identity.
    const client = await fixture.postgres.worker.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('search_path', $1, true), set_config('app.tenant_id', $2, true)",
        [`"${fixture.schema}"`, tenantId],
      );
      await expect(
        client.query(
          `INSERT INTO eval_runs
           (tenant_id, run_id, corpus_digest, configuration_digest, configuration,
            runtime_provenance, baseline_run_id, lease_until)
         VALUES ($1,$2,$3,$4,$5,$6,$7,clock_timestamp()+interval '30 seconds')`,
          [
            tenantId,
            randomUUID(),
            original.corpusDigest,
            original.configurationDigest,
            longerTimeout,
            original.runtimeProvenance,
            original.runId,
          ],
        ),
      ).rejects.toMatchObject({
        code: '23514',
        message: 'evaluation baseline configuration mismatch',
      });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    await expect(store.begin({ ...alternate, runId: original.runId })).rejects.toMatchObject({
      reason: 'conflict',
    });
    await expect(
      store.baseline(
        tenantId,
        original.runId,
        original.corpusDigest,
        alternate.configurationDigest,
      ),
    ).rejects.toMatchObject({ reason: 'invalid_baseline' });
    await expect(
      store.begin({ ...alternate, baselineRunId: original.runId }),
    ).rejects.toMatchObject({
      reason: 'invalid_baseline',
    });
    // The rejected pin leaves the alternate run ID available for its own configuration.
    const alternateReceipt = await complete(alternate);

    expect(await store.begin(original)).toEqual({
      kind: 'replayed',
      receipt: { ...originalReceipt, replayed: true },
    });
    expect(
      await store.baseline(
        tenantId,
        alternate.runId,
        alternate.corpusDigest,
        alternate.configurationDigest,
      ),
    ).toEqual({ ...alternateReceipt, replayed: true });

    const pinned = await complete({
      ...original,
      runId: randomUUID(),
      baselineRunId: original.runId,
    });
    expect(await store.read({ tenantId, runId: pinned.runId })).toMatchObject({
      baselineRunId: original.runId,
      configurationDigest: original.configurationDigest,
      outcome,
      results: [cleanResult],
    });

    const stored = await fixture.database.transaction(tenantId, (queries) =>
      queries.query<{
        run_id: string;
        configuration: EvaluationConfiguration;
        configuration_digest: string;
      }>(
        'SELECT run_id, configuration, configuration_digest FROM eval_runs WHERE tenant_id=$1 AND run_id IN ($2,$3)',
        [tenantId, original.runId, alternate.runId],
      ),
    );
    expect(stored.rows).toHaveLength(2);
    expect(stored.rows).toEqual(
      expect.arrayContaining([
        {
          run_id: original.runId,
          configuration: original.configuration,
          configuration_digest: original.configurationDigest,
        },
        {
          run_id: alternate.runId,
          configuration: alternate.configuration,
          configuration_digest: alternate.configurationDigest,
        },
      ]),
    );

    // Rollback removes only the new guard. A mismatched retained pin must make
    // re-upgrade fail closed, including when no tenant is selected by the owner.
    const down = readFileSync(
      new URL('../migrations/0050_evaluation_baseline_identity.down.sql', import.meta.url),
      'utf8',
    );
    const up = readFileSync(
      new URL('../migrations/0050_evaluation_baseline_identity.sql', import.meta.url),
      'utf8',
    );
    const owner = await fixture.postgres.worker.connect();
    try {
      await owner.query('BEGIN');
      await owner.query(
        "SELECT set_config('search_path', $1, true), set_config('app.tenant_id', $2, true)",
        [`"${fixture.schema}"`, tenantId],
      );
      await owner.query(down);
      await owner.query(
        `INSERT INTO eval_runs
        (tenant_id, run_id, corpus_digest, configuration_digest, configuration, runtime_provenance, baseline_run_id, lease_until)
        VALUES ($1,$2,$3,$4,$5,$6,$7,clock_timestamp()+interval '30 seconds')`,
        [
          tenantId,
          randomUUID(),
          original.corpusDigest,
          original.configurationDigest,
          longerTimeout,
          original.runtimeProvenance,
          original.runId,
        ],
      );
      await owner.query('COMMIT');
      await owner.query('BEGIN');
      await owner.query("SELECT set_config('search_path', $1, true)", [`"${fixture.schema}"`]);
      await expect(owner.query(up)).rejects.toMatchObject({
        code: '55000',
        message: 'retained evaluation baseline configuration mismatch prevents upgrade',
      });
      await owner.query('ROLLBACK');
      const rls = await owner.query(
        'SELECT relforcerowsecurity FROM pg_class WHERE oid=$1::regclass',
        [`"${fixture.schema}".eval_runs`],
      );
      expect(rls.rows[0].relforcerowsecurity).toBe(true);
    } finally {
      await owner.query('ROLLBACK');
      owner.release();
    }
  });
});
