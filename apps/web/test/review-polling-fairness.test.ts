import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createReviewRefresher,
  MAX_PANELS_PER_CYCLE,
  RefreshBackoff,
  type RefreshPanel,
} from '../app/dashboard/[tenantId]/review-polling';

afterEach(() => {
  vi.useRealTimers();
});

function panel(load?: (signal: AbortSignal) => Promise<void>) {
  const show = vi.fn();
  const value: RefreshPanel = {
    load: vi.fn(async (signal: AbortSignal) => {
      await load?.(signal);
      return show;
    }),
    fail: vi.fn(),
  };
  return { ...value, show };
}

describe('review polling fairness', () => {
  it('keeps loaded panels moving while admitting a full batch of new panels each cycle', async () => {
    vi.useFakeTimers();
    const refresher = createReviewRefresher({
      tenantId: 'fairness',
      checkSession: async () => {},
      valid: () => true,
      storage: { getItem: () => null, setItem: () => {} },
    });
    const existing = panel();
    refresher.add('existing', existing);
    await vi.advanceTimersByTimeAsync(0);

    const arrivals = Array.from({ length: 4 }, () =>
      Array.from({ length: MAX_PANELS_PER_CYCLE }, () => panel()),
    );
    const groups: ReturnType<typeof panel>[][] = [];
    for (let cycle = 0; cycle < arrivals.length; cycle++) {
      const group = arrivals[cycle]!;
      groups.push(group);
      group.forEach((item, index) => refresher.add(`${cycle}-${index}`, item));
      await vi.advanceTimersByTimeAsync(15_000);
    }

    expect(existing.show.mock.calls.length).toBeGreaterThan(1);
    expect(groups.flat().some((item) => item.show.mock.calls.length > 0)).toBe(true);
    expect(groups[0]!.some((item) => item.show.mock.calls.length > 0)).toBe(true);
    refresher.stop();
  });

  it('isolates a refused panel so other panels continue making progress', async () => {
    vi.useFakeTimers();
    const refresher = createReviewRefresher({
      tenantId: 'refusal',
      checkSession: async () => {},
      valid: () => true,
      storage: { getItem: () => null, setItem: () => {} },
    });
    const refused = panel(async () => {
      throw new RefreshBackoff(30_000);
    });
    const healthy = panel();
    refresher.add('refused', refused);
    refresher.add('healthy', healthy);
    await vi.advanceTimersByTimeAsync(0);
    expect(refused.fail).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(healthy.show).toHaveBeenCalled();
    refresher.stop();
  });

  it('treats a reopened ID as a new registration and withholds data after a failed closing session check', async () => {
    vi.useFakeTimers();
    let checks = 0;
    const refresher = createReviewRefresher({
      tenantId: 'reopened',
      checkSession: async () => {
        checks++;
        if (checks === 4) throw new Error('session changed');
      },
      valid: () => true,
      storage: { getItem: () => null, setItem: () => {} },
    });
    const old = panel();
    const replacement = panel();
    const close = refresher.add('same-id', old);
    await vi.advanceTimersByTimeAsync(0);
    expect(old.show).toHaveBeenCalledOnce();
    close();
    refresher.add('same-id', replacement);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(replacement.load).toHaveBeenCalled();
    expect(replacement.show).not.toHaveBeenCalled();
    refresher.stop();
  });

  it('aborts an in-flight load when stopped and never shows its late result', async () => {
    vi.useFakeTimers();
    let resolve!: () => void;
    let receivedSignal!: AbortSignal;
    const pending = new Promise<void>((done) => {
      resolve = done;
    });
    const item = panel((signal) => {
      receivedSignal = signal;
      return pending;
    });
    const refresher = createReviewRefresher({
      tenantId: 'stop',
      checkSession: async () => {},
      valid: () => true,
      storage: { getItem: () => null, setItem: () => {} },
    });
    refresher.add('loading', item);
    await vi.advanceTimersByTimeAsync(0);
    refresher.stop();
    resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(receivedSignal.aborted).toBe(true);
    expect(item.show).not.toHaveBeenCalled();
  });
});
