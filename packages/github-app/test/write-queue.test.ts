import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  classifyGitHubRequest,
  createWriteQueue,
  DEFAULT_WRITE_QUEUE_LIMITS,
  GITHUB_SECONDARY_RATE_LIMITS,
  maxWritesInWindow,
  requestPoints,
  WriteQueueError,
  type WriteQueueLimits,
} from '../src/write-queue.js';

const MINUTE = 60_000;
const HOUR = 3_600_000;

beforeEach(() => {
  vi.useFakeTimers({
    now: 1_700_000_000_000,
    toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'],
  });
});
afterEach(() => {
  vi.useRealTimers();
});

/** Schedule `count` writes and record the fake-clock time each one is dispatched. */
function record(
  queue: ReturnType<typeof createWriteQueue>,
  count: number,
  installationId = '42',
  method = 'PATCH',
) {
  const times: number[] = [];
  const done = Array.from({ length: count }, (_, index) =>
    queue.schedule({ installationId, method }, () => {
      times.push(Date.now());
      return Promise.resolve(index);
    }),
  );
  return { times, done };
}

describe('secondary rate limit contract', () => {
  it('records the public GitHub secondary limits', () => {
    expect(GITHUB_SECONDARY_RATE_LIMITS).toEqual({
      maxConcurrentRequests: 100,
      restPointsPerMinute: 900,
      readPoints: 1,
      writePoints: 5,
      contentRequestsPerMinute: 80,
      contentRequestsPerHour: 500,
      minWriteIntervalMs: 1000,
    });
  });

  it('sizes the default buckets within the per-minute and per-hour limits from full', () => {
    const [minute, hour] = DEFAULT_WRITE_QUEUE_LIMITS.buckets;
    expect(maxWritesInWindow(minute!, MINUTE)).toBeLessThanOrEqual(
      GITHUB_SECONDARY_RATE_LIMITS.contentRequestsPerMinute,
    );
    expect(maxWritesInWindow(hour!, HOUR)).toBeLessThanOrEqual(
      GITHUB_SECONDARY_RATE_LIMITS.contentRequestsPerHour,
    );
    const writesPerMinute = Math.min(
      maxWritesInWindow(minute!, MINUTE),
      maxWritesInWindow(hour!, MINUTE),
      MINUTE / DEFAULT_WRITE_QUEUE_LIMITS.minIntervalMs,
    );
    expect(writesPerMinute * GITHUB_SECONDARY_RATE_LIMITS.writePoints).toBeLessThanOrEqual(
      GITHUB_SECONDARY_RATE_LIMITS.restPointsPerMinute,
    );
  });

  it('counts check-run create and update as writes', () => {
    expect(classifyGitHubRequest('POST')).toBe('write');
    expect(classifyGitHubRequest('patch')).toBe('write');
    expect(classifyGitHubRequest('PUT')).toBe('write');
    expect(classifyGitHubRequest('DELETE')).toBe('write');
    expect(classifyGitHubRequest('GET')).toBe('read');
    expect(requestPoints('PATCH')).toBe(5);
    expect(requestPoints('HEAD')).toBe(1);
    expect(() => classifyGitHubRequest('TRACE')).toThrow(WriteQueueError);
  });
});

