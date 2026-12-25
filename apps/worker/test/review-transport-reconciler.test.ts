import { describe, expect, it, vi } from 'vitest';
import type { WorkflowHandoff } from '@ctr/queue';
import { reconcileReviewTransports } from '../src/review-transport-reconciler.js';

const handoff = { runId: 'first' } as WorkflowHandoff;
const next = { runId: 'second' } as WorkflowHandoff;
describe('reference worker background reconciliation', () => {
  it('continues after an unavailable execution and persists the verified next result', async () => {
    const stop = new AbortController();
    const candidates = vi.fn().mockResolvedValue([handoff, next]);
    const terminalStatus = vi
      .fn()
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValueOnce('timed_out');
    const reconcile = vi.fn(async () => {
      stop.abort();
    });
    await reconcileReviewTransports({ candidates, reconcile }, { terminalStatus }, stop.signal);
    expect(terminalStatus).toHaveBeenCalledTimes(2);
    expect(reconcile).toHaveBeenCalledOnce();
    expect(reconcile).toHaveBeenCalledWith(next, 'timed_out', stop.signal);
  });
  it('never writes for an unverified status and stops when cancelled', async () => {
    const stop = new AbortController();
    const terminalStatus = vi.fn(async () => {
      stop.abort();
      return undefined;
    });
    const reconcile = vi.fn();
    await reconcileReviewTransports(
      { candidates: async () => [handoff], reconcile },
      { terminalStatus },
      stop.signal,
    );
    expect(reconcile).not.toHaveBeenCalled();
  });
  it('reports scan failures once per outage without exposing database diagnostics', async () => {
    vi.useFakeTimers();
    const stop = new AbortController();
    const diagnostic = vi.fn();
    const candidates = vi
      .fn()
      .mockRejectedValueOnce(new Error('private details'))
      .mockRejectedValueOnce(new Error('private again'))
      .mockResolvedValue([]);
    const run = reconcileReviewTransports(
      { candidates, reconcile: vi.fn() },
      { terminalStatus: vi.fn() },
      stop.signal,
      diagnostic,
    );
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(diagnostic.mock.calls).toEqual([['unavailable'], ['recovered']]);
    } finally {
      stop.abort();
      await run;
      vi.useRealTimers();
    }
  });
  it('does not persist a late result after stopping', async () => {
    const stop = new AbortController();
    const reconcile = vi.fn();
    await reconcileReviewTransports(
      { candidates: async () => [handoff], reconcile },
      {
        terminalStatus: async () => {
          stop.abort();
          return 'failed';
        },
      },
      stop.signal,
    );
    expect(reconcile).not.toHaveBeenCalled();
  });
});
