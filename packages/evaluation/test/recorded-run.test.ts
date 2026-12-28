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
  records: [{ result: { tenantId } }],
} as unknown as Parameters<typeof runRecordedEvaluation>[0];
const db = {} as TenantDatabase;

describe('recorded persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.replay.mockReturnValue({ results: [], outcome: { status: 'completed', metrics: {} } });
    state.begin.mockResolvedValue({ kind: 'claimed', epoch: '3' });
    state.finish.mockResolvedValue({
      outcome: { status: 'completed' },
      configurationDigest: evaluationDocumentDigest(config),
    });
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
  it('refuses a completed receipt if cancellation wins the response boundary', async () => {
    const controller = new AbortController();
    state.finish.mockImplementationOnce(async () => {
      controller.abort();
      return {
        outcome: { status: 'completed' },
        configurationDigest: evaluationDocumentDigest(config),
      };
    });
    await expect(runRecordedEvaluation(request, db, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
  });
  it('returns terminal replay without finishing and propagates commit failure', async () => {
    const receipt = {
      outcome: { status: 'failed' },
      configurationDigest: evaluationDocumentDigest(config),
    };
    state.begin.mockResolvedValueOnce({ kind: 'replayed', receipt });
    expect(await runRecordedEvaluation(request, db)).toBe(receipt);
    expect(state.finish).not.toHaveBeenCalled();
    state.finish.mockRejectedValueOnce(Error('private database detail'));
    await expect(runRecordedEvaluation(request, db)).rejects.toThrow('unavailable');
  });
});
