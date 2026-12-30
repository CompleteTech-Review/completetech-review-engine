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
const path = 'src/value.js';
const initialText = 'const first = 1;\nconst second = 2;\n';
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
        filename: path,
        status: 'added',
        sha: blob(initialText),
        additions: 2,
        deletions: 0,
        changes: 2,
        content: initialText,
      },
    ],
    diff: `diff --git a/${path} b/${path}\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,2 @@\n+const first = 1;\n+const second = 2;\n`,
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

function finding(idValue: string, title: string, line: number) {
  return {
    id: idValue,
    fingerprint: idValue,
    agentId: 'mock-reviewer',
    title,
    body: `Review ${title}.`,
    severity: 'high' as const,
    evidenceLevel: 'static_tool' as const,
    confidence: 1,
    status: 'open' as const,
    file: path,
    line,
    headSha: head,
  };
}

let review: MockReviewResult;
beforeAll(async () => {
  const initial = await runMockReview({
    tenantId,
    repository: request.expectedRepository,
    pullRequestNumber: 9,
    headSha: head,
    files: [{ path, content: initialText }],
  });
  review = {
    ...initial,
    runId,
    findings: [finding('first', 'First value', 1), finding('second', 'Second value', 2)],
  };
});

describe('preview candidate snapshot', () => {
  it('uses candidates, finding order and ranges captured before a deferred first read', async () => {
    const gate = deferred<AdmittedCaptureRead>();
    const candidate = {
      findingIndex: 0,
      expected: 'const first = 1;',
      replacement: 'const first = 3;',
    };
    const ranges = [{ findingIndex: 0, side: 'RIGHT' as const, startLine: 1 }];
    const mutableReview = structuredClone(review);
    const mutableReviewFields = mutableReview as unknown as { findings: { title: string }[] };
    const reader = {
      read: vi.fn().mockReturnValueOnce(gate.promise).mockResolvedValueOnce(admitted()),
      close: vi.fn(async () => {}),
    } as unknown as AdmittedCaptureReader;

    const pending = previewAdmittedSuggestions(reader, request, mutableReview, [candidate], ranges);
    candidate.expected = 'const first = 9;';
    candidate.replacement = 'unsafe altered text';
    mutableReviewFields.findings = [
      finding('second', 'Moved first', 1),
      finding('first', 'Moved second', 2),
    ];
    ranges[0]!.startLine = 2;
    gate.resolve(admitted());

    const payload = await pending;
    expect(payload.review.commit_id).toBe(head);
    const firstComment = payload.review.comments.find((comment) => comment.line === 1);
    expect(firstComment).toMatchObject({ path, line: 1, side: 'RIGHT' });
    expect(firstComment?.body).toContain('First value');
    expect(firstComment?.body).toContain('```suggestion\nconst first = 3;\n```');
    expect(payload.writes).toEqual([]);
  });

  it('keeps nested review and range data captured while the second read is pending', async () => {
    const secondGate = deferred<AdmittedCaptureRead>();
    const mutableReview = structuredClone(review);
    const mutableFinding = mutableReview.findings[0] as { title: string };
    const candidate = {
      findingIndex: 0,
      expected: 'const first = 1;',
      replacement: 'const first = 4;',
    };
    const ranges = [{ findingIndex: 0, side: 'RIGHT' as const, startLine: 1 }];
    const reader = {
      read: vi.fn().mockResolvedValueOnce(admitted()).mockReturnValueOnce(secondGate.promise),
      close: vi.fn(async () => {}),
    } as unknown as AdmittedCaptureReader;

    const pending = previewAdmittedSuggestions(reader, request, mutableReview, [candidate], ranges);
    await vi.waitFor(() => expect(reader.read).toHaveBeenCalledTimes(2));
    mutableFinding.title = 'Mutated while awaiting second read';
    candidate.replacement = 'mutated replacement';
    ranges[0]!.startLine = 2;
    secondGate.resolve(admitted());

    const payload = await pending;
    expect(payload.review.commit_id).toBe(head);
    expect(payload.review.comments[0]).toMatchObject({ line: 1, side: 'RIGHT' });
    expect(payload.review.comments[0]?.body).toContain('First value');
    expect(payload.review.comments[0]?.body).toContain('```suggestion\nconst first = 4;\n```');
    expect(payload.writes).toEqual([]);
  });

  it('keeps an unprovable placement summary-only', async () => {
    const payload = await previewAdmittedSuggestions(
      {
        read: vi.fn(async () => admitted()),
        close: vi.fn(async () => {}),
      } as unknown as AdmittedCaptureReader,
      request,
      review,
      [{ findingIndex: 0, expected: 'const first = 1;', replacement: 'const first = 3;' }],
      [{ findingIndex: 0, side: 'RIGHT', startLine: 3 }],
    );
    expect(payload.review.comments.find((comment) => comment.line === 1)).toBeUndefined();
    expect(payload.summary.findings.summaryOnly).toBeGreaterThan(0);
    expect(payload.writes).toEqual([]);
  });

  it('returns no payload when the second capture is changed or revoked', async () => {
    const changed = admitted();
    const changedCapture = changed.capture as { document: string; contentHash: string };
    changedCapture.document = changedCapture.document.replace(
      'const first = 1;',
      'const first = 8;',
    );
    changedCapture.contentHash = sha256(changedCapture.document);
    for (const second of [changed, undefined]) {
      const reader = {
        read: vi
          .fn()
          .mockResolvedValueOnce(admitted())
          .mockImplementationOnce(async () => {
            if (!second) throw new Error('revoked');
            return second;
          }),
        close: vi.fn(async () => {}),
      } as unknown as AdmittedCaptureReader;
      await expect(previewAdmittedSuggestions(reader, request, review, [], [])).rejects.toThrow();
      expect(reader.read).toHaveBeenCalledTimes(2);
    }
  });
});
