import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Reference } from '../src/protocol.js';
import { OutboxDispatcher, type OutboxLease, type OutboxStore } from '../src/outbox-dispatcher.js';

function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function lease(id: string): OutboxLease {
  return {
    reference: { version: 1, id },
    tenantId: 'fixture-tenant',
    owner: 'fixture-owner',
    epoch: '1',
    attempt: 1,
  };
}

class RecordingStore implements OutboxStore {
  readonly leases = new Map<string, OutboxLease>();
  readonly confirmed = new Set<string>();
  readonly confirmGates = new Map<string, ReturnType<typeof gate>>();
  readonly confirmEntered = new Map<string, ReturnType<typeof gate>>();
  readonly claimed = new Set<string>();
  unavailableNextClaim = false;
  expired = false;

  constructor(private readonly ids: string[]) {
    for (const id of ids) this.leases.set(id, lease(id));
  }

  async claim({ reference, limit }: Parameters<OutboxStore['claim']>[0]) {
    if (this.unavailableNextClaim) {
      this.unavailableNextClaim = false;
      throw new Error('fixture claim unavailable');
    }
    const candidates = this.ids.filter(
      (id) =>
        !this.confirmed.has(id) &&
        (!reference || reference.id === id) &&
        (this.expired || !this.claimed.has(id)),
    );
    const selected = candidates.slice(0, limit);
    selected.forEach((id) => this.claimed.add(id));
    return selected.map((id) => ({ ...this.leases.get(id)! }));
  }

  async confirm(lease: OutboxLease, signal?: AbortSignal): Promise<boolean> {
    const id = lease.reference.id;
    const held = this.confirmGates.get(id);
    if (held) {
      this.confirmEntered.get(id)?.release();
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => reject(new Error('confirmation aborted'));
        signal?.addEventListener('abort', onAbort, { once: true });
        void held.promise.then(() => {
          signal?.removeEventListener('abort', onAbort);
          if (signal?.aborted) reject(new Error('confirmation aborted'));
          else resolve();
        });
      });
    }
    this.confirmed.add(id);
    this.claimed.add(id);
    return true;
  }

  async defer(): Promise<boolean> {
    throw new Error('these scenarios do not defer');
  }

  expireOutstanding(): void {
    this.expired = true;
    this.claimed.clear();
  }
}

function recordingQueue() {
  const sent: string[] = [];
  let running = 0;
  let peak = 0;
  let hold: ReturnType<typeof gate> | undefined;
  let enteredCount = 0;
  let enteredNotify = gate();
  const queue = {
    send: async (reference: Reference, signal?: AbortSignal) => {
      running++;
      peak = Math.max(peak, running);
      sent.push(reference.id);
      enteredCount++;
      enteredNotify.release();
      try {
        if (signal?.aborted) throw new Error('send aborted');
        await hold?.promise;
      } finally {
        running--;
      }
    },
  };
  return {
    queue,
    sent,
    peak: () => peak,
    holdSends: (value: ReturnType<typeof gate> | undefined) => {
      hold = value;
    },
    waitForSends: async (count: number) => {
      while (enteredCount < count) {
        const notified = enteredNotify;
        enteredNotify = gate();
        await notified.promise;
      }
    },
  };
}

