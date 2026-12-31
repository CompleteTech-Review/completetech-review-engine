import { describe, expect, it, vi } from 'vitest';
import { QueueError, type Reference } from '../src/protocol.js';
import { OutboxDispatcher, type OutboxLease, type OutboxStore } from '../src/outbox-dispatcher.js';

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: Deferred<T>['resolve'];
  let reject!: Deferred<T>['reject'];
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeLease(id: string, overrides: Partial<OutboxLease> = {}): OutboxLease {
  return {
    reference: { version: 1, id },
    tenantId: 'tenant-1',
    owner: 'owner-1',
    epoch: '9007199254740993',
    attempt: 1,
    ...overrides,
  };
}

function createRecordingHarness(
  leasesByCall?: (options: { limit: number; reference?: Reference }) => OutboxLease[],
) {
  const claims: Array<{ owner: string; limit: number; leaseMs: number; reference?: Reference }> =
    [];
  const confirms: OutboxLease[] = [];
  const defers: Array<{
    lease: OutboxLease;
    retry: { delayMs: number; outcome: 'failed' | 'unknown' };
  }> = [];
  const sends: Reference[] = [];

  const store: OutboxStore = {
    claim: vi.fn(async (options) => {
      claims.push({
        ...options,
        ...(options.reference ? { reference: { ...options.reference } } : {}),
      });
      if (leasesByCall) return leasesByCall(options);
      if (options.reference) return [makeLease(options.reference.id)];
      return [makeLease('batch-1'), makeLease('batch-2')];
    }),
    confirm: vi.fn(async (lease) => {
      confirms.push({ ...lease, reference: { ...lease.reference } });
      return true;
    }),
    defer: vi.fn(async (lease, retry) => {
      defers.push({ lease: { ...lease, reference: { ...lease.reference } }, retry: { ...retry } });
      return true;
    }),
  };

  const queue = {
    send: vi.fn(async (reference: Reference) => {
      sends.push({ ...reference });
    }),
  };

  return { store, queue, claims, confirms, defers, sends };
}

function expectCounterConservation(result: {
  claimed: number;
  queued: number;
  deferred: number;
  stale: number;
  recoverable: number;
}) {
  expect(result.queued + result.deferred + result.stale + result.recoverable).toBe(result.claimed);
}

