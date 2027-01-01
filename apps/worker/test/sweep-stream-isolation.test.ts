import { describe, expect, it, vi } from 'vitest';
import { createSweepReporter, type RecoverySweepSummary } from '@ctr/observability';
import { createOpenPrSweep, type SweepInstallation } from '../src/open-pr-sweep.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

const installation: SweepInstallation = {
  tenantId: 'tenant-private-a',
  installationId: 'installation-private-a',
};
const head = { repositoryId: 'repo-private-a', pullNumber: 9, headSha: 'a'.repeat(40) };

describe('scheduled sweep stream isolation', () => {
  it('keeps miss streaks independent through held notification, incomplete inventory, and stop', async () => {
    vi.useFakeTimers();
    try {
      const observations: RecoverySweepSummary[] = [];
      const measurements = {
        recordRecoverySweep(summary: RecoverySweepSummary) {
          observations.push(summary);
        },
      };
      const blockedNotification = deferred<void>();
      const notificationStarted = deferred<void>();
      const firstNotifications = vi.fn(async (_event: { readonly missedPullRequests: number }) => {
        notificationStarted.resolve();
        await blockedNotification.promise;
      });
      const secondNotifications = vi.fn(
        async (_event: { readonly missedPullRequests: number }) => undefined,
      );
      const firstReport = createSweepReporter(measurements, firstNotifications);
      const secondReport = createSweepReporter(measurements, secondNotifications);

      const firstSweep = createOpenPrSweep({
        async installationPage() {
          return { installations: [installation], next: null };
        },
        async repositoryPage(source) {
          return {
            installationId: source.installationId,
            repositories: [{ repositoryId: head.repositoryId }],
            next: null,
          };
        },
        async openHeadPage(_source, repositoryId) {
          return {
            repositoryId,
            heads: [{ pullNumber: head.pullNumber, headSha: head.headSha }],
            next: null,
          };
        },
        async enqueue() {
          return 'admitted' as const;
        },
      });

      const secondOutcomes = [
        'admitted',
        'admitted',
        'failed',
        'reused',
        'admitted',
        'admitted',
      ] as const;
      let secondIndex = 0;
      let secondOutcome: (typeof secondOutcomes)[number];
      const secondSweep = createOpenPrSweep({
        async installationPage() {
          const outcome = secondOutcomes[secondIndex++];
          if (!outcome) throw new Error('unexpected extra sweep');
          secondOutcome = outcome;
          if (secondOutcome === 'failed') throw new Error('inventory unavailable');
          return { installations: [installation], next: null };
        },
        async repositoryPage(source) {
          return {
            installationId: source.installationId,
            repositories: [{ repositoryId: head.repositoryId }],
            next: null,
          };
        },
        async openHeadPage(_source, repositoryId) {
          return {
            repositoryId,
            heads: [{ pullNumber: head.pullNumber, headSha: head.headSha }],
            next: null,
          };
        },
        async enqueue() {
          return secondOutcome === 'reused' ? ('reused' as const) : ('admitted' as const);
        },
      });

      const firstSchedule = firstSweep.schedule(100, firstReport, vi.fn());
      const secondSchedule = secondSweep.schedule(100, secondReport, vi.fn());
      await vi.advanceTimersByTimeAsync(100);
      await vi.advanceTimersByTimeAsync(100);
      await notificationStarted.promise;
      expect(firstNotifications).toHaveBeenCalledTimes(1);
      expect(secondNotifications).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(400);
      firstSchedule();
      expect(secondNotifications.mock.calls.map(([event]) => event.missedPullRequests)).toEqual([
        1, 1,
      ]);
      expect(observations).toEqual([
        { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: false },
        { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: false },
        { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: true },
        { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: true },
        { evidence: 'incomplete', missedPullRequests: null, twoPositiveEligible: null },
        { evidence: 'complete', missedPullRequests: 0, twoPositiveEligible: false },
        { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: false },
        { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: true },
      ]);
      expect(JSON.stringify(observations)).not.toMatch(
        /tenant-private|installation-private|repo-private/,
      );
      expect(firstNotifications).toHaveBeenCalledTimes(1);

      blockedNotification.resolve();
      await vi.advanceTimersByTimeAsync(0);
      secondSchedule();
      expect(firstNotifications).toHaveBeenCalledTimes(1);
      expect(secondNotifications.mock.calls.map(([event]) => event.missedPullRequests)).toEqual([
        1, 1,
      ]);
      expect(observations).toHaveLength(8);
    } finally {
      vi.useRealTimers();
    }
  });
});
