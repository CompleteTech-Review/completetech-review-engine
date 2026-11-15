import { expect, it } from 'vitest';
import { inverseCleanupDiagnostics } from './support/inverse-cleanup-diagnostics.js';

it.each(['success', 'failure'] as const)(
  'preserves close %s and reports fixed phases at timeout and settlement',
  async (outcome) => {
    let time = 0;
    let fail: (() => void) | undefined;
    const reports: unknown[] = [];
    const diagnostics = inverseCleanupDiagnostics(
      (callback) => {
        fail = callback;
      },
      () => time,
      (report) => {
        reports.push(report);
      },
    );
    diagnostics.observe(() => [{ phase: 'supervisor stop', elapsedMs: 7 }]);
    time = 10;
    diagnostics.mark('callback-complete');
    diagnostics.mark('cleanup-start');
    const original = new Error('original');
    let settle!: () => void;
    const pending = new Promise<void>((resolve) => {
      settle = resolve;
    });
    const result = diagnostics.close(async () => {
      await pending;
      if (outcome === 'failure') throw original;
      return 42;
    });
    time = 15;
    fail?.();
    expect(reports[0]).toEqual({
      event: 'test-failed',
      elapsedMs: 15,
      markers: [
        { phase: 'callback-complete', elapsedMs: 10 },
        { phase: 'cleanup-start', elapsedMs: 10 },
        { phase: 'close-start', elapsedMs: 10 },
      ],
      phases: [{ phase: 'supervisor stop', elapsedMs: 7 }],
    });
    time = 20;
    settle();
    if (outcome === 'failure') await expect(result).rejects.toBe(original);
    else await expect(result).resolves.toBe(42);
    diagnostics.mark('cleanup-settled');
    expect(reports[1]).toMatchObject({
      event: 'cleanup-settled',
      elapsedMs: 20,
      markers: expect.arrayContaining([
        { phase: 'close-settled', elapsedMs: 20 },
        { phase: 'cleanup-settled', elapsedMs: 20 },
      ]),
    });
  },
);
