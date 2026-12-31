import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AdmittedCaptureReader, AdmittedCaptureRead } from '@ctr/db';
import {
  planAdmittedIncrementalComparison,
  readAdmittedSnapshot,
  type AdmittedIncrementalPins,
} from '../src/admitted-incremental-comparison.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const runId = '22222222-2222-2222-2222-222222222222';
const repositoryId = '33333333-3333-3333-3333-333333333333';
const previous = 'a'.repeat(40);
const head = 'b'.repeat(40);
const divergent = 'c'.repeat(40);
const pins: AdmittedIncrementalPins = {
  tenantId,
  runId,
  repositoryId,
  pullNumber: 9,
  headSha: head,
};
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const file = (filename: string, extra: Record<string, unknown> = {}) => ({
  filename,
  status: typeof extra.status === 'string' ? extra.status : 'modified',
  sha: 'd'.repeat(40),
  ...(typeof extra.previousFilename === 'string'
    ? { previousFilename: extra.previousFilename }
    : {}),
  additions: 1,
  deletions: 2,
  changes: 3,
  content: null,
});
function admitted(
  options: { baseSha?: string; mergeBaseSha?: string; files?: unknown[] } = {},
): AdmittedCaptureRead {
  const binding = {
    tenantId,
    runId,
    snapshotId: repositoryId,
    repositoryId,
    pullNumber: 9,
    headSha: head,
    app: 'review' as const,
    installationId: repositoryId,
    githubAppId: 2,
    githubInstallationId: 3,
    githubRepositoryId: 4,
    owner: 'acme',
    repo: 'repo',
  };
  const document = JSON.stringify({
    schemaVersion: 1,
    app: 'review',
    installationId: 3,
    repositoryId: 4,
    owner: 'acme',
    repo: 'repo',
    pullNumber: 9,
    headSha: head,
    baseSha: options.baseSha ?? previous,
    mergeBaseSha: options.mergeBaseSha ?? previous,
    files: options.files ?? [
      file('src/current.ts', { previousFilename: 'src/old.ts', status: 'renamed' }),
      file('src/deleted.ts', { status: 'removed' }),
    ],
    diff: 'captured diff',
  });
  return {
    binding,
    capture: {
      tenantId,
      runId,
      snapshotId: repositoryId,
      repositoryId,
      pullNumber: 9,
      headSha: head,
      app: 'review',
      installationId: repositoryId,
      githubAppId: 2,
      document,
      contentHash: sha256(document),
    },
  };
}
function reader(
  result: () => AdmittedCaptureRead | Promise<AdmittedCaptureRead> = () => admitted(),
) {
  return {
    read: vi.fn(async () => result()),
    close: vi.fn(async () => {}),
  } as unknown as AdmittedCaptureReader;
}
const inventory = {
  previousReviewedSha: previous,
  agents: [
    { id: 'current-agent', paths: ['src/current.ts'] },
    { id: 'old-agent', paths: ['src/old.ts'] },
    { id: 'deleted-agent', paths: ['src/deleted.ts'] },
    { id: 'unrelated-agent', paths: ['docs/guide.md'] },
  ],
  findings: [
    { id: 'open-one', status: 'open' as const },
    { id: 'open-two', status: 'open' as const },
    { id: 'closed', status: 'closed' as const },
  ],
};

describe('admitted incremental comparison', () => {
  it.each([['merge base matches', divergent, previous]])(
    'plans for %s',
    async (_label, baseSha, mergeBaseSha) => {
      const result = await planAdmittedIncrementalComparison(
        reader(() => admitted({ baseSha, mergeBaseSha })),
        pins,
        inventory,
      );
      expect(result.eligible).toBe(true);
      if (result.eligible) {
        expect(result.plan.agents).toEqual(['current-agent', 'deleted-agent', 'old-agent']);
        expect(result.plan.verifications).toEqual([
          { findingId: 'open-one', headSha: head },
          { findingId: 'open-two', headSha: head },
        ]);
      }
    },
  );

  it('withholds the list when only the PR base matches the previous review', async () => {
    const result = await planAdmittedIncrementalComparison(
      reader(() => admitted({ baseSha: previous, mergeBaseSha: divergent })),
      pins,
      inventory,
    );
    expect(result).toMatchObject({ eligible: false, plan: null });
  });

  it('withholds the cumulative list when both comparison origins diverge', async () => {
    const result = await planAdmittedIncrementalComparison(
      reader(() => admitted({ baseSha: divergent, mergeBaseSha: divergent })),
      pins,
      inventory,
    );
    expect(result).toMatchObject({ eligible: false, plan: null });
  });

  it('returns the checked snapshot independently through the internal reader', async () => {
    const result = await readAdmittedSnapshot(reader(), pins);
    expect(result.snapshot.headSha).toBe(head);
    expect(result.snapshot.files).toHaveLength(2);
  });

  it('rejects a revoked read and corrupt capture bytes', async () => {
    await expect(
      planAdmittedIncrementalComparison(
        reader(() => {
          throw new Error('revoked');
        }),
        pins,
        inventory,
      ),
    ).rejects.toThrow('revoked');
    const original = admitted();
    const corrupt = { ...original, capture: { ...original.capture, contentHash: '0'.repeat(64) } };
    await expect(
      readAdmittedSnapshot(
        reader(() => corrupt),
        pins,
      ),
    ).rejects.toThrow('Invalid admitted incremental comparison');
  });

  it('honors cancellation before and after the reader returns', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(readAdmittedSnapshot(reader(), pins, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    const afterRead = new AbortController();
    const source = reader(() => {
      afterRead.abort();
      return admitted();
    });
    await expect(readAdmittedSnapshot(source, pins, afterRead.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});
