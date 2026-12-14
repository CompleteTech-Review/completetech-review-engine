import { describe, expect, it, vi } from 'vitest';
import { recoverOpenPullRequestHead } from '../src/open-pr-head-recovery.js';

const tenantId = '00000000-0000-4000-8000-000000000001';
const pullRequestId = '00000000-0000-4000-8000-000000000002';
const commitSnapshotId = '00000000-0000-4000-8000-000000000003';
const installationId = '00000000-0000-4000-8000-000000000004';
const headSha = 'a'.repeat(40);
const candidate = Object.freeze({ tenantId, pullRequestId, installationId, headSha });
const snapshot = Object.freeze({ ...candidate, commitSnapshotId });
const webhookProcessingKey = `db:review:${tenantId}:${pullRequestId}:${commitSnapshotId}:${headSha}`;

function fakeAdmissions(initialRuns: ReadonlyArray<readonly [string, string]> = []) {
  const runs = new Map(initialRuns);
  const admitOnce = vi.fn(async (key: string) => {
    const existing = runs.get(key);
    if (existing) return { status: 'reused' as const, runId: existing };

    const runId = 'recovered-run';
    runs.set(key, runId);
    return { status: 'admitted' as const, runId };
  });
  return { admitOnce, runs };
}

describe('recovery of one open pull request head', () => {
  it('reuses webhook work already enqueued for the same installation and head', async () => {
    const inventory = { openHeads: [candidate] as const };
    const [discoveredHead] = inventory.openHeads;
    const resolveSnapshot = vi.fn(async () => snapshot);
    const { admitOnce, runs } = fakeAdmissions([[webhookProcessingKey, 'webhook-run']]);

    await expect(
      recoverOpenPullRequestHead(discoveredHead, { resolveSnapshot, admitOnce }),
    ).resolves.toEqual({ status: 'reused', runId: 'webhook-run' });
    expect(resolveSnapshot).toHaveBeenCalledExactlyOnceWith(discoveredHead);
    expect(admitOnce).toHaveBeenCalledExactlyOnceWith(webhookProcessingKey, snapshot);
    expect([...runs]).toEqual([[webhookProcessingKey, 'webhook-run']]);
  });

  it('admits missing work once and reuses it on a duplicate discovery', async () => {
    const { admitOnce, runs } = fakeAdmissions();
    const dependencies = { resolveSnapshot: async () => snapshot, admitOnce };

    await expect(recoverOpenPullRequestHead(candidate, dependencies)).resolves.toEqual({
      status: 'admitted',
      runId: 'recovered-run',
    });
    await expect(recoverOpenPullRequestHead(candidate, dependencies)).resolves.toEqual({
      status: 'reused',
      runId: 'recovered-run',
    });
    expect([...runs]).toEqual([[webhookProcessingKey, 'recovered-run']]);
  });

  it.each([
    ['missing snapshot', undefined, 'unresolved'],
    ['different tenant', { ...snapshot, tenantId: pullRequestId }, 'snapshot-mismatch'],
    ['different installation', { ...snapshot, installationId: tenantId }, 'snapshot-mismatch'],
    ['different pull request', { ...snapshot, pullRequestId: tenantId }, 'snapshot-mismatch'],
    ['different head', { ...snapshot, headSha: 'b'.repeat(40) }, 'snapshot-mismatch'],
  ] as const)('skips admission for %s', async (_, resolvedSnapshot, status) => {
    const { admitOnce } = fakeAdmissions();
    await expect(
      recoverOpenPullRequestHead(candidate, {
        resolveSnapshot: async () => resolvedSnapshot,
        admitOnce,
      }),
    ).resolves.toEqual({ status });
    expect(admitOnce).not.toHaveBeenCalled();
  });
});
