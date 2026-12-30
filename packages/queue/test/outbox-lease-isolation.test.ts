import { describe, expect, it, vi } from 'vitest';
import { QueueError, type Reference } from '../src/protocol.js';
import { OutboxDispatcher, type OutboxLease, type OutboxStore } from '../src/outbox-dispatcher.js';

const claimedLease: OutboxLease = {
  reference: { version: 1, id: 'claimed-reference' },
  tenantId: 'tenant-a',
  owner: 'owner-a',
  epoch: '9007199254740993',
  attempt: 3,
};

function setup(claimed: OutboxLease[] = [claimedLease]) {
  const store = {
    claim: vi.fn<OutboxStore['claim']>().mockResolvedValue(claimed),
    confirm: vi.fn<OutboxStore['confirm']>().mockResolvedValue(true),
    defer: vi.fn<OutboxStore['defer']>().mockResolvedValue(true),
  };
  const queue = { send: vi.fn<(reference: Reference, signal?: AbortSignal) => Promise<void>>() };
  return { store, queue };
}

describe('outbox lease isolation', () => {
  it('keeps the claimed reference and lease metadata when the sender mutates its argument on success', async () => {
    const { store, queue } = setup();
    queue.send.mockImplementation(async (reference) => {
      reference.id = 'sender-mutated';
    });

    const result = await new OutboxDispatcher(store, queue).dispatchOnce();

    expect(store.confirm).toHaveBeenCalledExactlyOnceWith(
      {
        reference: { version: 1, id: 'claimed-reference' },
        tenantId: 'tenant-a',
        owner: 'owner-a',
        epoch: '9007199254740993',
        attempt: 3,
      },
      expect.any(AbortSignal),
    );
    expect(store.defer).not.toHaveBeenCalled();
    expect(result).toMatchObject({ queued: 1, recoverable: 0 });
  });

  it('settles the copied lease after the store reuses its batch during a delayed failed send', async () => {
    const batch = [claimedLease];
    const { store, queue } = setup(batch);
    let startSend!: () => void;
    let finishSend!: () => void;
    const sending = new Promise<void>((resolve) => {
      startSend = resolve;
    });
    const sendResult = new Promise<void>((_resolve, reject) => {
      finishSend = () => reject(new QueueError('send', 'unknown', 'transport'));
    });
    queue.send.mockImplementation(async (reference) => {
      reference.id = 'sender-mutated';
      startSend();
      await sendResult;
    });

    const resultPromise = new OutboxDispatcher(store, queue).dispatchOnce();
    await sending;
    batch[0] = {
      ...claimedLease,
      reference: { version: 1, id: 'reused-reference' },
      tenantId: 'tenant-b',
      owner: 'owner-b',
      epoch: '2',
    };
    finishSend();
    const result = await resultPromise;

    expect(store.defer).toHaveBeenCalledExactlyOnceWith(
      {
        reference: { version: 1, id: 'claimed-reference' },
        tenantId: 'tenant-a',
        owner: 'owner-a',
        epoch: '9007199254740993',
        attempt: 3,
      },
      { delayMs: 4000, outcome: 'unknown' },
      expect.any(AbortSignal),
    );
    expect(store.confirm).not.toHaveBeenCalled();
    expect(result).toMatchObject({ deferred: 1, recoverable: 0 });
  });

  it('treats a mismatched targeted claim as a recoverable store contract failure', async () => {
    const { store, queue } = setup([
      { ...claimedLease, reference: { version: 1, id: 'different-reference' } },
    ]);
    const target = { version: 1 as const, id: 'requested-reference' };

    const result = await new OutboxDispatcher(store, queue).dispatchOnce({ reference: target });

    expect(store.claim).toHaveBeenCalledWith(
      expect.objectContaining({ reference: target, limit: 1 }),
      expect.any(AbortSignal),
    );
    expect(queue.send).not.toHaveBeenCalled();
    expect(store.confirm).not.toHaveBeenCalled();
    expect(store.defer).not.toHaveBeenCalled();
    expect(result).toMatchObject({ claimed: 1, recoverable: 1, unavailable: true });
  });
});
