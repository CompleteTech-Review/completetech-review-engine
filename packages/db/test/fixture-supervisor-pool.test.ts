import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { createSupervisorPool } from './support/fixture-supervisor-pool.mjs';

it('keeps the native client and late errors visible after pool bookkeeping ends', async () => {
  const error = vi.fn();
  let client!: EventEmitter;
  class Client extends EventEmitter {}
  class Pool extends EventEmitter {
    constructor(options: { Client: new () => EventEmitter }) {
      super();
      // pg-pool constructs a client before calling connect.
      client = new options.Client();
    }
    end() {
      // pg-pool removes the client from its list before its end event.
      return Promise.resolve();
    }
  }
  const owned = createSupervisorPool({ Client, Pool } as never, {} as never, error);
  let complete = false;
  const end = owned.end().then(() => {
    complete = true;
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(complete).toBe(false);
  client.emit('error', new Error('private driver error'));
  expect(error).toHaveBeenCalledOnce();
  client.emit('end');
  await end;
  expect(complete).toBe(true);
});

it('shares the installed promise with synchronous native end reentry and duplicate calls', async () => {
  let reentered: Promise<void> | undefined;
  class Client extends EventEmitter {}
  class Pool extends EventEmitter {
    end() {
      reentered = owned.end();
      return Promise.resolve();
    }
  }
  const owned = createSupervisorPool({ Client, Pool } as never, {} as never, vi.fn());
  const first = owned.end();
  expect(owned.end()).toBe(first);
  await first;
  expect(reentered).toBe(first);
  expect(owned.end()).toBe(first);
});

it.each([undefined, null, false, 0])(
  'preserves rejection %s after actual client end',
  async (reason) => {
    let client!: EventEmitter;
    class Client extends EventEmitter {}
    class Pool extends EventEmitter {
      constructor(options: { Client: new () => EventEmitter }) {
        super();
        client = new options.Client();
      }
      end() {
        return Promise.reject(reason);
      }
    }
    const owned = createSupervisorPool({ Client, Pool } as never, {} as never, vi.fn());
    let settled = false;
    const result = owned.end().then(
      () => {
        settled = true;
        return { rejected: false, reason: 'resolved' };
      },
      (error: unknown) => {
        settled = true;
        return { rejected: true, reason: error };
      },
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    client.emit('end');
    expect(await result).toEqual({ rejected: true, reason });
  },
);

it('keeps all client and pool errors visible across duplicate end calls and client end', async () => {
  const onError = vi.fn();
  let client!: EventEmitter;
  class Client extends EventEmitter {}
  class Pool extends EventEmitter {
    constructor(options: { Client: new () => EventEmitter }) {
      super();
      client = new options.Client();
    }
    end() {
      return Promise.resolve();
    }
  }
  const owned = createSupervisorPool({ Client, Pool } as never, {} as never, onError);
  const first = owned.end();
  expect(owned.end()).toBe(first);
  client.emit('error', new Error('private client error'));
  owned.pool.emit('error', new Error('private pool error'));
  client.emit('end');
  client.emit('end');
  await first;
  client.emit('error', new Error('private later error'));
  expect(onError).toHaveBeenCalledTimes(3);
});
