import { createHash } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as DB from '@ctr/db';
import {
  evaluationDocumentDigest,
  openEvaluationStore,
  type EvaluationBeginRequest,
  type EvaluationFinishRequest,
  type EvaluationReceipt,
  type EvaluationRuntimeProvenance,
  type TenantDatabase,
} from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import {
  evaluationHeadSha,
  type LoadedEvaluationCase,
  type LoadedEvaluationCorpus,
} from '../src/corpus.js';
import { executeRecordedMatrix } from '../src/recorded-matrix-execution.js';
import type { RecordedRunRequest } from '../src/recorded-run.js';
import * as runner from '../src/recorded-run.js';

vi.mock('@ctr/db', async (original) => ({
  ...(await original<typeof DB>()),
  openEvaluationStore: vi.fn(() => store),
}));

function memoryStore() {
  const pending = new Map<string, { begin: EvaluationBeginRequest; epoch: string }>();
  const committed = new Map<string, EvaluationReceipt>();
  const key = (request: EvaluationBeginRequest | EvaluationFinishRequest) =>
    `${request.tenantId}:${request.runId}`;
  let nextEpoch = 1;
  const begin = vi.fn(async (request: EvaluationBeginRequest) => {
    const id = key(request);
    const existing = committed.get(id);
    if (existing)
      return {
        kind: 'replayed' as const,
        receipt: { ...structuredClone(existing), replayed: true },
      };
    if (pending.has(id)) return { kind: 'busy' as const };
    const epoch = String(nextEpoch++);
    pending.set(id, { begin: structuredClone(request), epoch });
    return { kind: 'claimed' as const, epoch };
  });

  function commit(request: EvaluationFinishRequest): EvaluationReceipt {
    const id = key(request);
    const claim = pending.get(id);
    if (!claim || claim.epoch !== request.epoch) throw new Error('Missing or stale claim');
    const { corpusDigest, configurationDigest, configuration, runtimeProvenance } = claim.begin;
    const outcome = structuredClone(request.outcome);
    const results = structuredClone(request.results).toSorted((a, b) =>
      a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
    );
    const receipt = {
      runId: request.runId,
      corpusDigest,
      configurationDigest,
      configuration,
      runtimeProvenance,
      baselineRunId: null,
      epoch: request.epoch,
      outcome,
      results,
      evidenceDigest: evaluationDocumentDigest({ outcome, results }),
      replayed: false,
    };
    pending.delete(id);
    committed.set(id, receipt);
    return structuredClone(receipt);
  }

  const finish = vi.fn(async (request: EvaluationFinishRequest) => commit(request));
  return { begin, finish, commit, committed, pending };
}

let store: ReturnType<typeof memoryStore>;

// Clean and blocker cases from the synthetic recorded matrix replay.
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

const tenantId = '10000000-0000-4000-8000-000000000001';
const runIds = {
  aRun1: '10000000-0000-4000-8000-000000000101',
  aRun2: '10000000-0000-4000-8000-000000000102',
  bRun1: '10000000-0000-4000-8000-000000000201',
} as const;

const runtimeProvenance: EvaluationRuntimeProvenance = {
  runnerVersion: 'ctr-eval/recorded-reference-v1',
  nodeVersion: process.version,
  executableDigest: hash('synthetic-matrix-runner'),
};

const cases: LoadedEvaluationCase[] = [
  {
    id: 'clean-case',
    caseDigest: hash('case:clean-case'),
    baseDigest: hash('base:clean-case'),
    headDigest: hash('head:clean-case'),
    diffDigest: hash('diff:clean-case'),
    repository: 'synthetic/synthetic-review-example',
    path: 'src/clean.tsx',
    headContent: 'export const ok = 1;',
    expected: [],
  },
  {
    id: 'blocker-case',
    caseDigest: hash('case:blocker-case'),
    baseDigest: hash('base:blocker-case'),
    headDigest: hash('head:blocker-case'),
    diffDigest: hash('diff:blocker-case'),
    repository: 'synthetic/synthetic-review-example',
    path: 'src/blocker.tsx',
    headContent: 'eval(input);',
    expected: [
      {
        file: 'src/blocker.tsx',
        severity: 'blocker',
        title: 'Avoid eval() on untrusted input',
        line: 1,
      },
    ],
  },
];

