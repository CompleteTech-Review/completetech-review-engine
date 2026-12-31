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
const path = 'src/unicode.js';
const prefix = "const greeting = '雪';";
const composed = 'const café = "é";';
const decomposed = 'const café = "é";';
const request = {
  tenantId,
  runId,
  expectedRepository: 'acme/repo',
  expectedPullRequestNumber: 9,
  expectedHeadSha: head,
};

function gitBlob(bytes: Buffer): string {
  return createHash('sha1').update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex');
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function admitted(lines: readonly string[], finalNewline: boolean): AdmittedCaptureRead {
  const content = `${lines.join('\n')}${finalNewline ? '\n' : ''}`;
  const bytes = Buffer.from(content, 'utf8');
  const noNewlineMarker = finalNewline ? '' : '\\ No newline at end of file\n';
  const diff = [
    `diff --git a/${path} b/${path}`,
    '--- /dev/null',
    `+++ b/${path}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
    ...(finalNewline ? [] : [noNewlineMarker.trimEnd()]),
    '',
  ].join('\n');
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
        sha: gitBlob(bytes),
        additions: lines.length,
        deletions: 0,
        changes: lines.length,
        content,
      },
    ],
    diff,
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

function sequenceReader(reads: readonly AdmittedCaptureRead[]) {
  let index = 0;
  return {
    read: vi.fn(async () => reads[index++]!),
    close: vi.fn(async () => {}),
  } as unknown as AdmittedCaptureReader;
}

async function reviewFor(expected: string): Promise<MockReviewResult> {
  const content = `${prefix}\n${expected}`;
  const review = await runMockReview({
    tenantId,
    repository: request.expectedRepository,
    pullRequestNumber: request.expectedPullRequestNumber,
    headSha: head,
    files: [{ path, content }],
  });
  return {
    ...review,
    runId,
    findings: [
      {
        id: 'unicode-candidate',
        fingerprint: 'unicode-candidate',
        agentId: 'mock-reviewer',
        title: 'Update the Unicode value',
        body: 'Consider changing this value.',
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        status: 'open',
        file: path,
        line: 2,
        headSha: head,
      },
    ],
  };
}

describe('admitted suggestion preview preserves exact UTF-8 source text', () => {
  it.each([
    ['composed text with final newline', composed, true],
    ['decomposed text without final newline', decomposed, false],
  ] as const)(
    'renders the exact %s from two canonical reads',
    async (_label, expected, finalNewline) => {
      const capture = admitted([prefix, expected], finalNewline);
      const reader = sequenceReader([capture, structuredClone(capture)]);
      const review = await reviewFor(expected);
      const replacement = `${expected} // revised`;

      const payload = await previewAdmittedSuggestions(
        reader,
        request,
        review,
        [{ findingIndex: 0, expected, replacement }],
        [{ findingIndex: 0, side: 'RIGHT' }],
      );

      expect(payload.review.commit_id).toBe(head);
      expect(payload.review.comments).toHaveLength(1);
      expect(payload.review.comments[0]).toMatchObject({ path, line: 2, side: 'RIGHT' });
      expect(payload.review.comments[0]?.body).toContain('```suggestion\n' + replacement + '\n```');
      expect(payload.writes).toEqual([]);
      expect(reader.read).toHaveBeenCalledTimes(2);
    },
  );

  it('keeps only the ordinary comment for a visually similar byte-distinct expected line', async () => {
    const capture = admitted([prefix, composed], true);
    const reader = sequenceReader([capture, structuredClone(capture)]);
    const review = await reviewFor(composed);

    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      review,
      [{ findingIndex: 0, expected: decomposed, replacement: 'const café = "ok";' }],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );

    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
    expect(payload.writes).toEqual([]);
  });

  it('rejects a changed Git blob between admission reads', async () => {
    const original = admitted([prefix, composed], true);
    const changed = admitted([prefix, `${composed} `], true);
    const reader = sequenceReader([original, changed]);
    const review = await reviewFor(composed);

    await expect(previewAdmittedSuggestions(reader, request, review, [], [])).rejects.toThrow();
    expect(reader.read).toHaveBeenCalledTimes(2);
  });

  it('keeps a valid but unprovable range out of inline comments', async () => {
    const capture = admitted([prefix, composed], true);
    const reader = sequenceReader([capture, structuredClone(capture)]);
    const review = await reviewFor(composed);

    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      review,
      [{ findingIndex: 0, expected: composed, replacement: 'const café = "ok";' }],
      [{ findingIndex: 0, side: 'RIGHT', startLine: 3 }],
    );

    expect(payload.review.comments).toEqual([]);
    expect(payload.summary.findings.summaryOnly).toBe(1);
    expect(payload.writes).toEqual([]);
  });
});
