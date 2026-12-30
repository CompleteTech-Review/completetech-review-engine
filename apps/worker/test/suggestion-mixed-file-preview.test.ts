import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AdmittedCaptureReader, AdmittedCaptureRead } from '@ctr/db';
import { runMockReview, type MockReviewResult } from '@ctr/review';
import { previewAdmittedSuggestions } from '../src/admitted-suggestion-preview.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const runId = '22222222-2222-2222-2222-222222222222';
const id = '33333333-3333-3333-3333-333333333333';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const expected = 'same line';
const original = `${expected}\ncontext two\nmiddle\ncontext four\n${expected}\n`;
const paths = ['src/valid.txt', 'src/stale.txt', 'src/crossing.txt', 'src/sanitized.txt'];
const request = {
  tenantId,
  runId,
  expectedRepository: 'acme/repo',
  expectedPullRequestNumber: 9,
  expectedHeadSha: head,
};
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const blob = (text: string) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(text)}\0`)
    .update(text)
    .digest('hex');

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
  const diffs = paths.map(
    (path) =>
      `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,2 +1,2 @@\n-old line\n+${expected}\n context two\n@@ -5 +5 @@\n-old line\n+${expected}\n`,
  );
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
    files: paths.map((filename) => ({
      filename,
      status: 'modified',
      sha: blob(original),
      additions: 2,
      deletions: 2,
      changes: 4,
      content: original,
    })),
    diff: diffs.join(''),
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
      contentHash: sha256(document),
    },
  };
}

function finding(file: string, line: number, title: string) {
  return {
    id: title,
    fingerprint: title,
    agentId: 'mock-reviewer',
    title,
    body: `Review ${title}.`,
    severity: 'high' as const,
    evidenceLevel: 'static_tool' as const,
    confidence: 1,
    status: 'open' as const,
    file,
    line,
    headSha: head,
  };
}

describe('admitted mixed-file suggestion preview', () => {
  it('serializes edits against their own files and preserves inline and summary fallback', async () => {
    const baseline = await runMockReview({
      tenantId,
      repository: request.expectedRepository,
      pullRequestNumber: request.expectedPullRequestNumber,
      headSha: head,
      files: paths.map((path) => ({ path, content: original })),
    });
    const review: MockReviewResult = {
      ...baseline,
      runId,
      findings: [
        finding(paths[0]!, 1, 'Valid edit'),
        finding(paths[1]!, 1, 'Stale expected line'),
        finding(paths[2]!, 5, 'Range crosses hunks'),
        finding(paths[3]!, 1, 'Sanitized replacement'),
      ],
    };
    const reader = {
      read: vi.fn(async () => admitted()),
      close: vi.fn(async () => {}),
    } as unknown as AdmittedCaptureReader;
    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      review,
      [
        { findingIndex: 0, expected, replacement: 'valid replacement' },
        { findingIndex: 1, expected: 'different expected line', replacement: 'stale replacement' },
        { findingIndex: 2, expected, replacement: 'crossing replacement' },
        { findingIndex: 3, expected, replacement: 'same (sanitized)' },
      ],
      [
        { findingIndex: 0, side: 'RIGHT', startLine: 1 },
        { findingIndex: 1, side: 'RIGHT', startLine: 1 },
        { findingIndex: 2, side: 'RIGHT', startLine: 1 },
        { findingIndex: 3, side: 'RIGHT', startLine: 1 },
      ],
    );

    expect(payload.review.commit_id).toBe(head);
    expect(payload.writes).toEqual([]);
    expect(payload.summary.findings).toEqual({ total: 4, inline: 3, summaryOnly: 1 });
    const comments = new Map(payload.review.comments.map((comment) => [comment.path, comment]));
    expect([...comments.keys()].sort()).toEqual([paths[0], paths[1], paths[3]].sort());
    expect(comments.get(paths[0]!)?.body).toContain('```suggestion\nvalid replacement\n```');
    expect(comments.get(paths[1]!)?.body).not.toContain('```suggestion');
    expect(comments.get(paths[3]!)?.body).not.toContain('```suggestion');
    expect(comments.get(paths[1]!)?.line).toBe(1);
    expect(comments.get(paths[3]!)?.line).toBe(1);

    const emitted = new Map<string, string>();
    for (const [path, comment] of comments) {
      const match = comment.body.match(/```suggestion\n([\s\S]*?)\n```/);
      if (!match) continue;
      const lines = original.split('\n');
      lines[comment.line - 1] = match[1]!;
      emitted.set(path, lines.join('\n'));
    }
    expect(emitted).toEqual(
      new Map([[paths[0]!, 'valid replacement\ncontext two\nmiddle\ncontext four\nsame line\n']]),
    );
    for (const path of paths.slice(1)) expect(emitted.has(path)).toBe(false);
    expect(payload.review.body).toContain('Range crosses hunks');
    expect(reader.read).toHaveBeenCalledTimes(2);
  });

  it('rejects a revoked second capture', async () => {
    const reader = {
      read: vi.fn().mockResolvedValueOnce(admitted()).mockRejectedValueOnce(new Error('revoked')),
      close: vi.fn(async () => {}),
    } as unknown as AdmittedCaptureReader;
    const baseline = await runMockReview({
      tenantId,
      repository: request.expectedRepository,
      pullRequestNumber: request.expectedPullRequestNumber,
      headSha: head,
      files: paths.map((path) => ({ path, content: original })),
    });
    await expect(
      previewAdmittedSuggestions(reader, request, { ...baseline, runId }, [], []),
    ).rejects.toThrow();
    expect(reader.read).toHaveBeenCalledTimes(2);
  });
});
