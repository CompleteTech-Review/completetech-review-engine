import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdmittedCaptureReader, AdmittedCaptureRead } from '@ctr/db';
import { runMockReview, type MockReviewResult } from '@ctr/review';
import { previewAdmittedSuggestions } from '../src/admitted-suggestion-preview.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const runId = '22222222-2222-2222-2222-222222222222';
const id = '33333333-3333-3333-3333-333333333333';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const file = 'src/value.js';
const content = 'const value = 1;\n';
const request = {
  tenantId,
  runId,
  expectedRepository: 'acme/repo',
  expectedPullRequestNumber: 9,
  expectedHeadSha: head,
};
const key = { tenantId, runId, expectedHeadSha: head };
const hash = (value: string, algorithm = 'sha256') =>
  createHash(algorithm).update(value).digest('hex');

function admitted(): AdmittedCaptureRead {
  const binding = {
    tenantId,
    runId,
    snapshotId: id,
    repositoryId: id,
    pullNumber: 9,
    headSha: head,
    app: 'review' as const,
    installationId: id,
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
    baseSha: base,
    mergeBaseSha: base,
    files: [
      {
        filename: file,
        status: 'added',
        sha: hash(`blob ${Buffer.byteLength(content)}\0${content}`, 'sha1'),
        additions: 1,
        deletions: 0,
        changes: 1,
        content,
      },
    ],
    diff: `diff --git a/${file} b/${file}\n--- /dev/null\n+++ b/${file}\n@@ -0,0 +1 @@\n+const value = 1;\n`,
  });
  return {
    binding,
    capture: {
      tenantId,
      runId,
      snapshotId: id,
      repositoryId: id,
      pullNumber: 9,
      headSha: head,
      app: 'review',
      installationId: id,
      githubAppId: 2,
      document,
      contentHash: hash(document),
    },
  };
}

function reader(
  read: (key: {
    tenantId: string;
    runId: string;
    expectedHeadSha: string;
  }) => Promise<AdmittedCaptureRead> | AdmittedCaptureRead,
) {
  return { read: vi.fn(read), close: vi.fn(async () => {}) } as unknown as AdmittedCaptureReader;
}

let review: MockReviewResult;
beforeAll(async () => {
  const initial = await runMockReview({
    tenantId,
    repository: request.expectedRepository,
    pullRequestNumber: request.expectedPullRequestNumber,
    headSha: head,
    files: [{ path: file, content }],
  });
  review = { ...initial, runId };
});

describe('admitted preview read keys', () => {
  it('uses separate pristine keys when the reader mutates the first key before resolving and during its second call', async () => {
    const observed: Array<{ tenantId: string; runId: string; expectedHeadSha: string }> = [];
    let firstKey: { tenantId: string; runId: string; expectedHeadSha: string } | undefined;
    const captureReader = reader((received) => {
      observed.push({ ...received });
      if (observed.length === 1) {
        firstKey = received;
        received.tenantId = '44444444-4444-4444-4444-444444444444';
        return Promise.resolve().then(() => admitted());
      }
      if (firstKey) firstKey.expectedHeadSha = 'c'.repeat(40);
      received.runId = '55555555-5555-5555-5555-555555555555';
      return admitted();
    });

    const payload = await previewAdmittedSuggestions(captureReader, request, review, [], []);
    expect(observed).toEqual([key, key]);
    expect(payload.review.commit_id).toBe(head);
    expect(payload.writes).toEqual([]);
  });

  it('returns no payload when the second read revokes access', async () => {
    let calls = 0;
    const captureReader = reader(() => {
      calls += 1;
      if (calls === 2) throw new Error('revoked');
      return admitted();
    });
    await expect(
      previewAdmittedSuggestions(captureReader, request, review, [], []),
    ).rejects.toThrow();
    expect(calls).toBe(2);
  });

  it('does not enter the reader when already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const captureReader = reader(() => admitted());
    await expect(
      previewAdmittedSuggestions(captureReader, request, review, [], [], controller.signal),
    ).rejects.toThrow();
    expect(captureReader.read).not.toHaveBeenCalled();
  });

  it('accepts two equivalent independent captures and preserves the reviewed commit', async () => {
    const captures: AdmittedCaptureRead[] = [];
    const captureReader = reader(() => {
      const value = admitted();
      captures.push(value);
      return value;
    });
    const payload = await previewAdmittedSuggestions(captureReader, request, review, [], []);
    expect(captures).toHaveLength(2);
    expect(captures[0]).not.toBe(captures[1]);
    expect(payload.review.commit_id).toBe(head);
    expect(payload.writes).toEqual([]);
  });
});
