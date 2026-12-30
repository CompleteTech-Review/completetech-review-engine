import { describe, expect, it, vi } from 'vitest';
import { createSweepReporter, type RecoverySweepSummary } from '@ctr/observability';
import { createOpenPrSweep, type SweepInstallation } from '../src/open-pr-sweep.js';

const installation = { tenantId: 'tenant-a', installationId: 'installation-a' };
const head = { repositoryId: 'repo-a', pullNumber: 3, headSha: 'a'.repeat(40) };

describe('scheduled missed PR reporting', () => {
  it('records complete sweep counts and hands off a rejected alert once', async () => {
    vi.useFakeTimers();
    try {
      const inventories: Array<'admitted' | 'reused' | 'failed'> = [
        'admitted',
        'reused',
        'admitted',
        'admitted',
        'failed',
        'admitted',
        'admitted',
      ];
      const measurements = {
        samples: [] as number[],
        recordRecoverySweep(summary: RecoverySweepSummary) {
          if (summary.evidence === 'complete') {
            this.samples.push(summary.missedPullRequests!);
          }
        },
      };
      const alertError = new Error('alert delivery failed');
      const alert = vi
        .fn<(event: { readonly missedPullRequests: number }) => Promise<void>>()
        .mockRejectedValueOnce(alertError)
        .mockResolvedValue(undefined);
      const report = createSweepReporter(measurements, alert);
      const reportSpy = vi.fn(report);
      const onReportError = vi.fn();
      let current: 'admitted' | 'reused' | 'failed' | undefined;
      const p = {
        async *installations() {
          yield installation;
        },
        async *openHeads(_source: SweepInstallation) {
          current = inventories.shift();
          if (current === 'failed') {
            yield head;
            throw new Error('inventory incomplete');
          }
          if (current) yield head;
        },
        async enqueue() {
          return current === 'reused' ? ('reused' as const) : ('admitted' as const);
        },
      };

      const sweep = createOpenPrSweep(p);
      const stop = sweep.schedule(100, reportSpy, onReportError);
      for (let tick = 0; tick < 7; tick++) await vi.advanceTimersByTimeAsync(100);
      stop();

      expect(measurements.samples).toEqual([1, 0, 1, 1, 1, 1]);
      expect(reportSpy).toHaveBeenCalledTimes(7);
      expect(alert).toHaveBeenNthCalledWith(1, { missedPullRequests: 1 });
      expect(alert).toHaveBeenNthCalledWith(2, { missedPullRequests: 1 });
      expect(alert).toHaveBeenCalledTimes(2);
      expect(onReportError).toHaveBeenCalledOnce();
      expect(onReportError.mock.calls[0]?.[0]).toEqual({ admitted: 1, reused: 0, failed: 0 });
      expect(onReportError.mock.calls[0]?.[1]).toBe(alertError);
    } finally {
      vi.useRealTimers();
    }
  });
});