describe('createWriteQueue', () => {
  it('dispatches writes serially at least one second apart, check-run updates included', async () => {
    const queue = createWriteQueue();
    let active = 0;
    let peak = 0;
    const times: number[] = [];
    const done = ['POST', 'PATCH', 'PATCH'].map((method) =>
      queue.schedule({ installationId: '42', method }, async () => {
        active++;
        peak = Math.max(peak, active);
        times.push(Date.now());
        await new Promise((resolve) => setTimeout(resolve, 10));
        active--;
      }),
    );
    expect(queue.pending('42')).toBe(2);
    await vi.advanceTimersByTimeAsync(5000);
    await Promise.all(done);
    expect(peak).toBe(1);
    expect(times[1]! - times[0]!).toBe(1000);
    expect(times[2]! - times[1]!).toBe(1000);
    expect(queue.pending('42')).toBe(0);
  });

  it('never exceeds 80 writes per minute or 500 per hour in any sliding window', async () => {
    const queue = createWriteQueue();
    const { times, done } = record(queue, 700);
    await vi.advanceTimersByTimeAsync(2 * HOUR);
    await Promise.all(done);
    expect(times).toHaveLength(700);
    let minuteMax = 0;
    let hourMax = 0;
    for (let start = 0; start < times.length; start++) {
      let minuteEnd = start;
      while (minuteEnd < times.length && times[minuteEnd]! < times[start]! + MINUTE) minuteEnd++;
      let hourEnd = start;
      while (hourEnd < times.length && times[hourEnd]! < times[start]! + HOUR) hourEnd++;
      minuteMax = Math.max(minuteMax, minuteEnd - start);
      hourMax = Math.max(hourMax, hourEnd - start);
    }
    expect(minuteMax).toBeLessThanOrEqual(80);
    expect(hourMax).toBeLessThanOrEqual(500);
    // Once the hourly burst is spent, writes settle at the sustained 400 per hour.
    expect(times[0]).toBe(1_700_000_000_000);
    expect(times[699]! - times[600]!).toBeGreaterThanOrEqual(99 * (HOUR / 400));
    expect(times[699]! - times[600]!).toBeLessThan(99 * (HOUR / 400) + 1000);
  });

  it('keeps installations independent', async () => {
    const queue = createWriteQueue();
    const a = record(queue, 2, '1');
    const b = record(queue, 2, '2');
    await vi.advanceTimersByTimeAsync(0);
    expect(a.times).toHaveLength(1);
    expect(b.times).toHaveLength(1);
    expect(a.times[0]).toBe(b.times[0]);
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all([...a.done, ...b.done]);
  });

  it('charges a failed write and keeps draining', async () => {
    const limits: WriteQueueLimits = {
      minIntervalMs: 0,
      buckets: [{ capacity: 1, refillPerMs: 1 / 1000 }],
      maxQueuedPerInstallation: 10,
    };
    const queue = createWriteQueue({ limits });
    const failed = queue.schedule({ installationId: '42', method: 'POST' }, () =>
      Promise.reject(new Error('boom')),
    );
    const failedAssertion = expect(failed).rejects.toThrow('boom');
    const { times, done } = record(queue, 1);
    await vi.advanceTimersByTimeAsync(0);
    await failedAssertion;
    expect(times).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all(done);
    expect(times).toEqual([1_700_000_001_000]);
  });

  it('paces writes and refills tokens across wall-clock jumps', async () => {
    const limits: WriteQueueLimits = {
      minIntervalMs: 1000,
      buckets: [{ capacity: 1, refillPerMs: 1 / 2000 }],
      maxQueuedPerInstallation: 10,
    };
    const queue = createWriteQueue({ limits });
    const request = { installationId: '42', method: 'PATCH' };
    const times: number[] = [];
    const write = () => {
      times.push(performance.now());
      return Promise.resolve();
    };
    await queue.schedule(request, write);
    queue.pause('42', 1500);
    const next = queue.schedule(request, write);

    vi.setSystemTime(Date.now() + HOUR);
    queue.pause('42', 0);
    await vi.advanceTimersByTimeAsync(1000);
    vi.setSystemTime(Date.now() - 2 * HOUR);
    queue.pause('42', 0);
    await vi.advanceTimersByTimeAsync(999);
    expect(times).toEqual([0]);
    await vi.advanceTimersByTimeAsync(1);
    await next;
    expect(times).toEqual([0, 2000]);
  });

  it('re-arms a capped timer until a long pause expires', async () => {
    const maxDelay = 2_147_483_647;
    const remainder = 125;
    const timer = vi.spyOn(globalThis, 'setTimeout');
    try {
      const queue = createWriteQueue();
      queue.pause('42', maxDelay + remainder);
      const { times, done } = record(queue, 1);
      expect(timer).toHaveBeenLastCalledWith(expect.any(Function), maxDelay);
      await vi.advanceTimersByTimeAsync(maxDelay);
      expect(times).toHaveLength(0);
      expect(timer).toHaveBeenLastCalledWith(expect.any(Function), remainder);
      await vi.advanceTimersByTimeAsync(remainder - 1);
      expect(times).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      await Promise.all(done);
      expect(times).toEqual([1_700_000_000_000 + maxDelay + remainder]);
    } finally {
      timer.mockRestore();
    }
  });

  it('invokes a write in its dispatch turn and charges synchronous failures', async () => {
    let time = -100;
    const limits: WriteQueueLimits = {
      minIntervalMs: 1000,
      buckets: [{ capacity: 1, refillPerMs: 1 / 1000 }],
      maxQueuedPerInstallation: 10,
    };
    const queue = createWriteQueue({ limits, now: () => time });
    const request = { installationId: '42', method: 'PATCH' };
    const error = new Error('synchronous failure');
    const times: number[] = [];
    const failed = queue.schedule(request, () => {
      times.push(time);
      throw error;
    });
    expect(times).toEqual([-100]);
    await expect(failed).rejects.toBe(error);

    const next = queue.schedule(request, () => {
      times.push(time);
      return Promise.resolve();
    });
    time = 899;
    await vi.advanceTimersByTimeAsync(999);
    expect(times).toEqual([-100]);
    time = 900;
    await vi.advanceTimersByTimeAsync(1);
    await next;
    expect(times).toEqual([-100, 900]);
  });

  it('holds writes during a pause', async () => {
    const queue = createWriteQueue();
    queue.pause('42', 30_000);
    const { times, done } = record(queue, 1);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(times).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all(done);
    expect(times).toEqual([1_700_000_030_000]);
  });

  it('removes an aborted queued write without charging it when abort propagation stops', async () => {
    const limits: WriteQueueLimits = {
      minIntervalMs: 0,
      buckets: [{ capacity: 1, refillPerMs: 1 / 1000 }],
      maxQueuedPerInstallation: 10,
    };
    const queue = createWriteQueue({ limits });
    const first = record(queue, 1);
    const controller = new AbortController();
    controller.signal.addEventListener('abort', (event) => event.stopImmediatePropagation());
    const write = vi.fn(() => Promise.resolve('never'));
    const aborted = queue.schedule(
      { installationId: '42', method: 'PATCH' },
      write,
      controller.signal,
    );
    const third = record(queue, 1);
    controller.abort();
    await expect(aborted).rejects.toMatchObject({ reason: 'cancelled' });
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all([...first.done, ...third.done]);
    expect(write).not.toHaveBeenCalled();
    expect(third.times).toEqual([1_700_000_001_000]);
  });

  it('discards a shared-signal prefix in one drain and paces the remaining writes', async () => {
    let clockOffset = 0;
    const now = vi.fn(() => performance.now() + clockOffset);
    const queue = createWriteQueue({ now });
    const controller = new AbortController();
    const request = { installationId: '42', method: 'PATCH' };
    const cancelledWrite = vi.fn(() => Promise.resolve());
    queue.pause('42', 1000);
    const cancelled = Array.from({ length: 8 }, () =>
      expect(queue.schedule(request, cancelledWrite, controller.signal)).rejects.toMatchObject({
        reason: 'cancelled',
      }),
    );
    const { times, done } = record(queue, 2);

    // Expire the pause without firing its timer so abort starts the drain.
    clockOffset = 1000;
    now.mockClear();
    controller.abort();
    expect(now).toHaveBeenCalledOnce();
    expect(cancelledWrite).not.toHaveBeenCalled();
    expect(times).toEqual([1_700_000_000_000]);
    expect(queue.pending('42')).toBe(1);
    await Promise.all(cancelled);

    await vi.advanceTimersByTimeAsync(999);
    expect(times).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(Promise.all(done)).resolves.toEqual([0, 1]);
    expect(times).toEqual([1_700_000_000_000, 1_700_000_001_000]);
  });

  it('rechecks cancellation before dispatching and charging a write', async () => {
    const controller = new AbortController();
    const queue = createWriteQueue({
      now: () => {
        controller.abort();
        return performance.now();
      },
    });
    const request = { installationId: '42', method: 'PATCH' };
    const cancelledWrite = vi.fn(() => Promise.resolve());
    const nextWrite = vi.fn(() => Promise.resolve());
    await expect(queue.schedule(request, cancelledWrite, controller.signal)).rejects.toMatchObject({
      reason: 'cancelled',
    });
    const next = queue.schedule(request, nextWrite);
    expect(cancelledWrite).not.toHaveBeenCalled();
    expect(nextWrite).toHaveBeenCalledOnce();
    await next;
  });

  it('forwards abort to a dispatched write when abort propagation stops', async () => {
    const queue = createWriteQueue();
    const controller = new AbortController();
    controller.signal.addEventListener('abort', (event) => event.stopImmediatePropagation());
    let seen: AbortSignal | undefined;
    const running = queue.schedule(
      { installationId: '42', method: 'PATCH' },
      (signal) => {
        seen = signal;
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('aborted'))),
        );
      },
      controller.signal,
    );
    const assertion = expect(running).rejects.toThrow('aborted');
    await vi.advanceTimersByTimeAsync(0);
    const reason = new Error('caller cancelled');
    controller.abort(reason);
    await assertion;
    expect(seen?.reason).toBe(reason);
  });

  it('refuses invalid, read, pre-aborted and overflowing requests', async () => {
    const queue = createWriteQueue({
      limits: { ...DEFAULT_WRITE_QUEUE_LIMITS, maxQueuedPerInstallation: 1 },
    });
    const ok = () => Promise.resolve();
    await expect(queue.schedule({ installationId: '42', method: 'GET' }, ok)).rejects.toMatchObject(
      { reason: 'configuration' },
    );
    await expect(queue.schedule({ installationId: '0', method: 'POST' }, ok)).rejects.toMatchObject(
      { reason: 'configuration' },
    );
    await expect(
      queue.schedule({ installationId: '42', method: 'TRACE' }, ok),
    ).rejects.toMatchObject({ reason: 'configuration' });
    await expect(
      queue.schedule({ installationId: '42', method: 'POST' }, ok, AbortSignal.abort()),
    ).rejects.toMatchObject({ reason: 'cancelled' });
    const first = queue.schedule({ installationId: '42', method: 'POST' }, ok);
    const second = queue.schedule({ installationId: '42', method: 'POST' }, ok);
    await expect(
      queue.schedule({ installationId: '42', method: 'POST' }, ok),
    ).rejects.toMatchObject({ reason: 'busy' });
    expect(() => queue.pause('42', -1)).toThrow(WriteQueueError);
    await vi.advanceTimersByTimeAsync(1000);
    await Promise.all([first, second]);
  });

  it('rejects invalid limits', () => {
    expect(() =>
      createWriteQueue({
        limits: { minIntervalMs: 0, buckets: [], maxQueuedPerInstallation: 1 },
      }),
    ).toThrow(WriteQueueError);
    expect(() =>
      createWriteQueue({
        limits: {
          minIntervalMs: 0,
          buckets: [{ capacity: 1, refillPerMs: 0 }],
          maxQueuedPerInstallation: 1,
        },
      }),
    ).toThrow(WriteQueueError);
  });

  it('forgets an idle installation only once its buckets have refilled', async () => {
    const limits: WriteQueueLimits = {
      minIntervalMs: 0,
      buckets: [{ capacity: 1, refillPerMs: 1 / 1000 }],
      maxQueuedPerInstallation: 10,
    };
    const queue = createWriteQueue({ limits });
    const first = record(queue, 1);
    await vi.advanceTimersByTimeAsync(0);
    await Promise.all(first.done);
    // Immediately after the write the bucket is empty, so a second write still waits.
    const second = record(queue, 1);
    await vi.advanceTimersByTimeAsync(999);
    expect(second.times).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await Promise.all(second.done);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('keeps a live installation when a stale refill timer fires after an early idle', async () => {
    const limits: WriteQueueLimits = {
      minIntervalMs: 0,
      buckets: [{ capacity: 1, refillPerMs: 1 / 1000 }],
      maxQueuedPerInstallation: 10,
    };
    let clockOffset = 0;
    const queue = createWriteQueue({ limits, now: () => performance.now() + clockOffset });
    const first = record(queue, 1);
    await vi.advanceTimersByTimeAsync(0);
    await Promise.all(first.done);
    // A refill timer is now armed. Move the clock past its deadline without firing it,
    // then let pause(id, 0) find the buckets full and forget the installation.
    clockOffset = 1000;
    expect(vi.getTimerCount()).toBe(1);
    queue.pause('42', 0);
    expect(vi.getTimerCount()).toBe(0);

    let active = 0;
    let peak = 0;
    const dispatched: string[] = [];
    let release!: () => void;
    const held = queue.schedule({ installationId: '42', method: 'PATCH' }, () => {
      dispatched.push('held');
      active += 1;
      peak = Math.max(peak, active);
      return new Promise<void>((resolve) => {
        release = () => {
          active -= 1;
          resolve();
        };
      });
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(dispatched).toEqual(['held']);
    // The old refill timer must not fire against, or delete, the new live state.
    await vi.advanceTimersByTimeAsync(1000);
    const next = queue.schedule({ installationId: '42', method: 'PATCH' }, () => {
      dispatched.push('next');
      active += 1;
      peak = Math.max(peak, active);
      active -= 1;
      return Promise.resolve();
    });
    // Before the fix the stale timer deleted the live state, so this write started on a
    // fresh state with full buckets while the held write was still running.
    await vi.advanceTimersByTimeAsync(5000);
    expect(dispatched).toEqual(['held']);
    expect(queue.pending('42')).toBe(1);
    release();
    await held;
    await vi.advanceTimersByTimeAsync(0);
    await next;
    expect(dispatched).toEqual(['held', 'next']);
    expect(peak).toBe(1);
  });

  it('keeps the process alive only while writes are waiting', async () => {
    const unref = vi.fn();
    const realSetTimeout = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((
      callback: () => void,
      delay?: number,
    ) => {
      const handle = realSetTimeout(callback, delay);
      const original = handle.unref.bind(handle);
      handle.unref = () => {
        unref();
        return original();
      };
      return handle;
    }) as typeof setTimeout);
    try {
      const limits: WriteQueueLimits = {
        minIntervalMs: 0,
        buckets: [{ capacity: 1, refillPerMs: 1 / 1000 }],
        maxQueuedPerInstallation: 10,
      };
      const queue = createWriteQueue({ limits });
      const writes = record(queue, 2);
      await vi.advanceTimersByTimeAsync(0);
      // The second write waits on a refill timer, which must stay referenced.
      expect(unref).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      await Promise.all(writes.done);
      // With nothing waiting, the refill-only timer no longer holds the process open.
      expect(unref).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});
