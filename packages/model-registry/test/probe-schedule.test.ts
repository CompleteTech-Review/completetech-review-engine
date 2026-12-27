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

  it.each([1, 2])(
    'waits for cleanup when probe %i synchronously stops the schedule',
    async (cycle) => {
      vi.useFakeTimers();
      let release!: () => void;
      let stopping!: Promise<void>;
      let finished = false;
      let calls = 0;
      const probe = vi.fn(() => {
        if (++calls !== cycle) return Promise.resolve();
        stopping = schedule.stop().then(() => {
          finished = true;
        });
        return new Promise<void>((resolve) => {
          release = resolve;
        });
      });
      const schedule = createProbeSchedule({ targets: [target], intervalMs: 1000, probe });
      schedule.start();
      await vi.advanceTimersByTimeAsync(cycle === 1 ? 0 : 1000);
      expect(probe).toHaveBeenCalledTimes(cycle);
      expect(finished).toBe(false);
      release();
      await stopping;
      expect(finished).toBe(true);
      await vi.advanceTimersByTimeAsync(2000);
      expect(probe).toHaveBeenCalledTimes(cycle);
    },
  );

  it('probes the same distinct tenants it validated on every cycle', async () => {
    vi.useFakeTimers();
    const other = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    let reads = 0;
    const second = {
      get tenantId() {
        return ++reads <= 3 ? other : tenantId;
      },
      reference: model,
    };
    const probe = vi.fn().mockResolvedValue(undefined);
    const schedule = createProbeSchedule({ targets: [target, second], intervalMs: 1000, probe });
    schedule.start();
    await vi.advanceTimersByTimeAsync(1000);
    await schedule.stop();
    expect(probe.mock.calls.map(([tenant]) => tenant)).toEqual([tenantId, other, tenantId, other]);
    expect(reads).toBe(1);
  });

  it('reads each option and model field once and keeps the validated values', async () => {
    vi.useFakeTimers();
    const probe = vi.fn().mockResolvedValue(undefined);
    const reference = {
      get modelId() {
        return model.modelId;
      },
      get modelVersion() {
        return model.modelVersion;
      },
    };
    const input = {
      tenantId,
      get reference() {
        return reference;
      },
    };
    const readProbe = vi.fn(() => probe);
    const options = {
      get targets() {
        return [input];
      },
      get intervalMs() {
        return 1000;
      },
      get probe() {
        return readProbe();
      },
    };
    const getters = [
      vi.spyOn(options, 'targets', 'get'),
      vi.spyOn(options, 'intervalMs', 'get'),
      readProbe,
      vi.spyOn(input, 'reference', 'get'),
      vi.spyOn(reference, 'modelId', 'get'),
      vi.spyOn(reference, 'modelVersion', 'get'),
    ];
    const schedule = createProbeSchedule(options);
    schedule.start();
    await vi.advanceTimersByTimeAsync(0);
    await schedule.stop();
    expect(probe).toHaveBeenCalledWith(tenantId, model, expect.any(AbortSignal));
    for (const getter of getters) expect(getter).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid array lengths without coercing them or reading targets', () => {
    const probe = vi.fn();
    const valueOf = vi.fn().mockReturnValueOnce(1).mockReturnValue(129);
    const entries = Array.from({ length: 129 }, (_, i) => ({
      tenantId,
      reference: { ...model, modelVersion: i + 1 },
    }));
    for (const length of [{ valueOf }, -1, 0.5, NaN, 129]) {
      const read = vi.fn();
      const targets = new Proxy(entries, {
        get(array, key) {
          if (key === 'length') return length;
          read();
          return Reflect.get(array, key);
        },
      });
      expect(() => createProbeSchedule({ targets, intervalMs: 1000, probe })).toThrow(TypeError);
      expect(read).not.toHaveBeenCalled();
    }
    expect(valueOf).not.toHaveBeenCalled();
    expect(probe).not.toHaveBeenCalled();
  });

  it('rejects invalid configuration and duplicate targets before any probe', () => {
    const probe = vi.fn();
    for (const options of [
      { targets: [target], intervalMs: 0 },
      { targets: [target], intervalMs: 2_147_483_648 },
      { targets: new Array<typeof target>(1), intervalMs: 1000 },
      { targets: [target, target], intervalMs: 1000 },
      { targets: [{ ...target, tenantId: 'invalid' }], intervalMs: 1000 },
      { targets: [{ ...target, reference: { ...model, modelVersion: 0 } }], intervalMs: 1000 },
    ])
      expect(() => createProbeSchedule({ ...options, probe })).toThrow();
    expect(probe).not.toHaveBeenCalled();
  });
});
