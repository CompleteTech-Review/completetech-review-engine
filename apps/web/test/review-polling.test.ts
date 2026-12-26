import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createReviewRefresher,
  MAX_PANELS_PER_CYCLE,
  parseRetryAfter,
  RefreshBackoff,
  type RefreshPanel,
  type ReviewRefresherOptions,
} from '../app/dashboard/[tenantId]/review-polling';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const storage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
};

function setup(
  overrides: Partial<ReviewRefresherOptions> = {},
  shared: ReturnType<typeof storage> | undefined = storage(),
) {
  const checkSession = vi.fn(async () => {});
  const refresher = createReviewRefresher({
    tenantId: 'tenant',
    checkSession,
    valid: () => true,
    storage: shared,
    ...overrides,
  });
  return { refresher, checkSession };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });
  return { promise, resolve, reject };
}

function panel(load?: () => Promise<void>) {
  const show = vi.fn();
  const value = {
    load: vi.fn(async () => {
      await load?.();
      return show;
    }),
    fail: vi.fn(),
  } satisfies RefreshPanel;
  return { ...value, show };
}

function mockLocks() {
  let tail = Promise.resolve();
  const request = vi.fn((_key: string, run: () => Promise<void>) => {
    tail = tail.then(run);
    return tail;
  });
  vi.stubGlobal('window', { navigator: { locks: { request } } });
  return request;
}

