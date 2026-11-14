import { afterEach, describe, expect, it, vi } from 'vitest';
import { inverseDiagnostics } from './support/inverse-diagnostics.js';

afterEach(() => vi.restoreAllMocks());

describe('inverse fixture diagnostics', () => {
  it.each(['rejected operation', 'assertion failure'] as const)(
    'reports cleanup after %s while preserving the error',
    async (failure) => {
      let report: (() => void) | undefined;
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      const diagnostics = inverseDiagnostics((callback) => {
        report = callback;
      });
      const original = new Error('operation failed');
      let thrown: unknown;
      try {
        await diagnostics.callback(async () => {
          diagnostics.setPhase('fixture ready');
          if (failure === 'rejected operation') {
            await diagnostics.run('up', async () => {
              throw original;
            });
          } else {
            await diagnostics.run('catalog', async () => 'actual');
            expect('actual').toBe('expected');
          }
        });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeDefined();
      if (failure === 'rejected operation') expect(thrown).toBe(original);
      else expect(thrown).toBeInstanceOf(Error);
      expect(report).toBeDefined();
      report?.();
      expect(log).toHaveBeenCalledWith(
        'Inverse fixture diagnostics:',
        expect.objectContaining({
          activePhase: 'fixture cleanup',
          failedPhase: failure === 'rejected operation' ? 'up' : 'between operations',
        }),
      );
    },
  );
});

it('attributes a query after a handled rollback rejection, including while pending', async () => {
  let report: (() => void) | undefined;
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const diagnostics = inverseDiagnostics((callback) => {
    report = callback;
  });
  const queryError = new Error('query failed');
  let rejectQuery!: (error: Error) => void;
  const pending = new Promise<void>((_resolve, reject) => {
    rejectQuery = reject;
  });
  const callback = diagnostics.callback(async () => {
    await diagnostics.run('expected down rejection', () =>
      expect(Promise.reject(new Error('contains data'))).rejects.toThrow('contains data'),
    );
    await diagnostics.run('delete fixture data', () => pending);
  });
  // Let the expected rejection assertion and the following query start.
  await vi.waitFor(() => {
    report?.();
    expect(log).toHaveBeenLastCalledWith(
      'Inverse fixture diagnostics:',
      expect.objectContaining({ activePhase: 'delete fixture data' }),
    );
  });
  rejectQuery(queryError);
  await expect(callback).rejects.toBe(queryError);
  report?.();
  expect(log).toHaveBeenLastCalledWith(
    'Inverse fixture diagnostics:',
    expect.objectContaining({ activePhase: 'fixture cleanup', failedPhase: 'delete fixture data' }),
  );
});
