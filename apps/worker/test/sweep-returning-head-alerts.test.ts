import { describe, expect, it, vi } from 'vitest';
import { reviewRunProcessingKey } from '@ctr/db';
import { createSweepReporter, type RecoverySweepSummary } from '@ctr/observability';
import { createOpenPrSweep, type SweepInstallation } from '../src/open-pr-sweep.js';
import {
  createSweepRecoveryEnqueue,
  type ResolvedHeadSnapshot,
} from '../src/sweep-recovery-admission.js';

const tenantA = '00000000-0000-4000-8000-0000000000a1';
const tenantB = '00000000-0000-4000-8000-0000000000b1';
const installationA = '00000000-0000-4000-8000-0000000000a2';
const installationB = '00000000-0000-4000-8000-0000000000b2';
const pullRequestA = '00000000-0000-4000-8000-0000000000a3';
const pullRequestB = '00000000-0000-4000-8000-0000000000b3';
const snapshotA = '00000000-0000-4000-8000-0000000000c1';
const snapshotB = '00000000-0000-4000-8000-0000000000d1';
const headA = 'a'.repeat(40);
const headB = 'b'.repeat(40);

function createSharedAtomicAdmission() {
  const admitted = new Map<string, string>();
  const durableEnqueues: string[] = [];
  const admissionWinners: string[] = [];
  let nextRun = 1;

  async function admit(source: 'webhook' | 'sweep', snapshot: ResolvedHeadSnapshot) {
    const key = reviewRunProcessingKey(snapshot);
    const existing = admitted.get(key);
    if (existing) return { status: 'reused' as const, runId: existing };
    const runId = `run-${nextRun++}`;
    admitted.set(key, runId);
    durableEnqueues.push(key);
    admissionWinners.push(source);
    return { status: 'admitted' as const, runId };
  }

  return { admitted, durableEnqueues, admissionWinners, admit };
}

describe('scheduled sweep returning heads, atomic admission, and missed-work alerts', () => {
  it.each(['webhook', 'sweep'] as const)(
    'reuses exact processing keys across A→B→A when %s wins the initial race',
    async (winner) => {
      vi.useFakeTimers();
      try {
        const installations: SweepInstallation[] = [
          { tenantId: tenantA, installationId: installationA },
          { tenantId: tenantB, installationId: installationB },
        ];
        const pullRequests = new Map([
          [installationA, pullRequestA],
          [installationB, pullRequestB],
        ]);
        const snapshots = new Map([
          [`${installationA}:${headA}`, snapshotA],
          [`${installationA}:${headB}`, '00000000-0000-4000-8000-0000000000c2'],
          [`${installationB}:${headA}`, snapshotB],
        ]);
        const currentHead = new Map([
          [installationA, headA],
          [installationB, headA],
        ]);
        const shared = createSharedAtomicAdmission();
        let racedInitialHead = false;
        const measurementSamples: number[] = [];
        const measurements = {
          recordRecoverySweep(summary: RecoverySweepSummary) {
            if (summary.evidence === 'complete')
              measurementSamples.push(summary.missedPullRequests);
          },
        };
        const alert = vi.fn(async (_event: { readonly missedPullRequests: number }) => {});
        const report = createSweepReporter(measurements, alert);
        const results: Array<{ admitted: number; reused: number; failed: number }> = [];
        const enqueue = createSweepRecoveryEnqueue({
          resolvePullRequest: async (identity) => {
            const installation = installations.find(
              (item) => item.installationId === identity.installationId,
            );
            if (!installation || currentHead.get(identity.installationId) !== identity.headSha)
              return undefined;
            return {
              ...identity,
              pullRequestId: pullRequests.get(identity.installationId)!,
            };
          },
          resolveSnapshot: async (candidate) => {
            const commitSnapshotId = snapshots.get(
              `${candidate.installationId}:${candidate.headSha}`,
            );
            return commitSnapshotId ? { ...candidate, commitSnapshotId } : undefined;
          },
          admitOnce: async (_key, snapshot) => {
            if (snapshot.headSha === headA && !racedInitialHead) {
              racedInitialHead = true;
              const webhookAdmission = () => shared.admit('webhook', snapshot);
              const sweepAdmission = () => shared.admit('sweep', snapshot);
              const contenders =
                winner === 'webhook'
                  ? await Promise.all([webhookAdmission(), sweepAdmission()])
                  : await Promise.all([sweepAdmission(), webhookAdmission()]);
              return winner === 'webhook' ? contenders[1]! : contenders[0]!;
            }
            return shared.admit('sweep', snapshot);
          },
        });
        const sweep = createOpenPrSweep({
          async *installations() {
            yield* installations;
          },
          async *openHeads(installation) {
            yield {
              repositoryId: 'repo-shared',
              pullNumber: 17,
              headSha: currentHead.get(installation.installationId)!,
            };
          },
          enqueue,
        });
        const stop = sweep.schedule(
          100,
          async (result) => {
            results.push({ ...result });
            await report(result);
          },
          () => {},
        );

        const keyA = reviewRunProcessingKey({
          tenantId: tenantA,
          pullRequestId: pullRequestA,
          commitSnapshotId: snapshotA,
          headSha: headA,
        });
        const keyB = reviewRunProcessingKey({
          tenantId: tenantA,
          pullRequestId: pullRequestA,
          commitSnapshotId: '00000000-0000-4000-8000-0000000000c2',
          headSha: headB,
        });
        const isolatedKeyA = reviewRunProcessingKey({
          tenantId: tenantB,
          pullRequestId: pullRequestB,
          commitSnapshotId: snapshotB,
          headSha: headA,
        });

        await vi.advanceTimersByTimeAsync(100);

        currentHead.set(installationA, headB);
        await vi.advanceTimersByTimeAsync(100);
        currentHead.set(installationA, headA);
        await vi.advanceTimersByTimeAsync(100);
        stop();

        expect(results).toEqual([
          winner === 'webhook'
            ? { admitted: 1, reused: 1, failed: 0 }
            : { admitted: 2, reused: 0, failed: 0 },
          { admitted: 1, reused: 1, failed: 0 },
          { admitted: 0, reused: 2, failed: 0 },
        ]);
        expect(measurementSamples).toEqual(winner === 'webhook' ? [1, 1, 0] : [2, 1, 0]);
        expect(alert.mock.calls.map(([event]) => event.missedPullRequests)).toEqual(
          winner === 'webhook' ? [1] : [1],
        );
        expect(shared.durableEnqueues).toEqual(
          winner === 'webhook' ? [keyA, isolatedKeyA, keyB] : [keyA, isolatedKeyA, keyB],
        );
        expect([...shared.admitted.keys()]).toEqual([keyA, isolatedKeyA, keyB]);
        expect(shared.durableEnqueues).toHaveLength(3);
        expect(shared.admissionWinners[0]).toBe(winner);
      } finally {
        vi.useRealTimers();
      }
    },
  );
});
