import { describe, expect, it, vi } from 'vitest';
import { createSweepReporter, type RecoverySweepSummary } from '@ctr/observability';
import {
  createOpenPrSweep,
  type OpenPrSweepPorts,
  type SweepInstallation,
} from '../src/open-pr-sweep.js';

const installation = { tenantId: 'tenant-a', installationId: 'installation-a' };
const head = { repositoryId: 'repo-a', pullNumber: 3, headSha: 'a'.repeat(40) };

type Mode = 'paged' | 'legacy';

function makePorts(mode: Mode): OpenPrSweepPorts {
  if (mode === 'legacy') {
    return {
      async *installations() {
        yield installation;
      },
      async *openHeads(_installation: SweepInstallation) {
        yield head;
      },
      async enqueue() {
        return 'admitted';
      },
    };
  }
  return {
    async installationPage() {
      return { installations: [installation], next: null };
    },
    async repositoryPage(source) {
      return {
        installationId: source.installationId,
        repositories: [{ repositoryId: 'repo-a' }],
        next: null,
      };
    },
    async openHeadPage() {
      return {
        repositoryId: 'repo-a',
        heads: [{ pullNumber: 3, headSha: 'a'.repeat(40) }],
        next: null,
      };
    },
    async enqueue() {
      return 'admitted';
    },
  };
}

function throwOnRead(ports: OpenPrSweepPorts, key: keyof OpenPrSweepPorts, failingRead = 1): void {
  const descriptor = Object.getOwnPropertyDescriptor(ports, key);
  if (!descriptor || !('value' in descriptor)) throw new Error(`Missing data port: ${key}`);
  let reads = 0;
  Object.defineProperty(ports, key, {
    configurable: true,
    get() {
      reads++;
      if (reads === failingRead) {
        throw new Error(`${key} getter failed`);
      }
      return descriptor.value;
    },
  });
}

describe('sweep reader selection failures', () => {
  it.each([
    ['paged', 'openHeadPage'],
    ['legacy', 'installations'],
    ['paged', 'enqueue'],
    ['legacy', 'enqueue'],
  ] as const)(
    '%s selection catches a throwing %s accessor and recovers next run',
    async (mode, key) => {
      const ports = makePorts(mode);
      throwOnRead(ports, key);
      const sweep = createOpenPrSweep(ports);

      await expect(sweep.run()).resolves.toEqual({ admitted: 0, reused: 0, failed: 1 });
      await expect(sweep.run()).resolves.toEqual({ admitted: 1, reused: 0, failed: 0 });
    },
  );

  it('reports one failed scheduled sweep, delivers report fallback, releases the guard and resumes', async () => {
    vi.useFakeTimers();
    try {
      const ports = makePorts('paged');
      throwOnRead(ports, 'repositoryPage');
      const sweep = createOpenPrSweep(ports);
      const reportError = new Error('report rejected');
      const report = vi.fn().mockRejectedValueOnce(reportError).mockResolvedValue(undefined);
      const fallback = vi.fn();
      const stop = sweep.schedule(100, report, fallback);

      await vi.advanceTimersByTimeAsync(100);
      expect(report).toHaveBeenNthCalledWith(1, { admitted: 0, reused: 0, failed: 1 });
      expect(fallback).toHaveBeenCalledOnce();
      expect(fallback).toHaveBeenCalledWith({ admitted: 0, reused: 0, failed: 1 }, reportError);

      await vi.advanceTimersByTimeAsync(100);
      expect(report).toHaveBeenNthCalledWith(2, { admitted: 1, reused: 0, failed: 0 });
      expect(fallback).toHaveBeenCalledOnce();
      stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('breaks consecutive missed-work reporting across a failed selection tick', async () => {
    vi.useFakeTimers();
    try {
      const ports = makePorts('legacy');
      throwOnRead(ports, 'openHeads', 2);
      const sweep = createOpenPrSweep(ports);
      const samples: number[] = [];
      const measurements = {
        recordRecoverySweep(summary: RecoverySweepSummary) {
          if (summary.evidence === 'complete') samples.push(summary.missedPullRequests!);
        },
      };
      const alert = vi.fn(async (_event: { readonly missedPullRequests: number }) => undefined);
      const report = createSweepReporter(measurements, alert);
      const stop = sweep.schedule(100, report, vi.fn());

      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(100);

      expect(samples).toEqual([1, 1]);
      expect(alert).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(100);
      expect(samples).toEqual([1, 1, 1]);
      expect(alert).toHaveBeenCalledOnce();
      expect(alert).toHaveBeenCalledWith({ missedPullRequests: 1 });
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