describe('review refresher', () => {
  it.each([true, false])(
    'gives staggered windows repeated turns before expiry (locks %s)',
    async (locked) => {
      vi.useFakeTimers();
      if (locked) mockLocks();
      const shared = storage();
      const tabs = [];
      for (let i = 0; i < 3; i++) {
        const { refresher } = setup({}, shared);
        const item = panel();
        refresher.add('a', item);
        tabs.push({ refresher, item });
        await vi.advanceTimersByTimeAsync(1000);
      }
      await vi.advanceTimersByTimeAsync(116_000);
      expect(tabs.reduce((sum, tab) => sum + tab.item.load.mock.calls.length, 0)).toBe(8);
      for (const tab of tabs) {
        expect(tab.item.show.mock.calls.length).toBeGreaterThanOrEqual(2);
        tab.refresher.stop();
      }
    },
  );

  it.each([true, false])(
    'isolates persistent refusals after cooldown (broken first %s)',
    async (first) => {
      vi.useFakeTimers();
      const { refresher, checkSession } = setup();
      const broken = panel(async () => {
        throw new RefreshBackoff(30_000);
      });
      const healthy = panel();
      refresher.add('a', first ? broken : healthy);
      refresher.add('b', first ? healthy : broken);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(checkSession).toHaveBeenCalledTimes(1);
      expect(healthy.show).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(checkSession).toHaveBeenCalledTimes(3);
      expect(healthy.show).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(45_000);
      expect(broken.load).toHaveBeenCalledTimes(2);
      expect(healthy.show).toHaveBeenCalledTimes(2);
      refresher.stop();
    },
  );

  it('uses the local deadline when storage is readable but full', async () => {
    vi.useFakeTimers();
    const { refresher } = setup(
      {},
      {
        getItem: () => JSON.stringify({ at: 1, owner: 'other', failures: 0 }),
        setItem: () => {
          throw new Error('full');
        },
      },
    );
    const item = panel();
    refresher.add('a', item);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(item.show).toHaveBeenCalledTimes(3);
    refresher.stop();
  });

  it('skips a closed registration even if reopened during an earlier load', async () => {
    vi.useFakeTimers();
    const { refresher } = setup();
    const pending = deferred<void>();
    const first = panel(() => pending.promise);
    const closed = panel(async () => {
      throw new RefreshBackoff();
    });
    const replacement = panel();
    refresher.add('a', first);
    const close = refresher.add('b', closed);
    await vi.advanceTimersByTimeAsync(0);
    close();
    refresher.add('b', replacement);
    pending.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(closed.load).not.toHaveBeenCalled();
    expect(replacement.load).not.toHaveBeenCalled();
    expect(first.show).toHaveBeenCalledOnce();
    refresher.stop();
  });

  it('aborts only the closed request and ignores its late failure', async () => {
    vi.useFakeTimers();
    const { refresher } = setup();
    const pending = deferred<() => void>();
    const load = vi.fn((_signal: AbortSignal) => pending.promise);
    const healthy = panel();
    const close = refresher.add('a', { load, fail: vi.fn() });
    refresher.add('b', healthy);
    await vi.advanceTimersByTimeAsync(0);
    close();
    pending.reject(new RefreshBackoff());
    await vi.advanceTimersByTimeAsync(0);
    expect(load.mock.calls[0]![0].aborted).toBe(true);
    expect(healthy.show).toHaveBeenCalledOnce();
    expect(healthy.fail).not.toHaveBeenCalled();
    refresher.stop();
  });

  it('serializes simultaneous starts through a slow cycle and the next retry deadline', async () => {
    vi.useFakeTimers();
    const request = mockLocks();
    const shared = storage();
    const pending = deferred<void>();
    const first = setup({ checkSession: () => pending.promise }, shared);
    const limited = panel(async () => {
      throw new RefreshBackoff(120_000);
    });
    const second = setup({}, shared);
    first.refresher.add('a', panel());
    second.refresher.add('b', limited);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(second.checkSession).not.toHaveBeenCalled();
    expect(request.mock.calls.map(([key]) => key)).toEqual([
      'ctr-review-refresh:tenant',
      'ctr-review-refresh:tenant',
    ]);
    first.refresher.stop();
    pending.resolve();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(limited.load).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(119_999);
    expect(limited.load).toHaveBeenCalledOnce();
    second.refresher.stop();
  });

  it('does not shorten a newer owner’s cooldown after a fallback lease expires', async () => {
    vi.useFakeTimers();
    const shared = storage();
    const pending = deferred<void>();
    const first = setup({ checkSession: () => pending.promise }, shared);
    const limited = panel(async () => {
      throw new RefreshBackoff(120_000);
    });
    const second = setup({}, shared);
    first.refresher.add('a', panel());
    second.refresher.add('b', limited);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(limited.load).toHaveBeenCalledOnce();
    first.refresher.stop();
    pending.resolve();
    await vi.advanceTimersByTimeAsync(15_000);
    const later = setup({}, shared);
    later.refresher.add('c', panel());
    await vi.advanceTimersByTimeAsync(103_999);
    expect(later.checkSession).not.toHaveBeenCalled();
    later.refresher.stop();
    expect(limited.load).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(limited.load).toHaveBeenCalledTimes(2);
    second.refresher.stop();
  });

  it('waits for each cycle to finish before scheduling the next and stops cleanly', async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const slow = panel(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const { refresher } = setup();
    refresher.add('a', slow);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(slow.load).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(slow.load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(slow.load).toHaveBeenCalledTimes(2);
    refresher.stop();
    finish();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(slow.load).toHaveBeenCalledTimes(2);
  });

  it('keeps requests bounded when many panels are open', async () => {
    vi.useFakeTimers();
    const panels = Array.from({ length: 10 }, () => panel());
    const { refresher, checkSession } = setup();
    panels.forEach((item, index) => refresher.add(String(index), item));
    // Cycles start at 0, 15, 30, 45 and 60 seconds.
    await vi.advanceTimersByTimeAsync(60_000);
    const loads = panels.reduce((sum, item) => sum + item.load.mock.calls.length, 0);
    expect(checkSession).toHaveBeenCalledTimes(10);
    expect(loads).toBe(5 * MAX_PANELS_PER_CYCLE);
    // Panels are refreshed in turn, the one waiting longest first.
    for (const item of panels) expect(item.load.mock.calls.length).toBeGreaterThan(0);
    refresher.stop();
  });

  it('shows results only after the second session check passes', async () => {
    vi.useFakeTimers();
    const first = panel();
    let checks = 0;
    const { refresher } = setup({
      checkSession: async () => {
        if (++checks === 2) throw new Error('session changed');
      },
    });
    refresher.add('a', first);
    await vi.advanceTimersByTimeAsync(0);
    expect(first.load).toHaveBeenCalledTimes(1);
    expect(first.show).not.toHaveBeenCalled();
    expect(first.fail).toHaveBeenCalledTimes(1);
    refresher.stop();
  });

  it('stops all requests until the retry time after a rate limit, then resumes', async () => {
    vi.useFakeTimers();
    let limited = true;
    const panels = Array.from({ length: 4 }, () =>
      panel(async () => {
        if (limited) throw new RefreshBackoff(120_000);
      }),
    );
    const { refresher, checkSession } = setup();
    panels.forEach((item, index) => refresher.add(String(index), item));
    await vi.advanceTimersByTimeAsync(0);
    const calls = checkSession.mock.calls.length;
    expect(calls).toBe(1);
    // The refusal stands for every panel, including the ones not asked yet.
    for (const item of panels) expect(item.fail).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(119_999);
    expect(checkSession).toHaveBeenCalledTimes(calls);
    limited = false;
    await vi.advanceTimersByTimeAsync(1);
    expect(checkSession).toHaveBeenCalledTimes(calls + 2);
    for (const item of panels.slice(1)) expect(item.show).toHaveBeenCalledOnce();
    expect(panels[0]!.show).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(panels[0]!.show).toHaveBeenCalledTimes(1);
    refresher.stop();
  });

  it('backs off exponentially without a retry time, including for session outages', async () => {
    vi.useFakeTimers();
    const sessionCalls: number[] = [];
    const { refresher } = setup({
      checkSession: async () => {
        sessionCalls.push(Date.now());
        throw new RefreshBackoff();
      },
    });
    refresher.add('a', panel());
    await vi.advanceTimersByTimeAsync(300_000);
    const start = sessionCalls[0]!;
    expect(sessionCalls.map((at) => (at - start) / 1000)).toEqual([0, 15, 45, 105, 225]);
    refresher.stop();
  });

  it('shares pacing and backoff between tabs', async () => {
    vi.useFakeTimers();
    const shared = storage();
    const tabs = Array.from({ length: 3 }, () => {
      const item = panel();
      const { refresher } = setup({}, shared);
      refresher.add('a', item);
      return { refresher, item };
    });
    await vi.advanceTimersByTimeAsync(60_000);
    // Three tabs make no more requests together than one tab would.
    expect(tabs.reduce((sum, tab) => sum + tab.item.load.mock.calls.length, 0)).toBeLessThanOrEqual(
      5,
    );
    for (const tab of tabs) tab.refresher.stop();

    // A rate limit seen by one tab holds back a tab that opens afterwards.
    const limited = setup(
      {
        checkSession: async () => {
          throw new RefreshBackoff(600_000);
        },
      },
      shared,
    );
    limited.refresher.add('a', panel());
    await vi.advanceTimersByTimeAsync(15_000);
    limited.refresher.stop();
    const later = setup({}, shared);
    later.refresher.add('a', panel());
    await vi.advanceTimersByTimeAsync(300_000);
    expect(later.checkSession).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(later.checkSession).toHaveBeenCalled();
    later.refresher.stop();
  });

  it('retries after a failure of one panel and cancels a pending timer', async () => {
    vi.useFakeTimers();
    const broken = panel();
    broken.load.mockRejectedValueOnce(new Error('invalid reviews'));
    const { refresher } = setup();
    refresher.add('a', broken);
    await vi.advanceTimersByTimeAsync(0);
    expect(broken.fail).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(broken.load).toHaveBeenCalledTimes(2);
    expect(broken.show).toHaveBeenCalledTimes(1);
    refresher.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(broken.load).toHaveBeenCalledTimes(2);
  });

  it('does not request anything when the dashboard is no longer valid', async () => {
    vi.useFakeTimers();
    const { refresher, checkSession } = setup({ valid: () => false });
    refresher.add('a', panel());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(checkSession).not.toHaveBeenCalled();
    refresher.stop();
  });

  it('aborts an in-flight cycle only when the last panel is removed', async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const resolvers: Array<() => void> = [];
    const recovered = vi.fn();
    const checkSession = vi.fn(
      (signal: AbortSignal) =>
        new Promise<void>((resolve) => {
          signals.push(signal);
          resolvers.push(resolve);
        }),
    );
    const { refresher } = setup({ checkSession, recovered });

    // Closing the only panel aborts the active cycle and prevents later steps or retries.
    const first = panel();
    const removeFirst = refresher.add('a', first);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(false);
    removeFirst();
    expect(signals[0]!.aborted).toBe(true);
    resolvers.shift()!();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(first.load).not.toHaveBeenCalled();
    expect(first.fail).not.toHaveBeenCalled();
    expect(recovered).not.toHaveBeenCalled();
    expect(checkSession).toHaveBeenCalledTimes(1);

    // Removing one of two open panels keeps the active cycle running for the remaining panel.
    const second = panel();
    const third = panel();
    const removeSecond = refresher.add('b', second);
    refresher.add('c', third);
    expect(signals).toHaveLength(2);
    removeSecond();
    expect(signals[1]!.aborted).toBe(false);
    resolvers.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(signals).toHaveLength(3);
    resolvers.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(second.load).not.toHaveBeenCalled();
    expect(third.load).toHaveBeenCalledTimes(1);
    expect(third.show).toHaveBeenCalledTimes(1);
    expect(recovered).toHaveBeenCalledTimes(1);
    refresher.stop();
  });
});

