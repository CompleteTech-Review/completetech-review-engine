import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as DB from '@ctr/db';
import { evaluationDocumentDigest, EvaluationStoreError, type TenantDatabase } from '@ctr/db';

const state = vi.hoisted(() => ({ begin: vi.fn(), finish: vi.fn(), replay: vi.fn() }));
vi.mock('@ctr/db', async (original) => ({
  ...(await original<typeof DB>()),
  openEvaluationStore: () => state,
}));
vi.mock('../src/recorded-replay.js', () => ({ replayRecordedEvaluation: state.replay }));
import { runRecordedEvaluation } from '../src/recorded-run.js';

const tenantId = '10000000-0000-4000-8000-000000000001';
const runId = '10000000-0000-4000-8000-000000000002';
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
const configurationDigest = evaluationDocumentDigest(config);
const makeReceipt = ({
  outcome = { status: 'completed', metrics: {} },
  results = [],
  epoch = '3',
  replayed = false,
}: {
  outcome?: { status: string; metrics: Record<string, unknown> | null };
  results?: unknown[];
  epoch?: string;
  replayed?: boolean;
} = {}) => ({
  runId,
  corpusDigest,
  configurationDigest,
  configuration: config,
  runtimeProvenance: provenance,
  baselineRunId: null,
  epoch,
  outcome,
  results,
  evidenceDigest: evaluationDocumentDigest({ outcome, results }),
  replayed,
});