const corpus: LoadedEvaluationCorpus = {
  id: 'synthetic-matrix-corpus',
  revision: 'v1',
  cases,
  provenance: {
    id: 'synthetic-matrix-corpus',
    revision: 'v1',
    format: 'companion-v1+exact-matchers/v1',
    manifestDigest: hash('manifest:synthetic-matrix-corpus:v1'),
    cases: cases.map(({ id, caseDigest, baseDigest, headDigest, diffDigest, expected }) => ({
      id,
      caseDigest,
      baseDigest,
      headDigest,
      diffDigest,
      expectedFindings: expected.length,
    })),
  },
};

const corpusDigest = evaluationDocumentDigest(corpus.provenance);
const db = {} as TenantDatabase;

const standard = {
  mode: 'recorded-reference-v1',
  agent: 'reviewer-a',
  agentVersion: '1',
  preset: 'standard',
  presetVersion: '1',
  model: 'synth-model',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 10000,
} as const;
const strict = { ...standard, preset: 'strict', presetVersion: '2' };
const order = [runIds.aRun1, runIds.aRun2, runIds.bRun1];

async function buildRequest(runId: string, configuration: RecordedRunRequest['configuration']) {
  const records = await Promise.all(
    cases.map(async (item, index) => {
      // The second standard run reports a false blocker and misses the real one.
      const content = runId === runIds.aRun2 ? cases[1 - index]!.headContent : item.headContent;
      const base = await runMockReview({
        tenantId,
        repository: item.repository,
        pullRequestNumber: 1,
        headSha: evaluationHeadSha(item.headDigest),
        files: [{ path: item.path, content }],
        reviewEventPolicy: 'state_driven',
      });
      const result = {
        ...base,
        findings: base.findings.map((finding) => ({ ...finding, line: 1 })),
      };
      return {
        caseId: item.id,
        caseDigest: item.caseDigest,
        headDigest: item.headDigest,
        corpusDigest,
        configurationDigest: evaluationDocumentDigest(configuration),
        result,
        publication: composeConsolidatedReview(result),
        elapsedMs: 10,
      };
    }),
  );
  return {
    tenantId,
    runId,
    corpus,
    configuration: { ...configuration },
    runtimeProvenance,
    records,
  };
}

async function buildMatrix() {
  return {
    tenantId,
    corpus,
    expectedRuns: [
      { runId: runIds.aRun1, configurationDigest: evaluationDocumentDigest(standard) },
      { runId: runIds.aRun2, configurationDigest: evaluationDocumentDigest(standard) },
      { runId: runIds.bRun1, configurationDigest: evaluationDocumentDigest(strict) },
    ],
    requests: [
      await buildRequest(runIds.aRun1, standard),
      await buildRequest(runIds.aRun2, standard),
      await buildRequest(runIds.bRun1, strict),
    ],
  };
}

