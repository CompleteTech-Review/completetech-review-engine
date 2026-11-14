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