describe('outbox pass admission', () => {
  it('captures a changing reference getter once so targeted passes stay targeted with limit 1', async () => {
    const harness = createRecordingHarness();
    const firstSend = deferred<void>();
    const secondSend = deferred<void>();
    const sendGates = [firstSend, secondSend];
    let sendIndex = 0;

    harness.queue.send.mockImplementation(async (reference) => {
      harness.sends.push({ ...reference });
      await sendGates[sendIndex++]?.promise;
    });

    const dispatcher = new OutboxDispatcher(harness.store, harness.queue, {
      concurrency: 2,
      batchSize: 4,
    });

    let referenceReads = 0;
    const options = {
      get reference(): Reference | undefined {
        referenceReads++;
        return referenceReads === 1 ? { version: 1, id: 'target-1' } : undefined;
      },
    };

    const firstPass = dispatcher.dispatchOnce(options as { reference?: Reference });
    await vi.waitFor(() => expect(harness.sends).toHaveLength(1));

    // A second targeted pass must still fit because the first pass reserved only 1 slot.
    const secondPass = dispatcher.dispatchOnce({ reference: { version: 1, id: 'target-2' } });
    await vi.waitFor(() => expect(harness.sends).toHaveLength(2));

    // With both slots occupied, a third pass is rejected without claiming.
    const overloaded = await dispatcher.dispatchOnce({ reference: { version: 1, id: 'target-3' } });
    expect(overloaded).toMatchObject({ claimed: 0, unavailable: true });
    expect(referenceReads).toBe(1);
    expect(harness.claims).toHaveLength(2);
    expect(harness.claims[0]).toMatchObject({
      limit: 1,
      reference: { version: 1, id: 'target-1' },
    });
    expect(harness.claims[1]).toMatchObject({
      limit: 1,
      reference: { version: 1, id: 'target-2' },
    });

    firstSend.resolve();
    secondSend.resolve();

    const [firstResult, secondResult] = await Promise.all([firstPass, secondPass]);
    expect(firstResult).toMatchObject({ claimed: 1, queued: 1, unavailable: false });
    expect(secondResult).toMatchObject({ claimed: 1, queued: 1, unavailable: false });
    expectCounterConservation(firstResult);
    expectCounterConservation(secondResult);
    expect(harness.sends).toEqual([
      { version: 1, id: 'target-1' },
      { version: 1, id: 'target-2' },
    ]);
  });

  it('never turns a changing reference getter from undefined into a targeted reservation or claim mismatch', async () => {
    const harness = createRecordingHarness(() => [makeLease('batch-1'), makeLease('batch-2')]);
    const dispatcher = new OutboxDispatcher(harness.store, harness.queue, {
      concurrency: 2,
      batchSize: 4,
    });

    let referenceReads = 0;
    const options = {
      get reference(): Reference | undefined {
        referenceReads++;
        return referenceReads === 1 ? undefined : { version: 1, id: 'late-target' };
      },
    };

    const result = await dispatcher.dispatchOnce(options as { reference?: Reference });
    expect(referenceReads).toBe(1);
    expect(harness.claims).toHaveLength(1);
    expect(harness.claims[0]!.limit).toBe(4);
    expect(harness.claims[0]!.reference).toBeUndefined();
    expect(result).toMatchObject({ claimed: 2, queued: 2, unavailable: false });
    expectCounterConservation(result);
  });

  it('captures a changing signal getter once before reserving capacity', async () => {
    const harness = createRecordingHarness();
    const dispatcher = new OutboxDispatcher(harness.store, harness.queue, {
      concurrency: 2,
      batchSize: 4,
    });

    let signalReads = 0;
    const preAborted = AbortSignal.abort();
    const options = {
      reference: { version: 1 as const, id: 'target-aborted' },
      get signal(): AbortSignal | undefined {
        signalReads++;
        return signalReads === 1 ? preAborted : undefined;
      },
    };

    const abortedResult = await dispatcher.dispatchOnce(
      options as { reference?: Reference; signal?: AbortSignal },
    );
    expect(signalReads).toBe(1);
    expect(abortedResult).toEqual({
      claimed: 0,
      queued: 0,
      deferred: 0,
      stale: 0,
      recoverable: 0,
      unavailable: true,
    });
    expect(harness.claims).toHaveLength(0);

    // Full capacity remains available on the next pass.
    const nextResult = await dispatcher.dispatchOnce({
      reference: { version: 1, id: 'target-next' },
    });
    expect(nextResult).toMatchObject({ claimed: 1, queued: 1, unavailable: false });
    expectCounterConservation(nextResult);

    // Changing from undefined to an aborted signal after admission must not abort the pass.
    let lateSignalReads = 0;
    const lateSignalResult = await dispatcher.dispatchOnce({
      reference: { version: 1, id: 'target-late-signal' },
      get signal(): AbortSignal | undefined {
        lateSignalReads++;
        return lateSignalReads === 1 ? undefined : AbortSignal.abort();
      },
    } as { reference?: Reference; signal?: AbortSignal });
    expect(lateSignalReads).toBe(1);
    expect(lateSignalResult).toMatchObject({ claimed: 1, queued: 1, unavailable: false });
    expectCounterConservation(lateSignalResult);
  });

  it('releases reserved slots when signal combination throws and keeps full capacity on the next pass', async () => {
    const harness = createRecordingHarness(() => [makeLease('batch-1'), makeLease('batch-2')]);
    const sendGates = [deferred<void>(), deferred<void>()];
    let sendIndex = 0;

    harness.queue.send.mockImplementation(async (reference) => {
      harness.sends.push({ ...reference });
      await sendGates[sendIndex++]?.promise;
    });

    const dispatcher = new OutboxDispatcher(harness.store, harness.queue, {
      concurrency: 2,
      batchSize: 4,
    });

    await expect(
      dispatcher.dispatchOnce({
        reference: { version: 1, id: 'target-invalid-signal' },
        signal: { aborted: false } as unknown as AbortSignal,
      }),
    ).rejects.toThrow(TypeError);
    expect(harness.claims).toHaveLength(0);
    expect(harness.sends).toHaveLength(0);

    // Full capacity (both worker slots) must still be available for a competing batch pass.
    const batchPass = dispatcher.dispatchOnce();
    await vi.waitFor(() => expect(harness.sends).toHaveLength(2));
    expect(harness.claims[0]!.limit).toBe(4);
    expect(harness.claims[0]!.reference).toBeUndefined();

    sendGates.forEach((gate) => gate.resolve());
    const result = await batchPass;
    expect(result).toMatchObject({ claimed: 2, queued: 2, unavailable: false });
    expectCounterConservation(result);
  });

  it('does not leak slots when an option getter throws during admission', async () => {
    const harness = createRecordingHarness();
    const dispatcher = new OutboxDispatcher(harness.store, harness.queue, {
      concurrency: 1,
      batchSize: 2,
    });

    const brokenOptions = {
      get reference(): Reference | undefined {
        throw new Error('getter failure');
      },
    };

    await expect(
      dispatcher.dispatchOnce(brokenOptions as { reference?: Reference }),
    ).rejects.toThrow('getter failure');
    expect(harness.claims).toHaveLength(0);

    const nextResult = await dispatcher.dispatchOnce({
      reference: { version: 1, id: 'after-getter-failure' },
    });
    expect(nextResult).toMatchObject({ claimed: 1, queued: 1, unavailable: false });
    expectCounterConservation(nextResult);
  });

  it('coordinates competing targeted and batch passes while preserving lease fencing and retry semantics', async () => {
    const targetedLease = makeLease('target-1', { epoch: '10', attempt: 2 });
    const batchLeases = [
      makeLease('batch-1', { epoch: '20', attempt: 1 }),
      makeLease('batch-2', { epoch: '21', attempt: 3 }),
    ];
    const harness = createRecordingHarness((options) =>
      options.reference ? [targetedLease] : batchLeases,
    );

    const targetedGate = deferred<void>();
    const batchGate = deferred<void>();

    harness.queue.send.mockImplementation(async (reference) => {
      harness.sends.push({ ...reference });
      if (reference.id === 'target-1') {
        await targetedGate.promise;
        return;
      }
      if (reference.id === 'batch-1') {
        await batchGate.promise;
        throw new QueueError('send', 'unknown', 'transport');
      }
    });

    const dispatcher = new OutboxDispatcher(harness.store, harness.queue, {
      concurrency: 2,
      batchSize: 5,
      initialRetryMs: 1_000,
      maxRetryMs: 10_000,
    });

    const targetedPass = dispatcher.dispatchOnce({ reference: { version: 1, id: 'target-1' } });
    await vi.waitFor(() => expect(harness.sends).toHaveLength(1));

    // One slot remains free, so a batch pass can start with the remaining capacity.
    const batchPass = dispatcher.dispatchOnce();
    await vi.waitFor(() => expect(harness.sends).toHaveLength(2));

    // No slots remain while both passes are in flight.
    const rejected = await dispatcher.dispatchOnce({ reference: { version: 1, id: 'target-2' } });
    expect(rejected).toMatchObject({ claimed: 0, unavailable: true });

    expect(harness.claims[0]).toMatchObject({
      limit: 1,
      reference: { version: 1, id: 'target-1' },
    });
    expect(harness.claims[1]!.limit).toBe(5);
    expect(harness.claims[1]!.reference).toBeUndefined();

    // Mark batch-2 confirmation as stale fence while batch-1 defers with exponential backoff.
    harness.store.confirm = vi.fn(async (lease) => {
      harness.confirms.push({ ...lease, reference: { ...lease.reference } });
      return lease.reference.id === 'target-1';
    });

    targetedGate.resolve();
    batchGate.resolve();

    const [targetedResult, batchResult] = await Promise.all([targetedPass, batchPass]);
    expect(targetedResult).toEqual({
      claimed: 1,
      queued: 1,
      deferred: 0,
      stale: 0,
      recoverable: 0,
      unavailable: false,
    });
    expect(batchResult).toEqual({
      claimed: 2,
      queued: 0,
      deferred: 1,
      stale: 1,
      recoverable: 0,
      unavailable: false,
    });
    expectCounterConservation(targetedResult);
    expectCounterConservation(batchResult);

    expect(harness.defers).toEqual([
      {
        lease: batchLeases[0],
        retry: { delayMs: 1_000, outcome: 'unknown' },
      },
    ]);
    expect(harness.confirms).toHaveLength(2);
    expect(harness.confirms.map((lease) => lease.epoch).sort()).toEqual(['10', '21']);

    // Full capacity is available again after both passes settle.
    harness.queue.send.mockImplementation(async (reference) => {
      harness.sends.push({ ...reference });
    });
    const nextBatch = await dispatcher.dispatchOnce();
    expect(nextBatch.claimed).toBe(2);
    expectCounterConservation(nextBatch);
  });
});