describe('parseRetryAfter', () => {
  it('reads seconds and dates and ignores anything else', () => {
    expect(parseRetryAfter('120')).toBe(120_000);
    expect(parseRetryAfter(new Date(Date.now() + 60_000).toUTCString())).toBeGreaterThan(55_000);
    expect(parseRetryAfter('99999999')).toBe(3_600_000);
    expect(parseRetryAfter('soon')).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();
  });
});

it('loads a newly opened panel before repeating reads in the last cycle before expiry', async () => {
  vi.useFakeTimers();
  const expires = Date.now() + 25_000;
  const { refresher } = setup({ valid: () => Date.now() < expires });
  const items = [panel(), panel(), panel()];
  items.forEach((item, i) => refresher.add(String(i), item));
  await vi.advanceTimersByTimeAsync(1_000);
  const extra = panel();
  refresher.add('extra', extra);
  await vi.advanceTimersByTimeAsync(24_000);
  expect(extra.show).toHaveBeenCalledOnce();
  expect(items.map((item) => item.show.mock.calls.length)).toEqual([2, 2, 1]);
  refresher.stop();
});

it.each(['close', 'stop'])(
  'supports %s without AbortSignal.any and releases completed listeners',
  async (action) => {
    vi.useFakeTimers();
    vi.stubGlobal('AbortSignal', { any: undefined });
    const { refresher } = setup();
    const pending = deferred<() => void>();
    const load = vi.fn((_signal: AbortSignal) => pending.promise);
    const complete = vi.fn(async (_signal: AbortSignal) => vi.fn());
    const remove = refresher.add('first', { load: complete, fail: vi.fn() });
    const close = refresher.add('second', { load, fail: vi.fn() });
    await vi.advanceTimersByTimeAsync(0);
    expect(load).toHaveBeenCalledOnce();
    const signal = load.mock.calls[0]![0];
    expect(signal.aborted).toBe(false);
    if (action === 'close') close();
    else refresher.stop();
    expect(signal.aborted).toBe(true);
    remove();
    expect(complete.mock.calls[0]![0].aborted).toBe(false);
    pending.reject(new Error('cancelled'));
    await vi.advanceTimersByTimeAsync(0);
    refresher.stop();
  },
);