describe('executeRecordedMatrix', () => {
  let fixture: Awaited<ReturnType<typeof buildMatrix>>;
  let input: typeof fixture;
  beforeAll(async () => {
    fixture = await buildMatrix();
  });
  beforeEach(() => {
    input = structuredClone(fixture);
    store = memoryStore();
    vi.clearAllMocks();
  });

  it.each(['replay_failed', 'tenant_mismatch', 'configuration_mismatch'] as const)(
    'refuses a bad final cell before opening the store (%s)',
    async (reason) => {
      const last = input.requests[2]!;
      if (reason === 'replay_failed') last.records[1]!.headDigest = hash('wrong head');
      if (reason === 'tenant_mismatch') last.tenantId = runIds.aRun1;
      if (reason === 'configuration_mismatch')
        input.expectedRuns[2]!.configurationDigest = evaluationDocumentDigest(standard);
      await expect(executeRecordedMatrix(input, db)).rejects.toMatchObject({
        name: 'RecordedMatrixPreflightError',
        reason,
      });
      expect(openEvaluationStore).not.toHaveBeenCalled();
      expect(store.begin).not.toHaveBeenCalled();
      expect(store.finish).not.toHaveBeenCalled();
    },
  );

  it('uses owned requests in inventory order and pools distinct runs with the same pins', async () => {
    input.requests.reverse();
    const running = executeRecordedMatrix(input, db);
    expect(store.begin).toHaveBeenCalledTimes(1);
    input.requests[0]!.configuration.preset = 'changed';
    input.requests[1]!.records.length = 0;
    input.expectedRuns.reverse();
    const batch = await running;
    expect(batch.status).toBe('complete');
    expect(store.begin.mock.calls.map(([request]) => [request.tenantId, request.runId])).toEqual(
      order.map((id) => [tenantId, id]),
    );
    expect(store.finish.mock.calls.map(([request]) => request.runId)).toEqual(order);
    expect(batch.receipts.map((receipt) => receipt.runId)).toEqual(order);
    expect(batch.report?.groups).toMatchObject([
      {
        corpusDigest,
        configuration: standard,
        configurationDigests: [evaluationDocumentDigest(standard)],
        completedRuns: 2,
        completedCases: 4,
        incompleteRuns: [],
        metrics: {
          truePositives: 1,
          falsePositives: 1,
          falseNegatives: 1,
          precision: 0.5,
          recall: 0.5,
          blockingPrecision: 0.5,
          falseBlockRate: 0.5,
          inlineCommentsPerPr: 0,
        },
        timeToFirstReviewStatus: 'not_measured',
        costPerPrStatus: 'not_measured',
      },
      {
        configuration: strict,
        completedRuns: 1,
        completedCases: 2,
        metrics: { precision: 1, recall: 1 },
      },
    ]);
  });

  it('does not dispatch a pre-cancelled batch', async () => {
    const batch = await executeRecordedMatrix(input, db, AbortSignal.abort());
    expect(batch).toMatchObject({
      status: 'interrupted',
      reason: 'cancelled',
      runId: runIds.aRun1,
      receipts: [],
      report: null,
    });
    expect(openEvaluationStore).not.toHaveBeenCalled();
  });

  it('stops between cells after the first receipt has been returned', async () => {
    const controller = new AbortController();
    const run = runner.runRecordedEvaluation;
    const dispatch = vi
      .spyOn(runner, 'runRecordedEvaluation')
      .mockImplementationOnce(async (...args) => {
        const receipt = await run(...args);
        controller.abort();
        return receipt;
      });
    try {
      const batch = await executeRecordedMatrix(input, db, controller.signal);
      expect(batch).toMatchObject({
        status: 'interrupted',
        reason: 'cancelled',
        runId: runIds.aRun2,
        receipts: [{ runId: runIds.aRun1 }],
        report: null,
      });
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(store.begin).toHaveBeenCalledTimes(1);
      expect(store.finish).toHaveBeenCalledTimes(1);
    } finally {
      dispatch.mockRestore();
    }
  });

  it('forwards cancellation during a claim and retains the terminal cancellation on restart', async () => {
    const controller = new AbortController();
    const first = executeRecordedMatrix(input, db, controller.signal);
    controller.abort();
    expect(await first).toMatchObject({
      status: 'interrupted',
      reason: 'cancelled',
      runId: runIds.aRun1,
      receipts: [],
      report: null,
    });
    expect(store.begin).toHaveBeenCalledTimes(1);
    expect(store.finish.mock.calls[0]![0].outcome).toEqual({ status: 'cancelled', metrics: null });
    const restarted = await executeRecordedMatrix(input, db);
    expect(restarted.status).toBe('complete');
    expect(restarted.receipts[0]).toMatchObject({
      replayed: true,
      outcome: { status: 'cancelled', metrics: null },
    });
    expect(restarted.report?.groups[0]).toMatchObject({
      completedRuns: 1,
      completedCases: 2,
      incompleteRuns: [{ runId: runIds.aRun1, status: 'cancelled' }],
      metrics: { truePositives: 0, falsePositives: 1, falseNegatives: 1 },
    });
    expect(store.finish).toHaveBeenCalledTimes(3);
  });

  it('keeps an incomplete replay visible even when its group has no completed runs', async () => {
    await executeRecordedMatrix(input, db);
    const key = `${tenantId}:${runIds.bRun1}`;
    const terminal = store.committed.get(key)!;
    const outcome = { status: 'incomplete' as const, metrics: null };
    store.committed.set(key, {
      ...terminal,
      outcome,
      evidenceDigest: evaluationDocumentDigest({ outcome, results: terminal.results }),
    });

    const batch = await executeRecordedMatrix(input, db);
    expect(batch.status).toBe('complete');
    expect(batch.receipts[2]).toMatchObject({ replayed: true, outcome });
    expect(batch.report?.groups[1]).toMatchObject({
      completedRuns: 0,
      completedCases: 0,
      incompleteRuns: [{ runId: runIds.bRun1, status: 'incomplete' }],
      metrics: null,
    });
    expect(store.finish).toHaveBeenCalledTimes(3);
  });

  it('stops on a lost commit response and replays both committed runs on restart', async () => {
    store.finish.mockImplementation(async (request) => {
      const receipt = store.commit(request);
      if (request.runId === runIds.aRun2) throw new Error('unconfirmed commit');
      return receipt;
    });
    const first = await executeRecordedMatrix(input, db);
    expect(first).toMatchObject({
      status: 'interrupted',
      reason: 'unavailable',
      runId: runIds.aRun2,
      receipts: [{ runId: runIds.aRun1 }],
      report: null,
    });
    expect(store.begin).toHaveBeenCalledTimes(2);
    expect(store.committed.size).toBe(2);
    const restarted = await executeRecordedMatrix(input, db);
    expect(restarted.status).toBe('complete');
    expect(restarted.receipts.map((r) => r.replayed)).toEqual([true, true, false]);
    expect(restarted.report?.groups[0]).toMatchObject({ completedRuns: 2, completedCases: 4 });
    const repeated = await executeRecordedMatrix(input, db);
    expect(repeated.report).toEqual(restarted.report);
    expect(store.finish.mock.calls.map(([request]) => request.runId)).toEqual(order);
    expect(store.pending.size).toBe(0);
  });

  it('stops a concurrent invocation at the busy cell without a second finish', async () => {
    const [first, second] = await Promise.all([
      executeRecordedMatrix(input, db),
      executeRecordedMatrix(input, db),
    ]);
    expect(first.status).toBe('complete');
    expect(second).toMatchObject({
      status: 'interrupted',
      reason: 'busy',
      runId: runIds.aRun1,
      receipts: [],
      report: null,
    });
    expect(store.begin).toHaveBeenCalledTimes(4);
    expect(store.finish).toHaveBeenCalledTimes(3);
  });

  it.each([
    'run',
    'corpus',
    'configuration',
    'runtime',
    'baseline',
    'case',
    'recording',
    'evidence',
  ] as const)('excludes an invalid %s binding and stops before the next cell', async (field) => {
    store.finish.mockImplementationOnce(async (request) => {
      const receipt = store.commit(request);
      switch (field) {
        case 'run':
          return { ...receipt, runId: runIds.aRun2 };
        case 'corpus':
          return { ...receipt, corpusDigest: hash('another corpus') };
        case 'configuration':
          return { ...receipt, configuration: strict };
        case 'runtime':
          return {
            ...receipt,
            runtimeProvenance: { ...runtimeProvenance, executableDigest: hash('other') },
          };
        case 'baseline':
          return { ...receipt, baselineRunId: runIds.aRun2 };
        case 'case':
        case 'recording': {
          const results = receipt.results.map((r) => {
            if (field === 'case') return { ...r, headDigest: hash('other head') };
            // Same corpus and configuration, different recording for this case.
            const { result, publication } = input.requests[1]!.records.find(
              (record) => record.caseId === r.caseId,
            )!;
            return { ...r, resultDigest: evaluationDocumentDigest({ result, publication }) };
          });
          return {
            ...receipt,
            results,
            evidenceDigest: evaluationDocumentDigest({ outcome: receipt.outcome, results }),
          };
        }
        case 'evidence':
          return { ...receipt, evidenceDigest: hash('wrong evidence') };
      }
    });
    const batch = await executeRecordedMatrix(input, db);
    expect(batch).toMatchObject({
      status: 'interrupted',
      reason: 'invalid_receipt',
      runId: runIds.aRun1,
      receipts: [],
      report: null,
    });
    expect(store.begin).toHaveBeenCalledTimes(1);
    expect(store.finish).toHaveBeenCalledTimes(1);
  });
});
