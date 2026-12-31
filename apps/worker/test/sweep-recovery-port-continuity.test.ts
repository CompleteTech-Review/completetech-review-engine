import { reviewRunProcessingKey } from '@ctr/db';
import { describe, expect, it, vi } from 'vitest';
import { createOpenPrSweep } from '../src/open-pr-sweep.js';
import {
  createSweepRecoveryEnqueue,
  type HeadAdmissionReceipt,
  type ResolvedHeadSnapshot,
  type SweepRecoveryAdmissionPorts,
} from '../src/sweep-recovery-admission.js';

const installation = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  installationId: '00000000-0000-4000-8000-000000000002',
};
const head = { repositoryId: 'repo', pullNumber: 17, headSha: 'a'.repeat(40) };
const pullRequestId = '00000000-0000-4000-8000-000000000003';
const pullRequest = { ...installation, ...head, pullRequestId };
const candidate = { ...installation, pullRequestId, headSha: head.headSha };
const snapshot = { ...candidate, commitSnapshotId: '00000000-0000-4000-8000-000000000004' };
const key = reviewRunProcessingKey(snapshot);

function store() {
  const runs = new Map<string, string>();
  async function admit(key: string, row: ResolvedHeadSnapshot): Promise<HeadAdmissionReceipt> {
    if (key !== reviewRunProcessingKey(row)) throw new Error('Unexpected processing key');
    const existing = runs.get(key);
    if (existing) return { status: 'reused', runId: existing };
    const runId = `run-${runs.size + 1}`;
    runs.set(key, runId);
    return { status: 'admitted', runId };
  }
  return {
    runs,
    webhook: (row: ResolvedHeadSnapshot) => admit(reviewRunProcessingKey(row), row),
    ports: {
      resolvePullRequest: vi
        .fn<SweepRecoveryAdmissionPorts['resolvePullRequest']>()
        .mockResolvedValue(pullRequest),
      resolveSnapshot: vi
        .fn<SweepRecoveryAdmissionPorts['resolveSnapshot']>()
        .mockResolvedValue(snapshot),
      admitOnce: vi.fn(admit),
    },
  };
}

function sweepWith(ports: SweepRecoveryAdmissionPorts, heads = [head]) {
  return createOpenPrSweep({
    installationPage: async () => ({ installations: [installation], next: null }),
    repositoryPage: async () => ({
      installationId: installation.installationId,
      repositories: [{ repositoryId: head.repositoryId }],
      next: null,
    }),
    openHeadPage: async () => ({ repositoryId: head.repositoryId, heads, next: null }),
    enqueue: createSweepRecoveryEnqueue(ports),
  });
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('sweep recovery port continuity', () => {
  it.each(['sweep', 'webhook'] as const)(
    'keeps the pending head in its original store when %s admits first',
    async (first) => {
      const original = store();
      const replacement = store();
      const entered = deferred();
      const release = deferred();
      original.ports.resolvePullRequest.mockImplementationOnce(async () => {
        entered.resolve();
        await release.promise;
        return pullRequest;
      });
      const ports = { ...original.ports };
      const sweep = sweepWith(ports);
      const pending = sweep.run();
      await entered.promise;
      Object.assign(ports, replacement.ports);
      if (first === 'webhook') {
        expect(await original.webhook(snapshot)).toEqual({ status: 'admitted', runId: 'run-1' });
      }
      release.resolve();

      expect(await pending).toEqual(
        first === 'webhook'
          ? { admitted: 0, reused: 1, failed: 0 }
          : { admitted: 1, reused: 0, failed: 0 },
      );
      expect(original.ports.resolvePullRequest).toHaveBeenCalledExactlyOnceWith({
        ...installation,
        ...head,
      });
      expect(original.ports.resolveSnapshot).toHaveBeenCalledExactlyOnceWith(candidate);
      expect(original.ports.admitOnce).toHaveBeenCalledExactlyOnceWith(key, snapshot);
      expect(await original.webhook(snapshot)).toEqual({ status: 'reused', runId: 'run-1' });
      expect([...original.runs]).toEqual([[key, 'run-1']]);
      for (const method of Object.values(replacement.ports)) expect(method).not.toHaveBeenCalled();
      expect(replacement.runs.size).toBe(0);

      expect(await sweep.run()).toEqual({ admitted: 1, reused: 0, failed: 0 });
      expect([...replacement.runs]).toEqual([[key, 'run-1']]);
      for (const method of Object.values(replacement.ports)) expect(method).toHaveBeenCalledOnce();
      expect(original.ports.admitOnce).toHaveBeenCalledOnce();
    },
  );

  it('calls all three methods with the recovery ports as their receiver', async () => {
    const { ports } = store();
    expect(await sweepWith(ports).run()).toEqual({ admitted: 1, reused: 0, failed: 0 });
    for (const method of Object.values(ports)) expect(method.mock.contexts[0]).toBe(ports);
  });

  it('applies changes made inside the lookup only to the next head in the same sweep', async () => {
    const original = store();
    const replacement = store();
    const ports = { ...original.ports };
    const nextHead = { ...head, pullNumber: 18, headSha: 'b'.repeat(40) };
    const nextPr = {
      ...installation,
      ...nextHead,
      pullRequestId: '00000000-0000-4000-8000-000000000005',
    };
    const nextSnapshot = {
      ...installation,
      pullRequestId: nextPr.pullRequestId,
      headSha: nextHead.headSha,
      commitSnapshotId: '00000000-0000-4000-8000-000000000006',
    };
    replacement.ports.resolvePullRequest.mockResolvedValue(nextPr);
    replacement.ports.resolveSnapshot.mockResolvedValue(nextSnapshot);
    original.ports.resolvePullRequest.mockImplementationOnce(async () => {
      Object.assign(ports, replacement.ports);
      return pullRequest;
    });
    expect(await sweepWith(ports, [head, nextHead]).run()).toEqual({
      admitted: 2,
      reused: 0,
      failed: 0,
    });
    expect([...original.runs.keys()]).toEqual([key]);
    expect([...replacement.runs.keys()]).toEqual([reviewRunProcessingKey(nextSnapshot)]);
  });

  it.each([
    ['missing PR', undefined, snapshot],
    ['mismatched PR', { ...pullRequest, pullNumber: 18 }, snapshot],
    ['missing snapshot', pullRequest, undefined],
    ['mismatched snapshot', pullRequest, { ...snapshot, headSha: 'b'.repeat(40) }],
  ] as const)('reports a %s without admission', async (_, pr, row) => {
    const original = store();
    const replacement = store();
    const ports = { ...original.ports };
    original.ports.resolvePullRequest.mockImplementationOnce(async () => {
      Object.assign(ports, replacement.ports);
      return pr;
    });
    original.ports.resolveSnapshot.mockResolvedValue(row);

    expect(await sweepWith(ports).run()).toEqual({ admitted: 0, reused: 0, failed: 1 });
    expect(original.ports.resolveSnapshot).toHaveBeenCalledTimes(pr === pullRequest ? 1 : 0);
    expect(original.ports.admitOnce).not.toHaveBeenCalled();
    expect(original.runs.size).toBe(0);
    for (const method of Object.values(replacement.ports)) expect(method).not.toHaveBeenCalled();
    expect(replacement.runs.size).toBe(0);
  });
});
