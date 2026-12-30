import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as DB from '@ctr/db';
import { evaluationDocumentDigest, type TenantDatabase } from '@ctr/db';

const state = vi.hoisted(() => ({ begin: vi.fn(), finish: vi.fn(), replay: vi.fn() }));
vi.mock('@ctr/db', async (original) => ({
  ...(await original<typeof DB>()),
  openEvaluationStore: () => state,
}));
vi.mock('../src/recorded-replay.js', () => ({ replayRecordedEvaluation: state.replay }));
import { runRecordedEvaluation } from '../src/recorded-run.js';

const tenantId = '10000000-0000-4000-8000-000000000001';
const runId = '10000000-0000-4000-8000-000000000002';
const otherRunId = '10000000-0000-4000-8000-000000000003';
const config = {
  mode: 'recorded-reference-v1' as const,
  agent: 'a',
  agentVersion: '1',
  preset: 'p',
  presetVersion: '1',
  model: 'm',
  modelVersion: '1',
  perCaseTimeoutMs: 1000,
  totalTimeoutMs: 10000,
};
const provenance = {
  runnerVersion: 'ctr-eval/recorded-reference-v1' as const,
  nodeVersion: 'v24.0.0',
  executableDigest: 'a'.repeat(64),
};
const request = {
  tenantId,
  runId,
  configuration: config,
  runtimeProvenance: provenance,
  corpus: { provenance: { id: 'synthetic' } },
  records: [{ result: { tenantId, headSha: 'a'.repeat(40) }, publication: {} }],
} as unknown as Parameters<typeof runRecordedEvaluation>[0];
const db = {} as TenantDatabase;

const corpusDigest = evaluationDocumentDigest(request.corpus.provenance);
const otherCorpusDigest = evaluationDocumentDigest({ id: 'other-synthetic' });
const configurationDigest = evaluationDocumentDigest(config);

const caseA = { caseId: 'a', status: 'completed', elapsedMs: 2 };
const caseB = { caseId: 'b', status: 'completed', elapsedMs: 3 };
const completedOutcome = { status: 'completed' as const, metrics: {} };

const makeReceipt = (overrides: Record<string, unknown> = {}) => {
  const outcome = (overrides.outcome ?? completedOutcome) as { status: string; metrics: unknown };
  const results = (overrides.results ?? [caseA, caseB]) as unknown[];
  return {
    runId,
    corpusDigest,
    configurationDigest,
    configuration: config,
    runtimeProvenance: provenance,
    baselineRunId: null,
    epoch: '3',
    outcome,
    results,
    evidenceDigest: evaluationDocumentDigest({ outcome, results }),
    replayed: false,
    ...overrides,
  };
};

