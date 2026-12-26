import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProbeSchedule } from '../src/index.js';

const tenantId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const model = { modelId: '11111111-1111-1111-1111-111111111111', modelVersion: 1 };
const target = { tenantId, reference: model };
afterEach(() => vi.useRealTimers());

describe('probe schedule', () => {
  it('runs immediately, serially and again after the configured interval; stop cancels future work', async () => {
    vi.useFakeTimers();
    const probe = vi.fn().mockResolvedValue(undefined);
    const schedule = createProbeSchedule({ targets: [target], intervalMs: 1000, probe });
    schedule.start();
    schedule.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(probe).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(probe).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(probe).toHaveBeenCalledTimes(2);
    await schedule.stop();
    await vi.advanceTimersByTimeAsync(3000);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('does not overlap slow cycles and continues after a probe failure', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const probe = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      )
      .mockRejectedValueOnce(new Error('private provider error'))
      .mockResolvedValue(undefined);
    const second = { ...target, reference: { ...model, modelVersion: 2 } };
    const schedule = createProbeSchedule({ targets: [target, second], intervalMs: 1000, probe });
    schedule.start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(probe).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(probe).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(probe).toHaveBeenCalledTimes(4);
    await schedule.stop();
  });

  it('aborts in-flight work and does not start remaining targets after stopping', async () => {
    vi.useFakeTimers();
    const probe = vi.fn(
      (_tenant, _ref, signal: AbortSignal) =>
        new Promise<void>((resolve) => {
          signal.addEventListener('abort', () => resolve(), { once: true });
        }),
    );
    const schedule = createProbeSchedule({
      targets: [target, { ...target, reference: { ...model, modelVersion: 2 } }],
      intervalMs: 1000,
      probe,
    });
    schedule.start();
    await vi.advanceTimersByTimeAsync(0);
    await schedule.stop();
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe.mock.calls[0]![2].aborted).toBe(true);
  });

  it('rejects invalid configuration and duplicate targets before any probe', () => {
    const probe = vi.fn();
    for (const options of [
      { targets: [target], intervalMs: 0 },
      { targets: [target], intervalMs: 2_147_483_648 },
      { targets: [target, target], intervalMs: 1000 },
      { targets: [{ ...target, tenantId: 'invalid' }], intervalMs: 1000 },
      { targets: [{ ...target, reference: { ...model, modelVersion: 0 } }], intervalMs: 1000 },
    ])
      expect(() => createProbeSchedule({ ...options, probe })).toThrow();
    expect(probe).not.toHaveBeenCalled();
  });
});
