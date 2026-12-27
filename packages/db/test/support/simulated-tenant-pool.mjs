import pg from 'pg';
import { vi } from 'vitest';

export function simulateTenantPool(beforeQuery, beforeEnd) {
  // Simulate the client only. Checkout, queuing and release use the real pg pool.
  vi.spyOn(pg.Client.prototype, 'connect').mockImplementation(function (callback) {
    callback(null, this);
    this.emit('connect');
  });
  const query = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(async (sql) => {
    await beforeQuery?.(sql);
    return {
      command: sql === 'COMMIT' ? 'COMMIT' : 'SELECT',
      rows: sql.startsWith('WITH protected AS') ? [{ safe: true }] : [],
    };
  });
  const connect = vi.spyOn(pg.Pool.prototype, 'connect');
  if (beforeEnd) {
    vi.spyOn(pg.Client.prototype, 'end').mockImplementation(function (callback) {
      const closing = beforeEnd().then(() => {
        this.emit('end');
        callback?.();
      });
      if (!callback) return closing;
    });
  }
  return {
    waitingCount: () => connect.mock.contexts[0].waitingCount,
    checkoutCount: () => connect.mock.calls.length,
    queryCount: () => query.mock.calls.length,
  };
}
