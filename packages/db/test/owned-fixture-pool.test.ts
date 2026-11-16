import { describe, expect, it, vi } from 'vitest';
import { startDisposablePostgres } from './support/disposable-postgres.js';
import { FixtureCleanupOutcome, ProcessEvidence } from './support/disposable-postgres.js';
import { OwnedFixturePool } from './support/owned-fixture-pool.js';
import { Pool, type PoolClient } from 'pg';

function completedProcess(): ProcessEvidence {
  const evidence = new ProcessEvidence([]);
  for (const key of Object.keys(evidence.observed) as (keyof typeof evidence.observed)[])
    evidence.event(key);
  return evidence;
}

describe('deferred cleanup ownership with a controlled native driver', () => {
  it('retains a native acquisition failure after bounded close settles', async () => {
    let native!: (error: Error, client?: PoolClient, done?: () => void) => void;
    const connect = vi.spyOn(Pool.prototype, 'connect').mockImplementation(((
      callback: typeof native,
    ) => {
      native = callback;
    }) as typeof Pool.prototype.connect);
    const pool = new OwnedFixturePool({});
    const end = vi.spyOn(pool, 'end').mockResolvedValue(undefined);
    try {
      const outcome = new FixtureCleanupOutcome([pool], [], completedProcess());
      const acquisition = pool.connect().catch((error: unknown) => error);
      pool.seal();
      pool.cancelPending();
      expect(await acquisition).toBeInstanceOf(Error);
      const finalizations = outcome.startFinalizations();
      const timeout = new Error('fixture connections were not released');
      outcome.record(timeout);
      const close = Promise.reject(timeout);
      outcome.markCloseSettled(finalizations);
      await expect(close).rejects.toBe(timeout);
      expect(outcome.snapshot()).toMatchObject({
        closeSettled: true,
        complete: false,
        finalizations: ['pending'],
        pools: [{ delegates: 1 }],
      });
      expect(end).not.toHaveBeenCalled();
      const failure = new Error('late native connect');
      native(failure);
      await outcome.whenSettled();
      expect(outcome.snapshot().failures).toContain(failure);
      expect(outcome.snapshot()).toMatchObject({
        complete: true,
        finalizations: ['fulfilled'],
        pools: [{ delegates: 0, leases: 0, clients: 0 }],
      });
      expect(end).toHaveBeenCalledOnce();
    } finally {
      connect.mockRestore();
      end.mockRestore();
    }
  });

  it('keeps a late throwing release owned and finalization visibly pending', async () => {
    let native!: (error: undefined, client: PoolClient, done: () => void) => void;
    const connect = vi.spyOn(Pool.prototype, 'connect').mockImplementation(((
      callback: typeof native,
    ) => {
      native = callback;
    }) as typeof Pool.prototype.connect);
    const pool = new OwnedFixturePool({});
    const end = vi.spyOn(pool, 'end').mockResolvedValue(undefined);
    try {
      const outcome = new FixtureCleanupOutcome([pool], [], completedProcess());
      const acquisition = pool.connect().catch((error: unknown) => error);
      pool.seal();
      pool.cancelPending();
      await acquisition;
      const finalizations = outcome.startFinalizations();
      const timeout = new Error('fixture connections were not released');
      outcome.record(timeout);
      const close = Promise.reject(timeout);
      outcome.markCloseSettled(finalizations);
      await expect(close).rejects.toBe(timeout);
      const failure = new Error('late native release');
      native(undefined, {} as PoolClient, () => {
        throw failure;
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(outcome.snapshot().failures).toContain(failure);
      expect(outcome.snapshot()).toMatchObject({
        complete: false,
        finalizations: ['pending'],
        pools: [{ delegates: 1 }],
      });
      expect(end).not.toHaveBeenCalled();
      let settled = false;
      void outcome.whenSettled().then(() => {
        settled = true;
      });
      await Promise.resolve();
      expect(settled).toBe(false);
    } finally {
      connect.mockRestore();
      end.mockRestore();
    }
  });

  it('retains a delayed finalization failure without claiming completion', async () => {
    const pool = new OwnedFixturePool({});
    let rejectEnd!: (error: unknown) => void;
    const end = vi.spyOn(pool, 'end').mockImplementation(
      () =>
        new Promise<void>((_, reject) => {
          rejectEnd = reject;
        }),
    );
    try {
      const outcome = new FixtureCleanupOutcome([pool], [], completedProcess());
      const finalizations = outcome.startFinalizations();
      outcome.markCloseSettled(finalizations);
      await Promise.resolve();
      const failure = new Error('late end');
      rejectEnd(failure);
      await vi.waitFor(() => expect(outcome.snapshot().finalizations).toEqual(['rejected']));
      let settled = false;
      void outcome.whenSettled().then(() => {
        settled = true;
      });
      await Promise.resolve();
      expect(settled).toBe(false);
      expect(outcome.snapshot()).toMatchObject({ complete: false, finalizations: ['rejected'] });
      expect(outcome.snapshot().failures).toContain(failure);
    } finally {
      end.mockRestore();
    }
  });
});

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

describe.skipIf(!enabled)('fixture pool shutdown admission', () => {
  it.each(['admin', 'worker', 'operations'] as const)(
    'settles queued connect and query callers without dispatch on %s',
    async (name) => {
      const cluster = await startDisposablePostgres();
      const pool = cluster[name];
      const held = await Promise.all(
        Array.from({ length: pool.options.max ?? 10 }, () => pool.connect()),
      );
      let callbackCount = 0;
      let queryCallbackCount = 0;
      const callback = new Promise<Error | undefined>((resolve) =>
        pool.connect((error) => {
          callbackCount++;
          resolve(error);
        }),
      );
      const queued = pool.connect().catch((error: unknown) => error);
      const query = pool.query('SELECT 1').catch((error: unknown) => error);
      const queryCallback = new Promise<Error>((resolve) =>
        pool.query('SELECT 1', (error) => {
          queryCallbackCount++;
          resolve(error!);
        }),
      );
      const closing = cluster.close();
      expect(await callback).toBeInstanceOf(Error);
      expect(await queued).toBeInstanceOf(Error);
      expect(await query).toBeInstanceOf(Error);
      expect(await queryCallback).toBeInstanceOf(Error);
      await expect(pool.connect()).rejects.toThrow('fixture is closing');
      for (const client of held) client.release();
      await closing;
      expect(callbackCount).toBe(1);
      expect(queryCallbackCount).toBe(1);
    },
  );

  it('seals every pool before a cancelled callback can reenter close', async () => {
    const cluster = await startDisposablePostgres();
    const held = await Promise.all(
      Array.from({ length: cluster.admin.options.max ?? 10 }, () => cluster.admin.connect()),
    );
    let repeated: Promise<void> | undefined;
    let reentered: Promise<unknown> | undefined;
    cluster.admin.connect(() => {
      repeated = cluster.close();
      reentered = cluster.worker.connect().catch((error: unknown) => error);
    });
    const closing = cluster.close();
    expect(repeated).toBe(closing);
    expect(await reentered).toBeInstanceOf(Error);
    for (const client of held) client.release();
    await closing;
  });

  it('retains simultaneous pool errors and native end failures on repeated close', async () => {
    const cluster = await startDisposablePostgres();
    const first = new Error('first pool error');
    const second = new Error('second pool error');
    const endFailure = new Error('native end failure');
    cluster.admin.emit('error', first);
    cluster.worker.emit('error', second);
    const end = vi.spyOn(cluster.operations, 'end').mockImplementation(() => {
      throw endFailure;
    });
    const closing = cluster.close();
    expect(cluster.close()).toBe(closing);
    const failure = await closing.catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual(
      expect.arrayContaining([first, second, endFailure]),
    );
    expect(cluster.close()).toBe(closing);
    await expect(cluster.close()).rejects.toBe(failure);
    end.mockRestore();
  });

  it('records a throwing cancellation callback once and continues shutdown', async () => {
    const cluster = await startDisposablePostgres();
    const held = await Promise.all(
      Array.from({ length: cluster.worker.options.max ?? 10 }, () => cluster.worker.connect()),
    );
    const failure = new Error('consumer callback');
    let calls = 0;
    cluster.worker.connect(() => {
      calls++;
      throw failure;
    });
    const closing = cluster.close();
    for (const client of held) client.release();
    await expect(closing).rejects.toBe(failure);
    expect(calls).toBe(1);
  });
  it('finalizes idle pools on timeout and defers native end behind queued delegates', async () => {
    const cluster = await startDisposablePostgres();
    await cluster.admin.query('SELECT 1');
    await cluster.operations.query('SELECT 1');
    const held = await Promise.all(
      Array.from({ length: cluster.worker.options.max ?? 10 }, () => cluster.worker.connect()),
    );
    const queued = cluster.worker.connect().catch((error: unknown) => error);
    const adminEnd = vi.spyOn(cluster.admin, 'end');
    const workerEnd = vi.spyOn(cluster.worker, 'end');
    const operationsEnd = vi.spyOn(cluster.operations, 'end');
    try {
      const closing = cluster.close();
      expect(await queued).toBeInstanceOf(Error);
      await expect(closing).rejects.toThrow('fixture connections were not released');
      expect(cluster.close()).toBe(closing);
      expect(cluster.cleanupOutcome.snapshot()).toMatchObject({
        closeSettled: true,
        complete: false,
      });
      const lateFailure = new Error('late pool failure after close');
      cluster.worker.emit('error', lateFailure);
      expect(cluster.cleanupOutcome.snapshot().failures).toContain(lateFailure);
      expect(adminEnd).toHaveBeenCalledOnce();
      expect(operationsEnd).toHaveBeenCalledOnce();
      expect(workerEnd).not.toHaveBeenCalled();
    } finally {
      for (const client of held) client.release(true);
    }
    // Late native callbacks must drain before the worker's native end is called.
    await vi.waitFor(() => expect(workerEnd).toHaveBeenCalledOnce());
    await cluster.cleanupOutcome.whenSettled();
  });
});
