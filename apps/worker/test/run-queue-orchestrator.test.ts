import { afterEach, expect, it, vi } from 'vitest';
import { runQueueReference } from '../src/run-queue-orchestrator.js';

const runtime = vi.hoisted(() => ({ pollOnce: vi.fn(), close: vi.fn() }));
vi.mock('../src/reference-queue-runtime.js', () => ({
  openReferenceQueueRuntime: async () => runtime,
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it.each(['acknowledgement_unknown', 'cancelled'] as const)(
  'preserves the shutdown signal and reports only uncertain deletion during %s',
  async (reason) => {
    const stop = new AbortController();
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    runtime.pollOnce.mockImplementationOnce(async () => {
      stop.abort();
      return { kind: 'unavailable', reason };
    });
    await expect(runQueueReference(['consume'], {}, stop.signal)).rejects.toThrow(
      'Local reference command cancelled',
    );
    if (reason === 'acknowledgement_unknown') {
      expect(info.mock.calls).toEqual([[JSON.stringify({ kind: 'unavailable', reason })]]);
    } else {
      expect(info).not.toHaveBeenCalled();
    }
    expect(runtime.pollOnce).toHaveBeenCalledOnce();
    expect(runtime.close).toHaveBeenCalledOnce();
  },
);
