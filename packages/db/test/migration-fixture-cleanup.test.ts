import { describe, expect, it, vi } from 'vitest';
import { finishFixture } from './support/migration-fixture.js';

describe('fixture cleanup errors', () => {
  const callbackError = new Error('callback failed');
  const cleanupError = new Error('cleanup failed');
  const closeError = new Error('close failed');

  it('allows the original callback failure to propagate after successful cleanup', async () => {
    const close = vi.fn(async () => {});
    await expect(
      finishFixture(true, callbackError, async () => {}, close),
    ).resolves.toBeUndefined();
    expect(close).toHaveBeenCalledOnce();
  });

  it.each(['cleanup', 'close'] as const)('preserves a standalone %s failure', async (failure) => {
    const cleanup = async () => {
      if (failure === 'cleanup') throw cleanupError;
    };
    const close = vi.fn(async () => {
      if (failure === 'close') throw closeError;
    });
    await expect(finishFixture(false, undefined, cleanup, close)).rejects.toBe(
      failure === 'cleanup' ? cleanupError : closeError,
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it('preserves callback, cleanup and supervisor failures together', async () => {
    const result = await finishFixture(
      true,
      callbackError,
      async () => {
        throw cleanupError;
      },
      async () => {
        throw closeError;
      },
    ).catch((error: unknown) => error);
    expect(result).toBeInstanceOf(AggregateError);
    expect((result as AggregateError).errors).toEqual([callbackError, cleanupError, closeError]);
  });
});
