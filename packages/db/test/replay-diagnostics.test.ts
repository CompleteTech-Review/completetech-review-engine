import { describe, expect, it, vi } from 'vitest';
import type { TenantDatabase } from '../src/tenant-database.js';
import { replayDiagnostics } from './support/replay-diagnostics.js';

describe('concurrent replay diagnostics', () => {
  it('reports only bounded fixed categories, including recovered query errors, on failure', async () => {
    const secret = 'secret sql password tenant';
    const hostile = {
      get code(): never {
        throw new Error(secret);
      },
      message: secret,
    };
    const failures = [
      { code: '55P03', message: secret },
      { code: '40P01' },
      { code: '40001' },
      { code: '57014' },
      { code: secret },
      hostile,
    ];
    const database: TenantDatabase = {
      async transaction(_tenant, operation) {
        return operation({
          query: async () => {
            throw failures.shift();
          },
        });
      },
      close: async () => {},
    };
    const report = vi.fn();
    const diagnostic = replayDiagnostics(database, report);
    const finalError = new Error(secret);
    await expect(
      diagnostic.run(() =>
        diagnostic.database.transaction('tenant', async (q) => {
          for (let i = 0; i < 6; i++) {
            try {
              await q.query(secret, [secret]);
            } catch {
              /* simulate a recovered query error */
            }
          }
          throw finalError;
        }),
      ),
    ).rejects.toBe(finalError);
    expect(report).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledWith(
      '{"probe":"concurrent-replay-query-observations","callbackEntered":true,"observed":["lock_timeout","deadlock","serialization","query_canceled","other"]}',
    );
  });

  it('stays silent on success and keeps concurrent acceptance observations separate', async () => {
    const database: TenantDatabase = {
      async transaction(_tenant, operation) {
        return operation({
          query: async () => {
            throw { code: '55P03' };
          },
        });
      },
      close: async () => {},
    };
    const report = vi.fn();
    const successful = replayDiagnostics(database, report);
    const failed = replayDiagnostics(database, report);
    const results = await Promise.allSettled([
      successful.run(() =>
        successful.database.transaction('tenant', async (q) => {
          try {
            await q.query('ignored');
          } catch {
            /* recovered */
          }
          return 'ok';
        }),
      ),
      failed.run(async () => {
        throw new Error('private');
      }),
    ]);
    expect(results[0]).toEqual({ status: 'fulfilled', value: 'ok' });
    expect(report).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledWith(
      '{"probe":"concurrent-replay-query-observations","callbackEntered":false,"observed":[]}',
    );
  });
});
