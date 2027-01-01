import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdmittedCaptureReader, AdmittedCaptureRead } from '@ctr/db';
import { runMockReview, type MockReviewResult } from '@ctr/review';
import {
  previewAdmittedSuggestions,
  previewAdmittedSuggestionsWithPostedFingerprints,
} from '../src/admitted-suggestion-preview.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const id = '33333333-3333-3333-3333-333333333333';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const path = 'src/value.js';
const expected = 'const value = 1;';
const content = `${expected}\n`;
const runId = '22222222-2222-2222-2222-222222222222';
const request = {
  tenantId,
  runId,
  expectedRepository: 'acme/repo',
  expectedPullRequestNumber: 9,
  expectedHeadSha: head,
};
const blob = (text: string) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(text)}\0`)
    .update(text)
    .digest('hex');
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function admitted(headSha = head): AdmittedCaptureRead {
  const binding = {
    tenantId,
    runId,
    snapshotId: id,
    repositoryId: id,
    pullNumber: 9,
    headSha,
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
    headSha,
    baseSha: base,
    mergeBaseSha: base,
    files: [
      {
        filename: path,
        status: 'added',
        sha: blob(content),
        additions: 1,
        deletions: 0,
        changes: 1,
        content,
      },
    ],
    diff: `diff --git a/${path} b/${path}\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+${expected}\n`,
  });
  return {
    binding,
    capture: {
      tenantId,
      runId,
      snapshotId: id,
      repositoryId: id,
      pullNumber: 9,
      headSha,
      app: 'review',
      installationId: id,
      githubAppId: 2,
      document,
      contentHash: sha256(document),
    },
  };
}
function fakeReader(read: () => AdmittedCaptureRead | Promise<AdmittedCaptureRead> = admitted) {
  return {
    read: vi.fn(async () => read()),
    close: vi.fn(async () => {}),
  } as unknown as AdmittedCaptureReader;
}
let review: MockReviewResult;
beforeAll(async () => {
  review = await runMockReview({
    tenantId,
    repository: request.expectedRepository,
    pullRequestNumber: 9,
    headSha: head,
    files: [{ path, content }],
  });
  review = {
    ...review,
    runId,
    findings: [
      {
        id: 'candidate',
        fingerprint: 'candidate',
        agentId: 'mock-reviewer',
        title: 'Change value',
        body: 'Consider updating this value.',
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        status: 'open',
        file: path,
        line: 1,
        headSha: head,
      },
    ],
  };
});

describe('admitted suggestion preview', () => {
  it('renders a right-side candidate from the admitted snapshot and reviewed commit without writes', async () => {
    const reader = fakeReader();
    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      review,
      [{ findingIndex: 0, expected, replacement: 'const value = 2;' }],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );
    expect(payload.review.commit_id).toBe(head);
    expect(payload.review.comments[0]).toMatchObject({ path, line: 1, side: 'RIGHT' });
    expect(payload.review.comments[0]?.body).toContain('```suggestion\nconst value = 2;\n```');
    expect(payload.writes).toEqual([]);
    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(reader.close).not.toHaveBeenCalled();
  });

  it('replays a second push with confirmed history before applying surviving edits', async () => {
    const secondHead = 'c'.repeat(40);
    const firstFingerprint = 'confirmed-on-first-push';
    const survivingFingerprint = 'unconfirmed-on-first-push';
    const secondReview: MockReviewResult = {
      ...review,
      headSha: secondHead,
      fingerprintIdentity: {
        algorithm: 'ctr-finding/v2',
        anchorCodec: 'typescript-5.9.3/ast-v1',
      },
      findings: [
        {
          ...review.findings[0]!,
          id: 'confirmed',
          fingerprint: firstFingerprint,
          headSha: secondHead,
        },
        {
          ...review.findings[0]!,
          id: 'surviving',
          fingerprint: survivingFingerprint,
          headSha: secondHead,
        },
      ],
    };
    const history = {
      tenantId,
      repository: request.expectedRepository,
      pullRequestNumber: request.expectedPullRequestNumber,
      fingerprintIdentity: secondReview.fingerprintIdentity!,
      fingerprints: [firstFingerprint],
    };
    const payload = await previewAdmittedSuggestionsWithPostedFingerprints(
      fakeReader(() => admitted(secondHead)),
      { ...request, expectedHeadSha: secondHead },
      secondReview,
      [
        { findingIndex: 0, expected, replacement: 'const value = 2;' },
        { findingIndex: 1, expected, replacement: 'const value = 3;' },
      ],
      [
        { findingIndex: 0, side: 'RIGHT' },
        { findingIndex: 1, side: 'RIGHT' },
      ],
      history,
    );

    expect(payload.payload.review.commit_id).toBe(secondHead);
    expect(payload.payload.review.comments).toHaveLength(1);
    expect(payload.payload.review.comments[0]?.body).toContain(
      '```suggestion\nconst value = 3;\n```',
    );
    expect(payload.payload.review.comments[0]?.body).not.toContain('const value = 2;');
    expect(payload.payload.writes).toEqual([]);
    expect(payload.postedOnSuccess).toEqual([survivingFingerprint]);
  });

  it('returns no plan when posted history has a mismatched scope', async () => {
    const history = {
      tenantId: '44444444-4444-4444-4444-444444444444',
      repository: request.expectedRepository,
      pullRequestNumber: request.expectedPullRequestNumber,
      fingerprintIdentity: { algorithm: 'ctr-finding/v2', anchorCodec: 'typescript-5.9.3/ast-v1' },
      fingerprints: ['confirmed'],
    };
    await expect(
      previewAdmittedSuggestionsWithPostedFingerprints(
        fakeReader(),
        request,
        { ...review, fingerprintIdentity: history.fingerprintIdentity },
        [],
        [],
        history,
      ),
    ).rejects.toThrow();
  });

  it.each([
    ['tenant', { ...request, tenantId: '44444444-4444-4444-4444-444444444444' }],
    ['run', { ...request, runId: '44444444-4444-4444-4444-444444444444' }],
    ['repository', { ...request, expectedRepository: 'other/repo' }],
    ['pull request', { ...request, expectedPullRequestNumber: 10 }],
    ['head', { ...request, expectedHeadSha: 'c'.repeat(40) }],
  ] as const)('rejects a mismatched %s before composition', async (_label, mismatch) => {
    const reader = fakeReader();
    await expect(previewAdmittedSuggestions(reader, mismatch, review, [], [])).rejects.toThrow();
    expect(reader.read).not.toHaveBeenCalled();
  });

  it.each(['tenant', 'run', 'repository', 'pull request', 'head'] as const)(
    'rejects a reader binding with a mismatched %s',
    async (identity) => {
      const value = admitted();
      const binding = { ...value.binding };
      if (identity === 'tenant') binding.tenantId = '44444444-4444-4444-4444-444444444444';
      if (identity === 'run') binding.runId = '44444444-4444-4444-4444-444444444444';
      if (identity === 'repository') binding.owner = 'other';
      if (identity === 'pull request') binding.pullNumber = 10;
      if (identity === 'head') binding.headSha = 'c'.repeat(40);
      await expect(
        previewAdmittedSuggestions(
          fakeReader(() => ({ ...value, binding })),
          request,
          review,
          [],
          [],
        ),
      ).rejects.toThrow();
    },
  );

  it.each(['unavailable', 'revoked'])(
    'rejects %s capture acquisition or revalidation',
    async (mode) => {
      let reads = 0;
      const reader = fakeReader(() => {
        reads += 1;
        if (mode === 'unavailable' || reads === 2) throw new Error(mode);
        return admitted();
      });
      await expect(previewAdmittedSuggestions(reader, request, review, [], [])).rejects.toThrow();
      expect(reader.read).toHaveBeenCalledTimes(mode === 'revoked' ? 2 : 1);
    },
  );

  it('keeps unprovable positions summary-only', async () => {
    const payload = await previewAdmittedSuggestions(
      fakeReader(),
      request,
      review,
      [{ findingIndex: 0, expected, replacement: 'const value = 2;' }],
      [{ findingIndex: 0, side: 'RIGHT', startLine: 2 }],
    );
    expect(payload.review.comments).toEqual([]);
    expect(payload.summary.findings.summaryOnly).toBe(1);
  });

  it.each([
    { expected: 'const value = 0;', replacement: 'const value = 2;' },
    { expected, replacement: 'const value = ;' },
    { expected, replacement: 'const value = {2};' },
  ])('keeps an ordinary positioned comment when the candidate is refused', async (candidate) => {
    const payload = await previewAdmittedSuggestions(
      fakeReader(),
      request,
      review,
      [{ findingIndex: 0, ...candidate }],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
    expect(payload.writes).toEqual([]);
  });

  it('rejects a changed admission between reads', async () => {
    const first = admitted();
    const changed = { ...first, capture: { ...first.capture, contentHash: 'd'.repeat(64) } };
    const reader = fakeReader().read as unknown as ReturnType<typeof vi.fn>;
    reader.mockResolvedValueOnce(first).mockResolvedValueOnce(changed);
    await expect(
      previewAdmittedSuggestions(
        { read: reader, close: async () => {} } as unknown as AdmittedCaptureReader,
        request,
        review,
        [],
        [],
      ),
    ).rejects.toThrow();
  });

  it.each(['admission IDs', 'document bytes with a recomputed hash'] as const)(
    'rejects an aliased read that mutates the first observation: %s',
    async (mutation) => {
      const shared = admitted();
      const mutable = shared as unknown as {
        binding: { snapshotId: string };
        capture: { snapshotId: string; document: string; contentHash: string };
      };
      const reader = {
        read: vi
          .fn()
          .mockResolvedValueOnce(shared)
          .mockImplementationOnce(async () => {
            if (mutation === 'admission IDs') {
              mutable.binding.snapshotId = '44444444-4444-4444-4444-444444444444';
              mutable.capture.snapshotId = mutable.binding.snapshotId;
            } else {
              const document = JSON.parse(mutable.capture.document) as Record<string, unknown>;
              document.diff = 'changed document bytes';
              mutable.capture.document = JSON.stringify(document);
              mutable.capture.contentHash = sha256(mutable.capture.document);
            }
            return shared;
          }),
        close: vi.fn(async () => {}),
      } as unknown as AdmittedCaptureReader;

      await expect(previewAdmittedSuggestions(reader, request, review, [], [])).rejects.toThrow();
      expect(reader.read).toHaveBeenCalledTimes(2);
    },
  );

  it('keeps the request and reviewed identity captured before either read', async () => {
    const mutableRequest = { ...request };
    const mutableReview = { ...review };
    const reader = {
      read: vi
        .fn()
        .mockResolvedValueOnce(admitted())
        .mockImplementationOnce(async () => {
          mutableRequest.expectedHeadSha = 'c'.repeat(40);
          mutableRequest.expectedRepository = 'other/repo';
          mutableReview.headSha = 'c'.repeat(40);
          mutableReview.repository = 'other/repo';
          return admitted();
        }),
      close: vi.fn(async () => {}),
    } as unknown as AdmittedCaptureReader;

    const payload = await previewAdmittedSuggestions(reader, mutableRequest, mutableReview, [], []);
    expect(payload.review.commit_id).toBe(head);
    expect(payload.writes).toEqual([]);
  });

  it('rejects cancellation after the second read and returns no payload', async () => {
    const controller = new AbortController();
    let reads = 0;
    const reader = {
      read: vi.fn().mockImplementation(async () => {
        reads += 1;
        if (reads === 2) controller.abort();
        return admitted();
      }),
      close: vi.fn(async () => {}),
    } as unknown as AdmittedCaptureReader;
    await expect(
      previewAdmittedSuggestions(reader, request, review, [], [], controller.signal),
    ).rejects.toThrow();
    expect(reader.read).toHaveBeenCalledTimes(2);
  });

  it('accepts equivalent reads allocated separately and keeps the original commit', async () => {
    const reader = fakeReader(admitted);
    const payload = await previewAdmittedSuggestions(reader, request, review, [], []);
    expect(payload.review.commit_id).toBe(head);
    expect(payload.writes).toEqual([]);
    expect(reader.read).toHaveBeenCalledTimes(2);
  });
});
