import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdmittedCaptureRead, AdmittedCaptureReader } from '@ctr/db';
import { runMockReview, type MockReviewResult } from '@ctr/review';
import { previewAdmittedSuggestions } from '../src/admitted-suggestion-preview.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const runId = '22222222-2222-2222-2222-222222222222';
const id = '33333333-3333-3333-3333-333333333333';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const filePath = 'src/repeated-value.ts';
const request = {
  tenantId,
  runId,
  expectedRepository: 'acme/repo',
  expectedPullRequestNumber: 12,
  expectedHeadSha: head,
};

// Line 1 uses a multibyte UTF-8 prefix (BMP accents, em dash, and non-BMP emoji)
// so byte offsets and UTF-16 code unit offsets differ from code-point counts.
// Lines 3 and 11 contain identical text in separate hunks.
// A deletion before hunk 2 (old line 4: `const obsolete = 0;`) shifts old line 12 to new line 11.
const multibytePrefix = '// café résumé — 🧪';
const headLines = [
  multibytePrefix,
  'export let value = 0;',
  'value = 1;',
  'export const gap1 = 10;',
  'export const gap2 = 20;',
  'export const gap3 = 30;',
  'export const gap4 = 40;',
  'export const gap5 = 50;',
  'export const gap6 = 60;',
  'export const tail = 1;',
  'value = 1;',
  'export const footer = 99;',
];
const content = `${headLines.join('\n')}\n`;
const diff = [
  `diff --git a/${filePath} b/${filePath}`,
  `--- a/${filePath}`,
  `+++ b/${filePath}`,
  '@@ -2,4 +2,3 @@',
  ' export let value = 0;',
  '-value = 0;',
  '+value = 1;',
  '-const obsolete = 0;',
  ' export const gap1 = 10;',
  '@@ -11,3 +10,3 @@',
  ' export const tail = 1;',
  '-value = 0;',
  '+value = 1;',
  ' export const footer = 99;',
  '',
].join('\n');

