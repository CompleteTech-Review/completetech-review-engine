import type { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { withMigrationFixture } from './support/migration-fixture.js';

describe('fixture cleanup errors', () => {
  const callbackError = new Error('callback failed');
  const cleanupError = new Error('cleanup failed');

  function fakePool(failure: 'ownership' | 'drop' | 'none'): Pool {
    return {
      query: async (sql: string) => {
        if (sql.startsWith('CREATE SCHEMA')) return { rows: [] };
        if (sql.startsWith('SELECT extname')) {
          if (failure === 'ownership') throw cleanupError;
          return { rows: [] };
        }
        if (sql.startsWith('DROP SCHEMA')) {
          if (failure === 'drop') throw cleanupError;
          return { rows: [] };
        }
        throw new Error(`unexpected query ${sql}`);
      },
    } as unknown as Pool;
  }

  it('preserves a callback-only failure', async () => {
    await expect(
      withMigrationFixture(fakePool('none'), '', async () => {
        throw callbackError;
      }),
    ).rejects.toBe(callbackError);
  });

  it.each(['ownership', 'drop'] as const)('preserves a standalone %s failure', async (failure) => {
    await expect(withMigrationFixture(fakePool(failure), '', async () => 'ok')).rejects.toBe(
      cleanupError,
    );
  });

  it.each(['ownership', 'drop'] as const)(
    'preserves callback and %s failures together',
    async (failure) => {
      const result = await withMigrationFixture(fakePool(failure), '', async () => {
        throw callbackError;
      }).catch((error: unknown) => error);
      expect(result).toBeInstanceOf(AggregateError);
      expect((result as AggregateError).errors).toEqual([callbackError, cleanupError]);
    },
  );
});
