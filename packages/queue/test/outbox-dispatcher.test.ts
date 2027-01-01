import { describe, expect, it, vi } from 'vitest';
import { QueueError } from '../src/protocol.js';
import {
  OutboxDispatcher,
  type OutboxDispatchEvent,
  type OutboxLease,
  type OutboxStore,
} from '../src/outbox-dispatcher.js';

const lease: OutboxLease = {
  reference: { version: 1, id: 'opaque-reference' },
  tenantId: '2a361a59-2f80-4cff-ae5c-ae575ab6caa0',
  owner: 'owner',
  epoch: '9007199254740993',
  attempt: 1,
};
function setup(leases = [lease]) {
  const store = {
    claim: vi.fn<OutboxStore['claim']>().mockResolvedValue(leases),
    confirm: vi.fn<OutboxStore['confirm']>().mockResolvedValue(true),
    defer: vi.fn<OutboxStore['defer']>().mockResolvedValue(true),
  };
  const queue = { send: vi.fn().mockResolvedValue(undefined) };
  return { store, queue };
}

describe('durable outbox dispatch', () => {
  it('confirms only after a send succeeds and sends only the opaque reference', async () => {
    const { store, queue } = setup();
    queue.send.mockImplementation(async () => {
      expect(store.confirm).not.toHaveBeenCalled();
    });
    const result = await new OutboxDispatcher(store, queue).dispatchOnce({
      reference: lease.reference,
    });
    expect(store.claim).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 1, reference: lease.reference, leaseMs: 30000 }),
      expect.any(AbortSignal),
    );
    expect(queue.send).toHaveBeenCalledExactlyOnceWith(lease.reference, expect.any(AbortSignal));
    expect(store.confirm).toHaveBeenCalledExactlyOnceWith(lease, expect.any(AbortSignal));
    expect(result).toEqual({
      claimed: 1,
      queued: 1,
      deferred: 0,
      stale: 0,
      recoverable: 0,
      unavailable: false,
    });
  });

  it('persists capped exponential backoff after uncertain sends without marking queued', async () => {
    const { store, queue } = setup([{ ...lease, attempt: 60 }]);
    queue.send.mockRejectedValue(new QueueError('send', 'unknown', 'transport'));
    const result = await new OutboxDispatcher(store, queue).dispatchOnce();
    expect(store.defer).toHaveBeenCalledWith(
      { ...lease, attempt: 60 },
      { delayMs: 300000, outcome: 'unknown' },
      expect.any(AbortSignal),
    );
    expect(store.confirm).not.toHaveBeenCalled();
    expect(result.deferred).toBe(1);
    expect(result.queued).toBe(0);
  });

  it('keeps confirmation failures recoverable and reports expired lease fences as stale', async () => {
    const { store, queue } = setup([
      lease,
      {
        ...lease,
        reference: { version: 1, id: 'opaque-reference-2' },
        epoch: '9007199254740994',
      },
    ]);
    store.confirm
      .mockRejectedValueOnce(new Error('private database details'))
      .mockResolvedValueOnce(false);
    const result = await new OutboxDispatcher(store, queue).dispatchOnce();
    expect(result.recoverable).toBe(1);
    expect(result.stale).toBe(1);
    expect(result.queued).toBe(0);
    expect(store.defer).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('private');
  });

  it('bounds simultaneous sends and does not allow overlapping passes', async () => {
    const { store, queue } = setup(
      Array.from({ length: 5 }, (_, index) => ({
        ...lease,
        reference: { version: 1, id: `opaque-reference-${index}` },
        epoch: String(index),
      })),
    );
    let running = 0;
    let max = 0;
    const releases: Array<() => void> = [];
    queue.send.mockImplementation(async () => {
      running++;
      max = Math.max(max, running);
      await new Promise<void>((resolve) => releases.push(resolve));
      running--;
    });
    const dispatcher = new OutboxDispatcher(store, queue, { concurrency: 2 });
    const pending = dispatcher.dispatchOnce();
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    expect((await dispatcher.dispatchOnce()).unavailable).toBe(true);
    releases.shift()!();
    releases.shift()!();
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    releases.shift()!();
    releases.shift()!();
    await vi.waitFor(() => expect(releases).toHaveLength(1));
    releases.shift()!();
    expect((await pending).queued).toBe(5);
    expect(max).toBe(2);
  });

  it('leaves cancelled and not-yet-sent leases recoverable without confirming', async () => {
    const { store, queue } = setup([
      lease,
      { ...lease, reference: { version: 1, id: 'opaque-reference-2' }, epoch: '2' },
    ]);
    const controller = new AbortController();
    queue.send.mockImplementation(async () => {
      controller.abort();
      throw new QueueError('send', 'unknown', 'aborted');
    });
    const result = await new OutboxDispatcher(store, queue, { concurrency: 1 }).dispatchOnce({
      signal: controller.signal,
    });
    expect(queue.send).toHaveBeenCalledOnce();
    expect(store.confirm).not.toHaveBeenCalled();
    expect(store.defer).not.toHaveBeenCalled();
    expect(result.recoverable).toBe(2);
  });

  it('shares fixed worker slots across targeted HTTP passes without waiting', async () => {
    const { store, queue } = setup();
    store.claim.mockImplementation(async ({ reference }) => [
      { ...lease, reference: reference ?? lease.reference },
    ]);
    const releases: Array<() => void> = [];
    queue.send.mockImplementation(() => new Promise<void>((resolve) => releases.push(resolve)));
    const dispatcher = new OutboxDispatcher(store, queue, { concurrency: 2 });
    const first = dispatcher.dispatchOnce({ reference: lease.reference });
    const second = dispatcher.dispatchOnce({ reference: { version: 1, id: 'another' } });
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    const overloaded = await dispatcher.dispatchOnce({ reference: lease.reference });
    expect(overloaded.unavailable).toBe(true);
    expect(store.claim).toHaveBeenCalledTimes(2);
    releases.forEach((release) => release());
    expect((await first).queued).toBe(1);
    expect((await second).queued).toBe(1);
    // Capacity is returned after the pass, including all confirmation work.
    queue.send.mockResolvedValue(undefined);
    expect((await dispatcher.dispatchOnce({ reference: lease.reference })).queued).toBe(1);
  });

  it('honors a pass deadline and stops its polling loop on cancellation', async () => {
    const { store, queue } = setup();
    queue.send.mockImplementation(async (_reference: unknown, signal: AbortSignal) => {
      await new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new Error('private'))),
      );
    });
    const result = await new OutboxDispatcher(store, queue, { deadlineMs: 100 }).dispatchOnce();
    expect(result.recoverable).toBe(1);
    expect(store.confirm).not.toHaveBeenCalled();
    store.claim.mockResolvedValue([]);
    const controller = new AbortController();
    const running = new OutboxDispatcher(store, queue).run(controller.signal);
    await vi.waitFor(() => expect(store.claim).toHaveBeenCalledTimes(2));
    controller.abort();
    await running;
    expect(store.claim).toHaveBeenCalledTimes(2);
  });

  it('redacts store failures, rejects overclaims, and never starts a pre-cancelled pass', async () => {
    const { store, queue } = setup();
    store.claim.mockRejectedValueOnce(new Error('sensitive connection string'));
    const dispatcher = new OutboxDispatcher(store, queue);
    expect((await dispatcher.dispatchOnce()).unavailable).toBe(true);
    store.claim.mockResolvedValue(Array.from({ length: 9 }, () => lease));
    expect((await dispatcher.dispatchOnce()).recoverable).toBe(9);
    expect(queue.send).not.toHaveBeenCalled();
    await dispatcher.dispatchOnce({ signal: AbortSignal.abort() });
    expect(store.claim).toHaveBeenCalledTimes(2);
  });

  it('retains work when retry persistence fails or its fence expired', async () => {
    const { store, queue } = setup([
      lease,
      { ...lease, reference: { version: 1, id: 'opaque-reference-2' }, epoch: '2' },
    ]);
    queue.send.mockRejectedValue(new Error('untrusted provider details'));
    store.defer.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('private'));
    const result = await new OutboxDispatcher(store, queue).dispatchOnce();
    expect(result.stale).toBe(1);
    expect(result.recoverable).toBe(1);
    expect(result.queued).toBe(0);
  });

  it('reports separate monotonic claim, send and confirmation timings with no request identity', async () => {
    const { store, queue } = setup();
    queue.send.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    const events: Readonly<OutboxDispatchEvent>[] = [];
    const result = await new OutboxDispatcher(store, queue, {
      onEvent: (event) => events.push(event),
    }).dispatchOnce();
    expect(result.queued).toBe(1);
    expect(events.map(({ phase, outcome }) => ({ phase, outcome }))).toEqual([
      { phase: 'claim', outcome: 'ok' },
      { phase: 'send', outcome: 'ok' },
      { phase: 'confirm', outcome: 'ok' },
    ]);
    for (const event of events) {
      expect(Object.keys(event).sort()).toEqual(['durationMs', 'outcome', 'phase']);
      expect(Object.isFrozen(event)).toBe(true);
      expect(Number.isFinite(event.durationMs)).toBe(true);
      expect(event.durationMs).toBeGreaterThanOrEqual(0);
    }
    expect(events[1]!.durationMs).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(events)).not.toContain(lease.tenantId);
    expect(JSON.stringify(events)).not.toContain(lease.reference.id);
  });

  it('distinguishes uncertain queue sends from unavailable confirmation after a successful send', async () => {
    const { store, queue } = setup();
    const events: Readonly<OutboxDispatchEvent>[] = [];
    const dispatcher = new OutboxDispatcher(store, queue, {
      onEvent: (event) => events.push(event),
    });
    queue.send.mockRejectedValueOnce(new QueueError('send', 'unknown', 'timeout'));
    expect((await dispatcher.dispatchOnce()).deferred).toBe(1);
    expect(events.map(({ durationMs: _duration, ...event }) => event)).toEqual([
      { phase: 'claim', outcome: 'ok' },
      { phase: 'send', outcome: 'unknown', reason: 'timeout' },
      { phase: 'defer', outcome: 'ok' },
    ]);
    events.length = 0;
    store.confirm.mockRejectedValueOnce(new Error('private PostgreSQL detail'));
    const second = await dispatcher.dispatchOnce();
    expect(second.recoverable).toBe(1);
    expect(second.queued).toBe(0);
    expect(events.map(({ durationMs: _duration, ...event }) => event)).toEqual([
      { phase: 'claim', outcome: 'ok' },
      { phase: 'send', outcome: 'ok' },
      { phase: 'confirm', outcome: 'unavailable', reason: 'store' },
    ]);
    expect(JSON.stringify(events)).not.toContain('private');
  });

  it('labels failed sends, stale confirmation and retry fences, and retry-store failure separately', async () => {
    const { store, queue } = setup();
    const events: Readonly<OutboxDispatchEvent>[] = [];
    const dispatcher = new OutboxDispatcher(store, queue, {
      onEvent: (event) => events.push(event),
    });
    queue.send.mockRejectedValueOnce(new QueueError('send', 'failed', 'aborted'));
    store.defer.mockResolvedValueOnce(false);
    expect((await dispatcher.dispatchOnce()).stale).toBe(1);
    expect(events[1]).toMatchObject({ phase: 'send', outcome: 'failed', reason: 'aborted' });
    expect(events[2]).toMatchObject({ phase: 'defer', outcome: 'stale' });
    events.length = 0;
    queue.send.mockRejectedValueOnce(new Error('private provider detail'));
    store.defer.mockRejectedValueOnce(new Error('private retry detail'));
    expect((await dispatcher.dispatchOnce()).recoverable).toBe(1);
    expect(events[1]).toMatchObject({ phase: 'send', outcome: 'unknown', reason: 'transport' });
    expect(events[2]).toMatchObject({ phase: 'defer', outcome: 'unavailable', reason: 'store' });
    events.length = 0;
    store.confirm.mockResolvedValueOnce(false);
    expect((await dispatcher.dispatchOnce()).stale).toBe(1);
    expect(events[2]).toMatchObject({ phase: 'confirm', outcome: 'stale' });
  });

  it('reports unavailable claims and store contract failure without sending or leaking diagnostics', async () => {
    const { store, queue } = setup();
    const events: Readonly<OutboxDispatchEvent>[] = [];
    const dispatcher = new OutboxDispatcher(store, queue, {
      onEvent: (event) => events.push(event),
    });
    store.claim.mockRejectedValueOnce(new Error('private connection string'));
    expect((await dispatcher.dispatchOnce()).unavailable).toBe(true);
    expect(events).toEqual([
      { phase: 'claim', outcome: 'unavailable', reason: 'store', durationMs: expect.any(Number) },
    ]);
    events.length = 0;
    store.claim.mockResolvedValueOnce(Array.from({ length: 9 }, () => lease));
    expect((await dispatcher.dispatchOnce()).unavailable).toBe(true);
    expect(events).toEqual([
      { phase: 'claim', outcome: 'failed', reason: 'store', durationMs: expect.any(Number) },
    ]);
    expect(queue.send).not.toHaveBeenCalled();
    expect(JSON.stringify(events)).not.toContain('private');
  });

  it('isolates both throwing and asynchronously rejecting observers from durable completion', async () => {
    for (const onEvent of [
      vi.fn(() => {
        throw new Error('private observer failure');
      }),
      vi.fn(async () => {
        throw new Error('private asynchronous observer failure');
      }),
    ]) {
      const { store, queue } = setup();
      const result = await new OutboxDispatcher(store, queue, { onEvent }).dispatchOnce();
      await new Promise((resolve) => setImmediate(resolve));
      expect(result).toMatchObject({ queued: 1, unavailable: false, recoverable: 0 });
      expect(queue.send).toHaveBeenCalledOnce();
      expect(store.confirm).toHaveBeenCalledOnce();
      expect(onEvent).toHaveBeenCalledTimes(3);
    }
  });

  it('keeps malformed queue error metadata bounded and does not report phases never attempted', async () => {
    const { store, queue } = setup();
    const events: Readonly<OutboxDispatchEvent>[] = [];
    const dispatcher = new OutboxDispatcher(store, queue, {
      onEvent: (event) => events.push(event),
    });
    queue.send.mockRejectedValueOnce(
      Object.assign(new QueueError('send', 'unknown', 'transport'), {
        outcome: 'private outcome',
        reason: 'private reason',
      }),
    );
    expect((await dispatcher.dispatchOnce()).deferred).toBe(1);
    expect(events[1]).toMatchObject({ phase: 'send', outcome: 'unknown', reason: 'transport' });
    expect(JSON.stringify(events)).not.toContain('private');
    events.length = 0;
    await dispatcher.dispatchOnce({ signal: AbortSignal.abort() });
    expect(events).toEqual([]);
  });

  it('rejects unbounded resource and timing configurations', () => {
    const { store, queue } = setup();
    for (const options of [
      { batchSize: 101 },
      { concurrency: 9 },
      { pollMs: 0 },
      { leaseMs: 1000, deadlineMs: 1000 },
      { maxRetryMs: 100, initialRetryMs: 101 },
      { batchSize: 1, concurrency: 2 },
      { deadlineMs: 1.5 },
    ])
      expect(() => new OutboxDispatcher(store, queue, options)).toThrow(
        'Invalid outbox dispatcher configuration',
      );
  });
});