const blob = (text: string) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(text)}\0`)
    .update(text)
    .digest('hex');
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function createAdmittedCapture(): AdmittedCaptureRead {
  const binding = {
    tenantId,
    runId,
    snapshotId: id,
    repositoryId: id,
    pullNumber: request.expectedPullRequestNumber,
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
    pullNumber: request.expectedPullRequestNumber,
    headSha: head,
    baseSha: base,
    mergeBaseSha: base,
    files: [
      {
        filename: filePath,
        status: 'modified',
        sha: blob(content),
        additions: 2,
        deletions: 3,
        changes: 5,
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
      pullNumber: request.expectedPullRequestNumber,
      headSha: head,
      app: 'review',
      installationId: id,
      githubAppId: 2,
      document,
      contentHash: sha256(document),
    },
  };
}

function createTwoReadReader() {
  const read = vi.fn(async () => createAdmittedCapture());
  const close = vi.fn(async () => {});
  return {
    reader: { read, close } as unknown as AdmittedCaptureReader,
    read,
    close,
  };
}

function applySuggestionBlock(source: string, line: number, body: string): string {
  const match = /```suggestion\n([\s\S]*?)```/.exec(body);
  expect(match).not.toBeNull();
  const lines = source.split('\n');
  const hasFinalNewline = source.endsWith('\n');
  if (hasFinalNewline) lines.pop();
  const replacement = match![1]!.replace(/\n$/, '');
  const updated = [
    ...lines.slice(0, line - 1),
    ...(replacement === '' ? [] : replacement.split('\n')),
    ...lines.slice(line),
  ];
  if (hasFinalNewline && updated.length > 0) updated.push('');
  return updated.join('\n');
}

function makeReview(baseline: MockReviewResult, line: number, findingId = 'repeated-assignment') {
  return {
    ...structuredClone(baseline),
    runId,
    findings: [
      {
        id: findingId,
        fingerprint: findingId,
        agentId: 'mock-reviewer',
        title: 'Update repeated value assignment',
        body: 'Consider setting this value to 2.',
        severity: 'high' as const,
        evidenceLevel: 'static_tool' as const,
        confidence: 1,
        status: 'open' as const,
        file: filePath,
        line,
        headSha: head,
      },
    ],
  };
}

describe('admitted multi-hunk suggestions (offline evidence only)', () => {
  let baseline: MockReviewResult;

  beforeAll(async () => {
    baseline = await runMockReview({
      tenantId,
      repository: request.expectedRepository,
      pullRequestNumber: request.expectedPullRequestNumber,
      headSha: head,
      files: [{ path: filePath, content }],
    });
  });

  it('uses a multibyte prefix whose UTF-8 byte length exceeds UTF-16 and code-point lengths', () => {
    const byteLength = Buffer.byteLength(multibytePrefix, 'utf8');
    const codePointLength = Array.from(multibytePrefix).length;
    expect(byteLength).toBeGreaterThan(multibytePrefix.length);
    expect(multibytePrefix.length).toBeGreaterThan(codePointLength);
    expect(headLines[2]).toBe('value = 1;');
    expect(headLines[10]).toBe('value = 1;');
  });

  it('applies a second-hunk suggestion at the shifted right-side line without altering the identical first-hunk line', async () => {
    const { reader, read, close } = createTwoReadReader();
    const review = makeReview(baseline, 11, 'second-hunk-assignment');
    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      review,
      [{ findingIndex: 0, expected: 'value = 1;', replacement: 'value = 2;' }],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );

    expect(payload.review.commit_id).toBe(head);
    expect(payload.writes).toEqual([]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(close).not.toHaveBeenCalled();

    const [comment] = payload.review.comments;
    expect(comment).toMatchObject({ path: filePath, line: 11, side: 'RIGHT' });
    expect(comment?.body).toContain('```suggestion\nvalue = 2;\n```');

    const prospective = applySuggestionBlock(content, 11, comment!.body);
    const expectedLines = [...headLines];
    expectedLines[10] = 'value = 2;';
    expect(prospective).toBe(`${expectedLines.join('\n')}\n`);
    expect(prospective.split('\n')[0]).toBe(multibytePrefix);
    expect(prospective.split('\n')[2]).toBe('value = 1;');
    expect(prospective.split('\n')[10]).toBe('value = 2;');
  });

  it('applies a first-hunk suggestion only at line 3 and leaves the identical second-hunk line untouched', async () => {
    const { reader, read, close } = createTwoReadReader();
    const review = makeReview(baseline, 3, 'first-hunk-assignment');
    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      review,
      [{ findingIndex: 0, expected: 'value = 1;', replacement: 'value = 3;' }],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );

    expect(payload.review.commit_id).toBe(head);
    expect(payload.writes).toEqual([]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(close).not.toHaveBeenCalled();

    const [comment] = payload.review.comments;
    expect(comment).toMatchObject({ path: filePath, line: 3, side: 'RIGHT' });
    expect(comment?.body).toContain('```suggestion\nvalue = 3;\n```');

    const prospective = applySuggestionBlock(content, 3, comment!.body);
    const expectedLines = [...headLines];
    expectedLines[2] = 'value = 3;';
    expect(prospective).toBe(`${expectedLines.join('\n')}\n`);
    expect(prospective.split('\n')[2]).toBe('value = 3;');
    expect(prospective.split('\n')[10]).toBe('value = 1;');
  });

  it('keeps an ordinary positioned comment when the expected line is stale in the shifted hunk', async () => {
    const { reader, read } = createTwoReadReader();
    const review = makeReview(baseline, 11, 'stale-expected-line');
    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      review,
      [{ findingIndex: 0, expected: 'value = 0;', replacement: 'value = 2;' }],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );

    expect(payload.review.commit_id).toBe(head);
    expect(payload.writes).toEqual([]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(payload.summary.findings.inline).toBe(1);
    expect(payload.summary.findings.summaryOnly).toBe(0);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]).toMatchObject({ path: filePath, line: 11, side: 'RIGHT' });
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
  });

  it('falls back to the summary when a candidate range spans the untouched gap between hunks', async () => {
    const { reader, read } = createTwoReadReader();
    const review = makeReview(baseline, 11, 'cross-gap-range');
    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      review,
      [
        {
          findingIndex: 0,
          expected: headLines.slice(2, 11).join('\n'),
          replacement: 'value = 2;',
        },
      ],
      [{ findingIndex: 0, side: 'RIGHT', startLine: 3 }],
    );

    expect(payload.review.commit_id).toBe(head);
    expect(payload.writes).toEqual([]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(payload.review.comments).toEqual([]);
    expect(payload.summary.findings.inline).toBe(0);
    expect(payload.summary.findings.summaryOnly).toBe(1);
  });

  it('falls back to the summary when positioned inside the untouched gap between hunks', async () => {
    const { reader, read } = createTwoReadReader();
    // Line 6 (`export const gap3 = 30;`) lies in the untouched gap between hunk 1 (new 2..4)
    // and hunk 2 (new 10..12), so it is unprovable and falls back to the summary.
    const reviewAtGap = makeReview(baseline, 6, 'untouched-gap-line');
    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      reviewAtGap,
      [
        {
          findingIndex: 0,
          expected: 'export const gap3 = 30;',
          replacement: 'export const gap3 = 31;',
        },
      ],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );

    expect(payload.review.commit_id).toBe(head);
    expect(payload.writes).toEqual([]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(payload.review.comments).toEqual([]);
    expect(payload.summary.findings.inline).toBe(0);
    expect(payload.summary.findings.summaryOnly).toBe(1);
  });
});
