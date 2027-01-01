import { describe, expect, it, vi } from 'vitest';
import type { Reference } from '../src/protocol.js';
import {
  OutboxDispatcher,
  type OutboxDispatchEvent,
  type OutboxLease,
  type OutboxStore,
} from '../src/outbox-dispatcher.js';

function makeLease(id: string, overrides: Partial<OutboxLease> = {}): OutboxLease {
  return {
    reference: { version: 1, id },
    tenantId: '2a361a59-2f80-4cff-ae5c-ae575ab6caa0',
    owner: 'owner-a',
    epoch: '9007199254740993',
    attempt: 1,
    ...overrides,
  };
}

function setup() {
  const store = {
    claim: vi.fn<OutboxStore['claim']>(),
    confirm: vi.fn<OutboxStore['confirm']>().mockResolvedValue(true),
    defer: vi.fn<OutboxStore['defer']>().mockResolvedValue(true),
  };
  const queue = {
    send: vi
      .fn<(reference: Reference, signal?: AbortSignal) => Promise<void>>()
      .mockResolvedValue(),
  };
  const events: Readonly<OutboxDispatchEvent>[] = [];
  return { store, queue, events };
}

describe('outbox claim batch integrity', () => {
  it('rejects a sparse hole after a valid row before launching any send', async () => {
    const { store, queue, events } = setup();
    const sparse = new Array<OutboxLease>(2);
    sparse[0] = makeLease('ref-valid');
    store.claim.mockResolvedValueOnce(sparse);

    const dispatcher = new OutboxDispatcher(store, queue, {
      batchSize: 4,
      concurrency: 2,
      onEvent: (event) => events.push(event),
    });
    const result = await dispatcher.dispatchOnce();

    expect(result).toEqual({
      claimed: 2,
      queued: 0,
      deferred: 0,
      stale: 0,
      recoverable: 2,
      unavailable: true,
    });
    expect(queue.send).not.toHaveBeenCalled();
    expect(store.confirm).not.toHaveBeenCalled();
    expect(store.defer).not.toHaveBeenCalled();
    expect(events).toEqual([
      { phase: 'claim', outcome: 'failed', reason: 'store', durationMs: expect.any(Number) },
    ]);
    expect(JSON.stringify(events)).not.toContain('ref-valid');
  });

  it('rejects overclaims without inspecting entries, including targeted overclaims', async () => {
    const { store, queue, events } = setup();
    const inspected = vi.fn();
    const overclaim = Array.from({ length: 3 }, () => makeLease('ref-hidden'));
    Object.defineProperty(overclaim, 2, {
      enumerable: true,
      get() {
        inspected();
        throw new Error('excess entry must not be inspected');
      },
    });
    store.claim.mockResolvedValueOnce(overclaim);

    const dispatcher = new OutboxDispatcher(store, queue, {
      batchSize: 2,
      concurrency: 2,
      onEvent: (event) => events.push(event),
    });
    const batchResult = await dispatcher.dispatchOnce();

    expect(batchResult).toEqual({
      claimed: 3,
      queued: 0,
      deferred: 0,
      stale: 0,
      recoverable: 3,
      unavailable: true,
    });
    expect(inspected).not.toHaveBeenCalled();
    expect(queue.send).not.toHaveBeenCalled();
    expect(store.confirm).not.toHaveBeenCalled();
    expect(store.defer).not.toHaveBeenCalled();
    expect(events).toEqual([
      { phase: 'claim', outcome: 'failed', reason: 'store', durationMs: expect.any(Number) },
    ]);

    events.length = 0;
    const targetedOverclaim = [makeLease('ref-target'), makeLease('ref-extra')];
    Object.defineProperty(targetedOverclaim, 1, {
      enumerable: true,
      get() {
        inspected();
        throw new Error('targeted excess entry must not be inspected');
      },
    });
    store.claim.mockResolvedValueOnce(targetedOverclaim);

    const targetedResult = await dispatcher.dispatchOnce({
      reference: { version: 1, id: 'ref-target' },
    });

    expect(targetedResult).toEqual({
      claimed: 2,
      queued: 0,
      deferred: 0,
      stale: 0,
      recoverable: 2,
      unavailable: true,
    });
    expect(inspected).not.toHaveBeenCalled();
    expect(queue.send).not.toHaveBeenCalled();
    expect(events).toEqual([
      { phase: 'claim', outcome: 'failed', reason: 'store', durationMs: expect.any(Number) },
    ]);
  });

  it('rejects conflicting leases for the same reference within one claim batch', async () => {
    const { store, queue, events } = setup();
    const first = makeLease('ref-dup', { owner: 'owner-1', epoch: '1', attempt: 1 });
    const second = makeLease('ref-dup', { owner: 'owner-2', epoch: '2', attempt: 2 });
    store.claim.mockResolvedValueOnce([first, second]);

    const dispatcher = new OutboxDispatcher(store, queue, {
      batchSize: 4,
      concurrency: 2,
      onEvent: (event) => events.push(event),
    });
    const result = await dispatcher.dispatchOnce();

    expect(result).toEqual({
      claimed: 2,
      queued: 0,
      deferred: 0,
      stale: 0,
      recoverable: 2,
      unavailable: true,
    });
    expect(queue.send).not.toHaveBeenCalled();
    expect(store.confirm).not.toHaveBeenCalled();
    expect(store.defer).not.toHaveBeenCalled();
    expect(events).toEqual([
      { phase: 'claim', outcome: 'failed', reason: 'store', durationMs: expect.any(Number) },
    ]);
    expect(JSON.stringify(events)).not.toContain('ref-dup');
    expect(JSON.stringify(events)).not.toContain('owner-1');
  });

  it('releases worker capacity after an invalid batch so a later valid pass uses all slots', async () => {
    const { store, queue, events } = setup();
    const sparse = new Array<OutboxLease>(2);
    sparse[0] = makeLease('ref-before-hole');
    store.claim.mockResolvedValueOnce(sparse);

    const dispatcher = new OutboxDispatcher(store, queue, {
      batchSize: 4,
      concurrency: 2,
      onEvent: (event) => events.push(event),
    });

    const invalid = await dispatcher.dispatchOnce();
    expect(invalid).toMatchObject({ claimed: 2, recoverable: 2, unavailable: true });

    const validBatch = [makeLease('ref-1'), makeLease('ref-2')];
    store.claim.mockResolvedValueOnce(validBatch);
    let running = 0;
    let maxRunning = 0;
    const releases: Array<() => void> = [];
    queue.send.mockImplementation(async () => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      await new Promise<void>((resolve) => releases.push(resolve));
      running--;
    });

    const validPromise = dispatcher.dispatchOnce();
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    expect(maxRunning).toBe(2);
    releases.forEach((release) => release());

    const valid = await validPromise;
    expect(valid).toEqual({
      claimed: 2,
      queued: 2,
      deferred: 0,
      stale: 0,
      recoverable: 0,
      unavailable: false,
    });
  });

  it('captures a detached batch and preserves legitimate redelivery across passes and targeted claims', async () => {
    const { store, queue } = setup();
    const reference: Reference = { version: 1, id: 'ref-redeliver' };
    const initialBatch = [makeLease(reference.id, { epoch: '10', attempt: 1 })];
    let releaseSend!: () => void;
    const sendStarted = new Promise<void>((resolve) => {
      queue.send.mockImplementationOnce(async (sent) => {
        resolve();
        await new Promise<void>((done) => {
          releaseSend = done;
        });
        sent.id = 'mutated-by-sender';
      });
    });

    store.claim.mockResolvedValueOnce(initialBatch);
    const dispatcher = new OutboxDispatcher(store, queue, { batchSize: 4, concurrency: 2 });
    const firstPass = dispatcher.dispatchOnce();
    await sendStarted;
    initialBatch[0]!.reference.id = 'mutated-by-store';
    initialBatch[0]!.epoch = '999';
    releaseSend();
    expect((await firstPass).queued).toBe(1);
    expect(store.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ reference, epoch: '10', attempt: 1 }),
      expect.any(AbortSignal),
    );

    store.claim.mockResolvedValueOnce([makeLease(reference.id, { epoch: '11', attempt: 2 })]);
    const secondPass = await dispatcher.dispatchOnce();
    expect(secondPass.queued).toBe(1);

    store.claim.mockResolvedValueOnce([makeLease(reference.id, { epoch: '12', attempt: 3 })]);
    const targetedPass = await dispatcher.dispatchOnce({ reference });
    expect(targetedPass.queued).toBe(1);
    expect(queue.send).toHaveBeenCalledTimes(3);
  });
});
