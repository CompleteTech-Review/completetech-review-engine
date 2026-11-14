import { EventEmitter } from 'node:events';
import type { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { drainFixturePools, PoolDrain } from './support/pool-drain.js';

function fakePool() {
  const pool = new EventEmitter() as EventEmitter & {
    end: ReturnType<typeof vi.fn>;
    query: ReturnType<typeof vi.fn>;
  };
  pool.end = vi.fn(async () => {});
  pool.query = vi.fn(async () => ({ rows: [{ remaining: '0' }] }));
  return pool;
}
const asPool = (pool: ReturnType<typeof fakePool>) => pool as unknown as Pool;

describe('fixture pool drain', () => {
  it('waits for client end events even when pool end resolves early', async () => {
    const drain = new PoolDrain();
    const admin = fakePool();
    const external = fakePool();
    drain.track(asPool(admin));
    drain.track(asPool(external));
    const client = new EventEmitter();
    external.emit('connect', client);
    let finished = false;
    const closing = drainFixturePools(drain, [asPool(external)], asPool(admin)).then(() => {
      finished = true;
    });
    await vi.waitFor(() => expect(admin.end).toHaveBeenCalledOnce());
    expect(finished).toBe(false);
    client.emit('end');
    await closing;
    expect(finished).toBe(true);
  });

  it('handles pg-pool removal before the client end event on the next tick', async () => {
    const drain = new PoolDrain();
    const admin = fakePool();
    const pool = fakePool();
    const client = new EventEmitter();
    drain.track(asPool(admin));
    drain.track(asPool(pool));
    pool.emit('connect', client);
    // pg-pool removes the client and resolves pool.end() before pg Client
    // emits its own end event on nextTick after the connection closes.
    pool.end.mockImplementation(async () => {
      setImmediate(() => process.nextTick(() => client.emit('end')));
    });
    await drainFixturePools(drain, [asPool(pool)], asPool(admin));
    expect(client.listenerCount('end')).toBe(0);
  });

  it('reports leaked connections within the deadline', async () => {
    const drain = new PoolDrain();
    const admin = fakePool();
    const pool = fakePool();
    pool.end.mockImplementation(() => new Promise(() => {}));
    await expect(drainFixturePools(drain, [asPool(pool)], asPool(admin), 20)).rejects.toThrow(
      'fixture connections were not released',
    );
  });

  it('waits for unregistered application sessions to disappear', async () => {
    const drain = new PoolDrain();
    const admin = fakePool();
    admin.query.mockResolvedValueOnce({ rows: [{ remaining: '1' }] });
    await drainFixturePools(drain, [], asPool(admin));
    expect(admin.query).toHaveBeenCalledTimes(2);
    expect(admin.end).toHaveBeenCalledOnce();
  });

  it('reports a pool end failure', async () => {
    const drain = new PoolDrain();
    const admin = fakePool();
    const pool = fakePool();
    const failure = new Error('pool failed');
    pool.end.mockRejectedValue(failure);
    const error = await drainFixturePools(drain, [asPool(pool)], asPool(admin)).catch(
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(AggregateError);
    expect((error as AggregateError).errors).toContain(failure);
  });

  it('reports failures emitted during teardown', async () => {
    const drain = new PoolDrain();
    const pool = fakePool();
    const client = new EventEmitter();
    const failure = new Error('connection lost');
    drain.track(asPool(pool));
    pool.emit('connect', client);
    client.emit('error', failure);
    expect(() => drain.assertHealthy()).toThrow('disposable PostgreSQL connection failed');
    try {
      drain.assertHealthy();
    } catch (error) {
      expect((error as AggregateError).errors).toContain(failure);
    }
    client.emit('end');
  });
});
