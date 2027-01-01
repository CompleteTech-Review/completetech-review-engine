import { describe, expect, it, vi } from 'vitest';
import { createSweepReporter, type SweepCheckpoint } from '../src/sweep-reporter.js';

const result = (admitted: number, failed = 0) => ({ admitted, reused: 1, failed });

function memoryStore() {
  const values = new Map<string, SweepCheckpoint>();
  return {
    values,
    load: vi.fn(async (streamId: string) => values.get(streamId) ?? null),
    save: vi.fn(async (streamId: string, value: SweepCheckpoint) => {
      values.set(streamId, value);
    }),
  };
}

describe('sweep alert checkpoints', () => {
  it('restores the immediately preceding positive complete sweep after restart', async () => {
    const store = memoryStore();
    const makeReporter = (alert = vi.fn()) =>
      createSweepReporter({ recordRecoverySweep: vi.fn() }, alert, {
        checkpoint: { streamId: 'open-prs', store },
      });
    const firstAlert = vi.fn();
    await makeReporter(firstAlert)(result(2), { sequence: 10 });
    const secondAlert = vi.fn();
    await makeReporter(secondAlert)(result(3), { sequence: 11 });
    expect(firstAlert).not.toHaveBeenCalled();
    expect(secondAlert).toHaveBeenCalledWith({ missedPullRequests: 3 });
  });

  it('breaks continuity on zero, incomplete evidence, gaps and repeated sequences', async () => {
    const store = memoryStore();
    const alert = vi.fn();
    const report = createSweepReporter({ recordRecoverySweep: vi.fn() }, alert, {
      checkpoint: { streamId: 'open-prs', store },
    });
    await report(result(2), { sequence: 1 });
    await report(result(0), { sequence: 2 });
    await report(result(3), { sequence: 3 });
    await report(result(4, 1), { sequence: 4 });
    await report(result(5), { sequence: 5 });
    await report(result(6), { sequence: 5 });
    await report(result(7), { sequence: 6 });
    expect(alert).not.toHaveBeenCalled();
  });

  it('isolates streams from checkpoints stored under another identity', async () => {
    const store = memoryStore();
    store.values.set('current', { sequence: 9, complete: true, missedPullRequests: 2 });
    const alert = vi.fn();
    const report = createSweepReporter({ recordRecoverySweep: vi.fn() }, alert, {
      checkpoint: { streamId: 'other', store },
    });
    await report(result(4), { sequence: 10 });
    expect(alert).not.toHaveBeenCalled();
    await report(result(5), { sequence: 11 });
    expect(alert).toHaveBeenCalledOnce();
  });

  it('breaks continuity on a stale sequence', async () => {
    const store = memoryStore();
    store.values.set('open-prs', { sequence: 9, complete: true, missedPullRequests: 2 });
    const alert = vi.fn();
    const report = createSweepReporter({ recordRecoverySweep: vi.fn() }, alert, {
      checkpoint: { streamId: 'open-prs', store },
    });
    await report(result(3), { sequence: 8 });
    await report(result(4), { sequence: 9 });
    expect(alert).not.toHaveBeenCalled();
  });

  it('breaks continuity when checkpoint storage fails', async () => {
    const store = memoryStore();
    store.load.mockRejectedValueOnce(new Error('read failed'));
    const alert = vi.fn();
    const report = createSweepReporter({ recordRecoverySweep: vi.fn() }, alert, {
      checkpoint: { streamId: 'open-prs', store },
    });
    await expect(report(result(2), { sequence: 1 })).rejects.toThrow('read failed');
    await expect(report(result(3), { sequence: 2 })).resolves.toBeUndefined();
    expect(alert).not.toHaveBeenCalled();

    const writeStore = memoryStore();
    writeStore.save.mockRejectedValueOnce(new Error('write failed'));
    const writeAlert = vi.fn();
    const writeReport = createSweepReporter({ recordRecoverySweep: vi.fn() }, writeAlert, {
      checkpoint: { streamId: 'open-prs', store: writeStore },
    });
    await expect(writeReport(result(2), { sequence: 1 })).rejects.toThrow('write failed');
    await expect(writeReport(result(3), { sequence: 2 })).resolves.toBeUndefined();
    expect(writeAlert).not.toHaveBeenCalled();
  });

  it('does not replay a rejected alert after the checkpoint is saved', async () => {
    const store = memoryStore();
    const alert = vi.fn().mockRejectedValueOnce(new Error('delivery failed'));
    const report = createSweepReporter({ recordRecoverySweep: vi.fn() }, alert, {
      checkpoint: { streamId: 'open-prs', store },
    });
    await report(result(2), { sequence: 1 });
    await expect(report(result(3), { sequence: 2 })).rejects.toThrow('delivery failed');
    await report(result(4), { sequence: 3 });
    expect(alert).toHaveBeenCalledTimes(2);
    expect(alert).toHaveBeenNthCalledWith(2, { missedPullRequests: 4 });
  });
});
