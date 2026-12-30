import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as DB from '@ctr/db';
import {
  EvaluationStoreError,
  evaluationDocumentDigest,
  type EvaluationBeginRequest,
  type EvaluationFinishRequest,
  type EvaluationReceipt,
  type TenantDatabase,
} from '@ctr/db';
import { composeConsolidatedReview, runMockReview } from '@ctr/review';
import { evaluationHeadSha, type LoadedEvaluationCorpus } from '../src/corpus.js';
import { runRecordedEvaluation } from '../src/recorded-run.js';

const memory = vi.hoisted(() => {
  const claims = new Map<string, { begin: EvaluationBeginRequest; epoch: string }>();
  const terminal = new Map<string, EvaluationReceipt>();
  let epoch = 1;
  const key = (tenantId: string, runId: string) => `${tenantId}:${runId}`;
  const begin = vi.fn(async (request: EvaluationBeginRequest) => {
    const id = key(request.tenantId, request.runId);
    const prior = terminal.get(id);
    if (prior) return { kind: 'replayed' as const, receipt: { ...prior, replayed: true } };
    const claim = claims.get(id);
    if (claim) return { kind: 'busy' as const };
    const current = String(epoch++);
    claims.set(id, { begin: structuredClone(request), epoch: current });
    return { kind: 'claimed' as const, epoch: current };
  });
  const finish = vi.fn(
    async (request: EvaluationFinishRequest, _signal?: AbortSignal): Promise<EvaluationReceipt> => {
      const id = key(request.tenantId, request.runId);
      const prior = terminal.get(id);
      if (prior) {
        if (
          prior.evidenceDigest !==
          evaluationDocumentDigest({
            outcome: request.outcome,
            results: [...request.results].sort((a, b) => a.caseId.localeCompare(b.caseId)),
          })
        )
          throw new EvaluationStoreError('conflict');
        return { ...prior, replayed: true };
      }
      const claim = claims.get(id);
      if (!claim || claim.epoch !== request.epoch) throw new EvaluationStoreError('stale_lease');
      const results = [...structuredClone(request.results)].sort((a, b) =>
        a.caseId.localeCompare(b.caseId),
      );
      const receipt: EvaluationReceipt = {
        runId: request.runId,
        corpusDigest: claim.begin.corpusDigest,
        configurationDigest: claim.begin.configurationDigest,
        configuration: claim.begin.configuration,
        runtimeProvenance: claim.begin.runtimeProvenance,
        baselineRunId: null,
        epoch: request.epoch,
        outcome: structuredClone(request.outcome),
        results,
        evidenceDigest: evaluationDocumentDigest({ outcome: request.outcome, results }),
        replayed: false,
      };
      terminal.set(id, receipt);
      claims.delete(id);
      return receipt;
    },
  );
  const reset = () => {
    claims.clear();
    terminal.clear();
    epoch = 1;
    begin.mockClear();
    finish.mockClear();
  };
  const reclaim = () => claims.clear();
  return { begin, finish, reset, reclaim };
});

vi.mock('@ctr/db', async (original) => ({
  ...(await original<typeof DB>()),
  openEvaluationStore: () => ({ begin: memory.begin, finish: memory.finish }),
}));

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const tenantId = '10000000-0000-4000-8000-000000000001';
const runId = '10000000-0000-4000-8000-000000000002';
const item = {
  id: 'clean',
  caseDigest: hash('case'),
  baseDigest: hash('base'),
  headDigest: hash('head'),
  diffDigest: hash('diff'),
  repository: 'synthetic/synthetic-review-example' as const,
  path: 'src/clean.ts',
  headContent: 'export const clean = 1;',
  expected: [],
};
const corpus: LoadedEvaluationCorpus = {
  id: 'interruption-corpus',
  revision: 'v1',
  cases: [item],
  provenance: {
    id: 'interruption-corpus',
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
  executableDigest: hash('synthetic-runner'),
};
const database = {} as TenantDatabase;

async function makeRequest() {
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
    elapsedMs: 12,
  };
  return { tenantId, runId, corpus, configuration, runtimeProvenance, records: [record] };
}

describe('recorded finish interruption', () => {
  beforeEach(() => memory.reset());

  it('stores cancelled not_run rows when completion is rejected before acceptance', async () => {
    const request = await makeRequest();
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    memory.finish.mockImplementationOnce(async (_finish, signal) => {
      controller.abort();
      expect(signal?.aborted).toBe(true);
      throw Error('completion rolled back');
    });
    await expect(runRecordedEvaluation(request, database, controller.signal)).rejects.toMatchObject(
      { reason: 'cancelled' },
    );
    const cleanup = memory.finish.mock.calls[1]![0];
    const cleanupSignal = memory.finish.mock.calls[1]![1];
    expect(cleanupSignal?.aborted).toBe(false);
    expect(cleanupSignal).not.toBe(memory.finish.mock.calls[0]![1]);
    expect(timeout).toHaveBeenCalledWith(5000);
    expect(cleanup.outcome).toEqual({ status: 'cancelled', metrics: null });
    expect(cleanup.results).toMatchObject([
      { caseId: 'clean', status: 'not_run', resultDigest: null, elapsedMs: 0 },
    ]);
    const retry = await runRecordedEvaluation(request, database);
    expect(retry.outcome.status).toBe('cancelled');
    expect(retry.results[0]?.status).toBe('not_run');
    timeout.mockRestore();
  });

  it('keeps a committed completed receipt authoritative after cancellation loses the response', async () => {
    const request = await makeRequest();
    const controller = new AbortController();
    const accept = memory.finish.getMockImplementation()!;
    memory.finish.mockImplementationOnce(async (finish) => {
      await accept(finish);
      controller.abort();
      throw Error('committed response was lost');
    });
    await expect(runRecordedEvaluation(request, database, controller.signal)).rejects.toMatchObject(
      { reason: 'conflict' },
    );
    expect(memory.finish).toHaveBeenCalledTimes(2);
    expect(memory.finish.mock.calls[1]![1]).toBeInstanceOf(AbortSignal);
    const retry = await runRecordedEvaluation(request, database);
    expect(retry.outcome.status).toBe('completed');
    expect(retry.replayed).toBe(true);
    expect(retry.results[0]?.status).toBe('completed');
    expect(retry.evidenceDigest).toBe(
      evaluationDocumentDigest({ outcome: retry.outcome, results: retry.results }),
    );
  });

  it('reports a stale cleanup epoch and reenters under a newer epoch', async () => {
    const request = await makeRequest();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    memory.finish.mockImplementationOnce(async () => {
      clock.mockReturnValue(10000);
      throw Error('response unavailable');
    });
    memory.finish.mockImplementationOnce(async () => {
      memory.reclaim();
      throw new EvaluationStoreError('stale_lease');
    });
    try {
      await expect(runRecordedEvaluation(request, database)).rejects.toMatchObject({
        reason: 'stale_lease',
      });
      expect(memory.finish.mock.calls[1]![0].epoch).toBe('1');
      expect(memory.finish.mock.calls[1]![0].outcome).toEqual({
        status: 'timed_out',
        metrics: null,
      });
      clock.mockRestore();
      const receipt = await runRecordedEvaluation(request, database);
      expect(receipt.outcome.status).toBe('completed');
      expect(receipt.epoch).toBe('2');
      expect(receipt.results[0]?.resultDigest).toBeTruthy();
    } finally {
      clock.mockRestore();
    }
  });
});