describe('outbox partial-capacity recovery', () => {
  it('documents the targeted pass starting before polling in the second scenario', () => {
    const note = readFileSync(
      new URL('../../../docs/architecture/outbox-partial-capacity-recovery.md', import.meta.url),
      'utf8',
    );
    expect(note.replace(/\s+/g, ' ')).toContain(
      'A second ordering starts the targeted pass first, then a polling pass, holds two poll confirmations',
    );
  });

  it('keeps unsent poll leases recoverable when its remaining worker is interrupted', async () => {
    const ids = ['target', 'poll-a', 'poll-b', 'poll-c'];
    const store = new RecordingStore(ids);
    const targetGate = gate();
    const targetEntered = gate();
    const pollGate = gate();
    const pollEntered = gate();
    store.confirmGates.set('target', targetGate);
    store.confirmEntered.set('target', targetEntered);
    store.confirmGates.set('poll-a', pollGate);
    store.confirmEntered.set('poll-a', pollEntered);
    const recorder = recordingQueue();
    const { queue, sent } = recorder;
    const dispatcher = new OutboxDispatcher(store, queue, { concurrency: 2, batchSize: 4 });

    const targetPass = dispatcher.dispatchOnce({ reference: { version: 1, id: 'target' } });
    await targetEntered.promise;
    const pollController = new AbortController();
    const pollPass = dispatcher.dispatchOnce({ signal: pollController.signal });
    await pollEntered.promise;
    expect(sent).toEqual(['target', 'poll-a']);
    pollController.abort();

    const interruptedPoll = await pollPass;
    expect(interruptedPoll).toMatchObject({ claimed: 3, queued: 0, recoverable: 3 });
    expect(store.confirmed).toEqual(new Set());
    targetGate.release();
    expect((await targetPass).queued).toBe(1);
    pollGate.release();
    store.confirmGates.delete('poll-a');

    store.expireOutstanding();
    const freshSendGate = gate();
    recorder.holdSends(freshSendGate);
    const freshPass = new OutboxDispatcher(store, queue, {
      concurrency: 2,
      batchSize: 4,
    }).dispatchOnce();
    await recorder.waitForSends(4);
    expect(recorder.peak()).toBe(2);
    freshSendGate.release();
    const fresh = await freshPass;
    expect(fresh).toMatchObject({ claimed: 3, queued: 3, recoverable: 0 });
    expect(sent).toEqual(['target', 'poll-a', 'poll-a', 'poll-b', 'poll-c']);
    expect(store.confirmed).toEqual(new Set(['target', 'poll-a', 'poll-b', 'poll-c']));
  });

  it('recovers an interrupted targeted pass while polling confirms, and records an unavailable claim', async () => {
    const ids = ['target', 'poll-a', 'poll-b', 'poll-c'];
    const store = new RecordingStore(ids);
    const pollGates = ids.slice(1).map(() => gate());
    const pollEntered = ids.slice(1).map(() => gate());
    for (const [index, id] of ids.slice(1).entries()) {
      store.confirmGates.set(id, pollGates[index]!);
      store.confirmEntered.set(id, pollEntered[index]!);
    }
    const targetGate = gate();
    const targetEntered = gate();
    store.confirmGates.set('target', targetGate);
    store.confirmEntered.set('target', targetEntered);
    const { queue, sent } = recordingQueue();
    const dispatcher = new OutboxDispatcher(store, queue, { concurrency: 3, batchSize: 4 });

    const targetController = new AbortController();
    const targetPass = dispatcher.dispatchOnce({
      reference: { version: 1, id: 'target' },
      signal: targetController.signal,
    });
    await targetEntered.promise;
    const pollPass = dispatcher.dispatchOnce();
    await Promise.all(pollEntered.slice(0, 2).map((entered) => entered.promise));
    expect(sent).toHaveLength(3);
    expect(new Set(sent)).toEqual(new Set(['poll-a', 'poll-b', 'target']));
    targetController.abort();
    expect(await targetPass).toMatchObject({ claimed: 1, queued: 0, recoverable: 1 });

    pollGates.forEach((held) => held.release());
    expect(await pollPass).toMatchObject({ claimed: 3, queued: 3, recoverable: 0 });
    store.expireOutstanding();
    store.unavailableNextClaim = true;
    const unavailable = await new OutboxDispatcher(store, queue, { concurrency: 3 }).dispatchOnce();
    expect(unavailable).toMatchObject({ claimed: 0, queued: 0, recoverable: 0, unavailable: true });
    expect(store.confirmed).toEqual(new Set(['poll-a', 'poll-b', 'poll-c']));
  });
});