describe('recorded persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.replay.mockReturnValue({ results: [], outcome: { status: 'completed', metrics: {} } });
    state.begin.mockResolvedValue({ kind: 'claimed', epoch: '3' });
    state.finish.mockResolvedValue(makeReceipt());
  });
  it('binds the verified tenant, exact configuration and fenced epoch to the store', async () => {
    await runRecordedEvaluation(request, db);
    expect(state.begin).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        runId,
        configuration: config,
        runtimeProvenance: provenance,
        leaseMs: 15000,
      }),
      expect.anything(),
    );
    expect(state.finish).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId, runId, epoch: '3' }),
      expect.anything(),
    );
  });
  it('refuses mismatched tenants and invalid recorded provenance without writes', async () => {
    await expect(runRecordedEvaluation({ ...request, tenantId: runId }, db)).rejects.toThrow();
    await expect(
      runRecordedEvaluation(
        {
          ...request,
          runtimeProvenance: { ...provenance, runnerVersion: 'ctr-eval/mock-default-v1' },
        },
        db,
      ),
    ).rejects.toThrow();
    expect(state.begin).not.toHaveBeenCalled();
  });
  it.each(['result', 'publication', 'corpus provenance'])(
    'rejects an accessor in %s without reading it or claiming a run',
    async (target) => {
      const input = structuredClone(request);
      const record = input.records[0]!;
      const getter = vi.fn(() => 'a'.repeat(40));
      const document =
        target === 'result'
          ? record.result
          : target === 'publication'
            ? record.publication
            : input.corpus.provenance;
      Object.defineProperty(document, 'headSha', { enumerable: true, get: getter });
      await expect(runRecordedEvaluation(input, db)).rejects.toThrow();
      expect(getter).not.toHaveBeenCalled();
      expect(state.replay).not.toHaveBeenCalled();
      expect(state.begin).not.toHaveBeenCalled();
    },
  );
  it.each(['result', 'publication'] as const)(
    'rejects hidden fields in the original %s before replay',
    async (target) => {
      const input = structuredClone(request);
      Object.defineProperty(input.records[0]![target], 'hidden', { value: true });
      await expect(runRecordedEvaluation(input, db)).rejects.toThrow();
      expect(state.replay).not.toHaveBeenCalled();
      expect(state.begin).not.toHaveBeenCalled();
    },
  );
  it('checks and scores the same result when the wrapper changes on a second read', async () => {
    const original = request.records[0]!;
    const result = vi
      .fn(() => ({ ...original.result, tenantId: runId }))
      .mockReturnValueOnce(original.result);
    const record = {
      ...original,
      get result() {
        return result();
      },
    };
    await runRecordedEvaluation({ ...request, records: [record] }, db);
    expect(result).toHaveBeenCalledTimes(1);
    expect(state.replay).toHaveBeenCalledWith(request.corpus, config, [original]);
  });
  it('reads configuration and runtime provenance only once for validation and storage', async () => {
    const configuration = vi.fn(() => request.configuration);
    const runtimeProvenance = vi.fn(() => request.runtimeProvenance);
    await runRecordedEvaluation(
      {
        ...request,
        get configuration() {
          return configuration();
        },
        get runtimeProvenance() {
          return runtimeProvenance();
        },
      },
      db,
    );
    expect(configuration).toHaveBeenCalledTimes(1);
    expect(runtimeProvenance).toHaveBeenCalledTimes(1);
  });
  it('does not write invalid replay, busy claims, or a pre-cancelled invocation', async () => {
    state.replay.mockImplementationOnce(() => {
      throw Error('bad');
    });
    await expect(runRecordedEvaluation(request, db)).rejects.toThrow();
    expect(state.begin).not.toHaveBeenCalled();
    state.begin.mockResolvedValueOnce({ kind: 'busy' });
    await expect(runRecordedEvaluation(request, db)).rejects.toThrow('busy');
    expect(state.finish).not.toHaveBeenCalled();
    await expect(runRecordedEvaluation(request, db, AbortSignal.abort())).rejects.toThrow(
      'cancelled',
    );
    expect(state.begin).toHaveBeenCalledTimes(1);
  });
  it('records cancellation after a claim with a fenced non-success outcome', async () => {
    const controller = new AbortController();
    state.begin.mockImplementationOnce(async () => {
      controller.abort();
      return { kind: 'claimed', epoch: '7' };
    });
    await expect(runRecordedEvaluation(request, db, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    expect(state.finish).toHaveBeenCalledWith(
      expect.objectContaining({ epoch: '7', outcome: { status: 'cancelled', metrics: null } }),
      expect.anything(),
    );
  });
  it.each(['cancelled', 'timed_out'] as const)(
    'finalizes %s with a fresh signal when the completion transaction rejects',
    async (reason) => {
      const controller = new AbortController();
      const now = vi.spyOn(performance, 'now').mockReturnValue(0);
      state.replay.mockReturnValue({
        outcome: { status: 'completed', metrics: {} },
        results: [{ caseId: 'a', status: 'completed', resultDigest: 'digest', elapsedMs: 42 }],
      });
      state.finish.mockImplementationOnce(async (_request, signal: AbortSignal) => {
        if (reason === 'cancelled') controller.abort();
        else now.mockReturnValue(10000);
        if (reason === 'cancelled') expect(signal.aborted).toBe(true);
        throw Error('transaction rolled back');
      });
      try {
        await expect(runRecordedEvaluation(request, db, controller.signal)).rejects.toMatchObject({
          reason,
        });
        expect(state.finish).toHaveBeenCalledTimes(2);
        const [cleanup, cleanupSignal] = state.finish.mock.calls[1]!;
        expect(cleanup).toMatchObject({
          tenantId,
          runId,
          epoch: '3',
          outcome: { status: reason, metrics: null },
          results: [{ caseId: 'a', status: 'not_run', resultDigest: null, elapsedMs: 0 }],
        });
        expect(cleanupSignal.aborted).toBe(false);
        expect(cleanupSignal).not.toBe(state.finish.mock.calls[0]![1]);
      } finally {
        now.mockRestore();
      }
    },
  );
  it.each(['conflict', 'stale_lease'] as const)(
    'preserves a committed outcome or newer lease when stopped cleanup returns %s',
    async (reason) => {
      const controller = new AbortController();
      state.finish.mockImplementationOnce(async () => {
        controller.abort();
        throw Error('completion response lost');
      });
      state.finish.mockRejectedValueOnce(new EvaluationStoreError(reason));
      await expect(runRecordedEvaluation(request, db, controller.signal)).rejects.toMatchObject({
        reason,
      });
      expect(state.finish).toHaveBeenCalledTimes(2);
    },
  );
  it('refuses a completed receipt if cancellation wins the response boundary', async () => {
    const controller = new AbortController();
    state.finish.mockImplementationOnce(async () => {
      controller.abort();
      return makeReceipt();
    });
    await expect(runRecordedEvaluation(request, db, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
  });
  it('returns terminal replay without finishing and propagates commit failure', async () => {
    const receipt = makeReceipt({
      outcome: { status: 'failed' as const, metrics: null },
      replayed: true,
    });
    state.begin.mockResolvedValueOnce({ kind: 'replayed', receipt });
    expect(await runRecordedEvaluation(request, db)).toBe(receipt);
    expect(state.finish).not.toHaveBeenCalled();
    state.finish.mockRejectedValueOnce(Error('private database detail'));
    await expect(runRecordedEvaluation(request, db)).rejects.toThrow('unavailable');
  });
  it('binds a completed replay to the newly scored outcome and ordered results', async () => {
    const outcome = { status: 'completed' as const, metrics: {} };
    const results = [
      { caseId: 'b', elapsedMs: 3 },
      { caseId: 'a', elapsedMs: 2 },
    ];
    const ordered = [...results].reverse();
    state.replay.mockReturnValue({ outcome, results });
    const receipt = makeReceipt({ outcome, results: ordered, replayed: true });
    state.begin.mockResolvedValue({ kind: 'replayed', receipt });
    expect(await runRecordedEvaluation(request, db)).toBe(receipt);
    state.replay.mockReturnValue({
      outcome,
      results: [{ ...results[0], elapsedMs: 4 }, results[1]],
    });
    await expect(runRecordedEvaluation(request, db)).rejects.toMatchObject({ reason: 'conflict' });
    state.replay.mockReturnValue({ outcome: { status: 'failed', metrics: null }, results });
    await expect(runRecordedEvaluation(request, db)).rejects.toMatchObject({ reason: 'conflict' });
    expect(state.finish).not.toHaveBeenCalled();
  });
  it('counts synchronous scoring against the total deadline before claiming', async () => {
    const now = vi.spyOn(performance, 'now');
    now.mockReturnValueOnce(0).mockReturnValue(10000);
    try {
      await expect(runRecordedEvaluation(request, db)).rejects.toMatchObject({
        reason: 'timed_out',
      });
      expect(state.begin).not.toHaveBeenCalled();
    } finally {
      now.mockRestore();
    }
  });
  it('checks the deadline after claiming before completing', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(0);
    state.begin.mockImplementationOnce(async () => {
      now.mockReturnValue(10000);
      return { kind: 'claimed', epoch: '3' };
    });
    try {
      await expect(runRecordedEvaluation(request, db)).rejects.toMatchObject({
        reason: 'timed_out',
      });
      expect(state.finish).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: { status: 'timed_out', metrics: null } }),
        expect.anything(),
      );
    } finally {
      now.mockRestore();
    }
  });
});
