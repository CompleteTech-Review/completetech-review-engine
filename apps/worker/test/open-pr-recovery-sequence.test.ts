import { reviewRunProcessingKey } from '@ctr/db';
import { createSweepReporter, type RecoverySweepSummary } from '@ctr/observability';
import { describe, expect, it, vi } from 'vitest';
import { createOpenPrSweep, type SweepHead, type SweepInstallation } from '../src/open-pr-sweep.js';

const installation: SweepInstallation = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  installationId: '22222222-2222-4222-8222-222222222222',
};
const repoId = 'repo-a';
const pullRequestId = '33333333-3333-4333-8333-333333333333';
const firstSnapshotId = '44444444-4444-4444-8444-444444444444';
const nextSnapshotId = '55555555-5555-4555-8555-555555555555';

function identity(headSha: string, commitSnapshotId: string) {
  return {
    tenantId: installation.tenantId,
    pullRequestId,
    commitSnapshotId,
    headSha,
  };
}

function head(pullNumber: number, headSha: string): SweepHead {
  return { repositoryId: repoId, pullNumber, headSha };
}

describe('open PR recovery reporting sequence', () => {
  it('shares atomic webhook admission, counts only new work, resets continuity, and hands off alert failures', async () => {
    vi.useFakeTimers();
    try {
      const admitted = new Set<string>();
      const firstHead = head(3, 'a'.repeat(40));
      const freshHead = head(3, 'b'.repeat(40));
      const thirdHead = head(4, 'c'.repeat(40));
      const fourthHead = head(5, 'd'.repeat(40));
      const fifthHead = head(6, 'e'.repeat(40));
      const sixthHead = head(7, 'f'.repeat(40));
      const seventhHead = head(8, '1'.repeat(40));
      const keys = new Map<string, string>();
      const processingKey = (candidate: SweepHead) => {
        const snapshotId =
          candidate.pullNumber === 3 && candidate.headSha === 'a'.repeat(40)
            ? firstSnapshotId
            : nextSnapshotId;
        return reviewRunProcessingKey(identity(candidate.headSha, snapshotId));
      };
      const atomicEnqueue = vi.fn(async (candidate: SweepHead) => {
        const key = processingKey(candidate);
        keys.set(`${candidate.pullNumber}:${candidate.headSha}`, key);
        if (admitted.has(key)) return 'reused' as const;
        admitted.add(key);
        return 'admitted' as const;
      });

      // Webhook admission preloads the same processing key used by the sweep port.
      admitted.add(reviewRunProcessingKey(identity(firstHead.headSha, firstSnapshotId)));

      const sequence: Array<{ heads: SweepHead[]; partialFailure?: boolean }> = [
        { heads: [firstHead] },
        { heads: [freshHead] },
        { heads: [freshHead] },
        { heads: [thirdHead] },
        { heads: [fourthHead], partialFailure: true },
        { heads: [thirdHead] },
        { heads: [fifthHead] },
        { heads: [sixthHead] },
        { heads: [seventhHead] },
      ];
      let inventory: (typeof sequence)[number] | undefined;
      const measurements = {
        summaries: [] as RecoverySweepSummary[],
        recordRecoverySweep(summary: RecoverySweepSummary) {
          this.summaries.push(summary);
        },
      };
      const alertError = new Error('alert delivery failed');
      const alert = vi
        .fn<(event: { readonly missedPullRequests: number }) => Promise<void>>()
        .mockRejectedValueOnce(alertError)
        .mockResolvedValue(undefined);
      const reporter = createSweepReporter(measurements, alert);
      const report = vi.fn(reporter);
      const onReportError = vi.fn();
      const sweep = createOpenPrSweep({
        async *installations() {
          yield installation;
        },
        async *openHeads(source: SweepInstallation) {
          expect(source).toEqual(installation);
          for (const candidate of inventory?.heads ?? []) yield candidate;
          if (inventory?.partialFailure) throw new Error('incomplete inventory');
        },
        enqueue: async (_source: SweepInstallation, candidate: SweepHead) =>
          atomicEnqueue(candidate),
      });
      const stop = sweep.schedule(100, report, onReportError);
      const sweepResults: Array<{ admitted: number; reused: number; failed: number }> = [];

      for (const nextInventory of sequence) {
        inventory = nextInventory;
        if (nextInventory.heads[0] === freshHead) {
          // Race webhook admission against the sweep using the shared key.
          const webhookAdmission = atomicEnqueue(freshHead);
          await vi.advanceTimersByTimeAsync(100);
          await webhookAdmission;
        } else {
          await vi.advanceTimersByTimeAsync(100);
        }
        const lastResult = report.mock.calls.at(-1)?.[0];
        expect(lastResult).toBeDefined();
        sweepResults.push(lastResult!);
      }
      stop();

      expect(keys.get(`3:${firstHead.headSha}`)).toBe(
        reviewRunProcessingKey(identity(firstHead.headSha, firstSnapshotId)),
      );
      expect(keys.get(`3:${freshHead.headSha}`)).toBe(
        reviewRunProcessingKey(identity(freshHead.headSha, nextSnapshotId)),
      );
      expect(admitted.size).toBe(7);
      expect(
        atomicEnqueue.mock.calls.filter(([candidate]) => candidate === freshHead),
      ).toHaveLength(2);
      expect(sweepResults).toEqual([
        { admitted: 0, reused: 1, failed: 0 },
        { admitted: 0, reused: 1, failed: 0 },
        { admitted: 0, reused: 1, failed: 0 },
        { admitted: 1, reused: 0, failed: 0 },
        { admitted: 1, reused: 0, failed: 1 },
        { admitted: 0, reused: 1, failed: 0 },
        { admitted: 1, reused: 0, failed: 0 },
        { admitted: 1, reused: 0, failed: 0 },
        { admitted: 1, reused: 0, failed: 0 },
      ]);
      expect(measurements.summaries).toEqual([
        { evidence: 'complete', missedPullRequests: 0, twoPositiveEligible: false },
        { evidence: 'complete', missedPullRequests: 0, twoPositiveEligible: false },
        { evidence: 'complete', missedPullRequests: 0, twoPositiveEligible: false },
        { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: false },
        { evidence: 'incomplete', missedPullRequests: null, twoPositiveEligible: null },
        { evidence: 'complete', missedPullRequests: 0, twoPositiveEligible: false },
        { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: false },
        { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: true },
        { evidence: 'complete', missedPullRequests: 1, twoPositiveEligible: true },
      ]);
      expect(alert).toHaveBeenNthCalledWith(1, { missedPullRequests: 1 });
      expect(alert).toHaveBeenNthCalledWith(2, { missedPullRequests: 1 });
      expect(alert).toHaveBeenCalledTimes(2);
      expect(onReportError).toHaveBeenCalledOnce();
      expect(onReportError.mock.calls[0]?.[0]).toBe(sweepResults[7]);
      expect(onReportError.mock.calls[0]?.[1]).toBe(alertError);
      expect(report).toHaveBeenCalledTimes(sequence.length);
    } finally {
      vi.useRealTimers();
    }
  });
});