describe('recorded receipt consistency', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.replay.mockReturnValue({ outcome: completedOutcome, results: [caseB, caseA] });
    state.begin.mockResolvedValue({ kind: 'claimed', epoch: '3' });
    state.finish.mockResolvedValue(makeReceipt());
  });

  it.each(['fresh', 'replay'] as const)(
    'accepts canonical receipt ordering when replay results are unsorted (%s)',
    async (path) => {
      const receipt = makeReceipt({ results: [caseA, caseB], replayed: path === 'replay' });
      if (path === 'replay') state.begin.mockResolvedValueOnce({ kind: 'replayed', receipt });
      else state.finish.mockResolvedValueOnce(receipt);

      expect(await runRecordedEvaluation(request, db)).toBe(receipt);
      expect(state.finish).toHaveBeenCalledTimes(path === 'replay' ? 0 : 1);
    },
  );

  it.each(['fresh', 'replay'] as const)(
    'rejects a swapped runId on %s without rewriting results',
    async (path) => {
      const receipt = makeReceipt({ runId: otherRunId, replayed: path === 'replay' });
      if (path === 'replay') state.begin.mockResolvedValueOnce({ kind: 'replayed', receipt });
      else state.finish.mockResolvedValueOnce(receipt);

      await expect(runRecordedEvaluation(request, db)).rejects.toMatchObject({
        reason: 'conflict',
      });
      expect(state.finish).toHaveBeenCalledTimes(path === 'replay' ? 0 : 1);
    },
  );

  it.each(['fresh', 'replay'] as const)(
    'rejects another corpusDigest on %s without rewriting results',
    async (path) => {
      const receipt = makeReceipt({ corpusDigest: otherCorpusDigest, replayed: path === 'replay' });
      if (path === 'replay') state.begin.mockResolvedValueOnce({ kind: 'replayed', receipt });
      else state.finish.mockResolvedValueOnce(receipt);

      await expect(runRecordedEvaluation(request, db)).rejects.toMatchObject({
        reason: 'conflict',
      });
      expect(state.finish).toHaveBeenCalledTimes(path === 'replay' ? 0 : 1);
    },
  );

  it.each(['fresh', 'replay'] as const)(
    'rejects modified case rows under a copied evidenceDigest on %s',
    async (path) => {
      const copiedDigest = evaluationDocumentDigest({
        outcome: completedOutcome,
        results: [caseA, caseB],
      });
      const receipt = makeReceipt({
        results: [caseA, { ...caseB, elapsedMs: 99 }],
        evidenceDigest: copiedDigest,
        replayed: path === 'replay',
      });
      if (path === 'replay') state.begin.mockResolvedValueOnce({ kind: 'replayed', receipt });
      else state.finish.mockResolvedValueOnce(receipt);

      await expect(runRecordedEvaluation(request, db)).rejects.toMatchObject({
        reason: 'conflict',
      });
      expect(state.finish).toHaveBeenCalledTimes(path === 'replay' ? 0 : 1);
    },
  );

  it.each(['fresh', 'replay'] as const)(
    'rejects completed results that do not match scored evidence on %s even with a matching digest',
    async (path) => {
      const receipt = makeReceipt({
        results: [caseA, { ...caseB, elapsedMs: 42 }],
        replayed: path === 'replay',
      });
      if (path === 'replay') state.begin.mockResolvedValueOnce({ kind: 'replayed', receipt });
      else state.finish.mockResolvedValueOnce(receipt);

      await expect(runRecordedEvaluation(request, db)).rejects.toMatchObject({
        reason: 'conflict',
      });
      expect(state.finish).toHaveBeenCalledTimes(path === 'replay' ? 0 : 1);
    },
  );

  it.each(['fresh', 'replay'] as const)('rejects out-of-order case rows on %s', async (path) => {
    const canonicalDigest = evaluationDocumentDigest({
      outcome: completedOutcome,
      results: [caseA, caseB],
    });
    const receiptWithCopiedDigest = makeReceipt({
      results: [caseB, caseA],
      evidenceDigest: canonicalDigest,
      replayed: path === 'replay',
    });
    const receiptWithUnsortedDigest = makeReceipt({
      results: [caseB, caseA],
      replayed: path === 'replay',
    });
    for (const receipt of [receiptWithCopiedDigest, receiptWithUnsortedDigest]) {
      vi.clearAllMocks();
      state.replay.mockReturnValue({ outcome: completedOutcome, results: [caseB, caseA] });
      if (path === 'replay') state.begin.mockResolvedValueOnce({ kind: 'replayed', receipt });
      else {
        state.begin.mockResolvedValueOnce({ kind: 'claimed', epoch: '3' });
        state.finish.mockResolvedValueOnce(receipt);
      }
      await expect(runRecordedEvaluation(request, db)).rejects.toMatchObject({
        reason: 'conflict',
      });
      expect(state.finish).toHaveBeenCalledTimes(path === 'replay' ? 0 : 1);
    }
  });

  it('rejects duplicate caseIds in receipt results', async () => {
    const receipt = makeReceipt({ results: [caseA, caseA] });
    state.finish.mockResolvedValueOnce(receipt);

    await expect(runRecordedEvaluation(request, db)).rejects.toMatchObject({
      reason: 'conflict',
    });
    expect(state.finish).toHaveBeenCalledTimes(1);
  });

  it('rejects a stale epoch returned on fresh finish without rewriting results', async () => {
    const receipt = makeReceipt({ epoch: '2' });
    state.finish.mockResolvedValueOnce(receipt);

    await expect(runRecordedEvaluation(request, db)).rejects.toMatchObject({
      reason: 'conflict',
    });
    expect(state.finish).toHaveBeenCalledTimes(1);
  });

  it('accepts a valid terminal retry on finish with the claimed epoch', async () => {
    const receipt = makeReceipt({ epoch: '3', replayed: true });
    state.finish.mockResolvedValueOnce(receipt);

    expect(await runRecordedEvaluation(request, db)).toBe(receipt);
    expect(state.finish).toHaveBeenCalledTimes(1);
  });

  it.each(['failed', 'cancelled', 'timed_out'] as const)(
    'preserves valid stopped replay outcome %s with consistent evidence digest',
    async (status) => {
      const outcome = { status, metrics: null };
      const results = [
        { caseId: 'a', status: 'not_run', elapsedMs: 0 },
        { caseId: 'b', status: 'not_run', elapsedMs: 0 },
      ];
      const receipt = makeReceipt({ outcome, results, epoch: '9', replayed: true });
      state.begin.mockResolvedValueOnce({ kind: 'replayed', receipt });

      expect(await runRecordedEvaluation(request, db)).toBe(receipt);
      expect(state.finish).not.toHaveBeenCalled();
    },
  );

  it('rejects a stopped replay whose rows were modified under a copied digest', async () => {
    const outcome = { status: 'cancelled' as const, metrics: null };
    const results = [{ caseId: 'a', status: 'not_run', elapsedMs: 0 }];
    const receipt = makeReceipt({
      outcome,
      results: [{ caseId: 'a', status: 'not_run', elapsedMs: 5 }],
      evidenceDigest: evaluationDocumentDigest({ outcome, results }),
      replayed: true,
    });
    state.begin.mockResolvedValueOnce({ kind: 'replayed', receipt });

    await expect(runRecordedEvaluation(request, db)).rejects.toMatchObject({
      reason: 'conflict',
    });
    expect(state.finish).not.toHaveBeenCalled();
  });

  it('rejects non-canonical receipt documents containing getters without invoking them', async () => {
    const getter = vi.fn(() => 99);
    const badRow = { caseId: 'a', status: 'completed' };
    Object.defineProperty(badRow, 'elapsedMs', { enumerable: true, get: getter });
    const receipt = {
      ...makeReceipt(),
      results: [badRow, caseB],
    };
    state.finish.mockResolvedValueOnce(receipt);

    await expect(runRecordedEvaluation(request, db)).rejects.toMatchObject({
      reason: 'conflict',
    });
    expect(getter).not.toHaveBeenCalled();
    expect(state.finish).toHaveBeenCalledTimes(1);
  });

  it('preserves cancellation precedence when a mismatched completed receipt returns after abort', async () => {
    const controller = new AbortController();
    state.finish.mockImplementationOnce(async () => {
      controller.abort();
      return makeReceipt({ runId: otherRunId, epoch: '2' });
    });

    await expect(runRecordedEvaluation(request, db, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(state.finish).toHaveBeenCalledTimes(1);
  });
});
