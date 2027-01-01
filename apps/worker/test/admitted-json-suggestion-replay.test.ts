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
const jsonPath = 'config/settings.json';
const jsoncPath = 'config/settings.jsonc';
const notesPath = 'notes/context.txt';

const jsonContent = ['{', '  "alpha": 1,', '  "beta": 2', '}'].join('\n') + '\n';
const notesContent = 'Deployment configuration context.\n';
const expected = '  "beta": 2';
const validReplacement = '  "beta": 20';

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

function modifiedJsonDiff(filename: string): string {
  return [
    `diff --git a/${filename} b/${filename}`,
    `--- a/${filename}`,
    `+++ b/${filename}`,
    '@@ -1,4 +1,4 @@',
    ' {',
    '   "alpha": 1,',
    '-  "beta": 1',
    '+  "beta": 2',
    ' }',
  ].join('\n');
}

function addedNotesDiff(filename: string): string {
  return [
    `diff --git a/${filename} b/${filename}`,
    '--- /dev/null',
    `+++ b/${filename}`,
    '@@ -0,0 +1 @@',
    `+${notesContent.trimEnd()}`,
  ].join('\n');
}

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
  const files = [
    {
      filename: jsonPath,
      status: 'modified' as const,
      sha: blob(jsonContent),
      additions: 1,
      deletions: 1,
      changes: 2,
      content: jsonContent,
    },
    {
      filename: jsoncPath,
      status: 'modified' as const,
      sha: blob(jsonContent),
      additions: 1,
      deletions: 1,
      changes: 2,
      content: jsonContent,
    },
    {
      filename: notesPath,
      status: 'added' as const,
      sha: blob(notesContent),
      additions: 1,
      deletions: 0,
      changes: 1,
      content: notesContent,
    },
  ];
  const diff =
    [modifiedJsonDiff(jsonPath), modifiedJsonDiff(jsoncPath), addedNotesDiff(notesPath)].join(
      '\n',
    ) + '\n';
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
    files,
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

function fakeReader(read: () => AdmittedCaptureRead | Promise<AdmittedCaptureRead> = admitted) {
  return {
    read: vi.fn(async () => read()),
    close: vi.fn(async () => {}),
  } as unknown as AdmittedCaptureReader;
}

let baseReview: MockReviewResult;
beforeAll(async () => {
  baseReview = await runMockReview({
    tenantId,
    repository: request.expectedRepository,
    pullRequestNumber: 9,
    headSha: head,
    files: [
      { path: jsonPath, content: jsonContent },
      { path: jsoncPath, content: jsonContent },
      { path: notesPath, content: notesContent },
    ],
  });
});

function reviewFor(file: string, line = 3): MockReviewResult {
  return {
    ...baseReview,
    runId,
    findings: [
      {
        id: 'json-candidate',
        fingerprint: 'json-candidate',
        agentId: 'mock-reviewer',
        title: 'Adjust JSON value',
        body: 'Consider updating this configuration value.',
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        status: 'open',
        file,
        line,
        headSha: head,
      },
    ],
  };
}

describe('admitted strict JSON suggestion replay', () => {
  it('renders a valid right-side JSON replacement against the reviewed commit without writes', async () => {
    const reader = fakeReader();
    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      reviewFor(jsonPath),
      [{ findingIndex: 0, expected, replacement: validReplacement }],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );

    expect(payload.review.commit_id).toBe(head);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]).toMatchObject({ path: jsonPath, line: 3, side: 'RIGHT' });
    expect(payload.review.comments[0]?.body).toContain(
      '\n\n```suggestion\n' + validReplacement + '\n```',
    );
    expect(payload.writes).toEqual([]);
    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(reader.close).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: 'trailing comma before closing brace',
      file: jsonPath,
      candidateExpected: expected,
      replacement: '  "beta": 20,',
    },
    {
      label: 'deletion leaving a trailing comma on the preceding unchanged line',
      file: jsonPath,
      candidateExpected: expected,
      replacement: '',
    },
    {
      label: 'invalid escape sequence',
      file: jsonPath,
      candidateExpected: expected,
      replacement: '  "beta": "\\q-rejected"',
    },
    {
      label: 'mismatched expected text',
      file: jsonPath,
      candidateExpected: '  "beta": 999',
      replacement: '  "beta": 21',
    },
    {
      label: 'valid replacement targeting a JSONC file',
      file: jsoncPath,
      candidateExpected: expected,
      replacement: validReplacement,
    },
  ])(
    'retains an ordinary positioned comment without suggestion markup or leakage for $label',
    async ({ file, candidateExpected, replacement }) => {
      const reader = fakeReader();
      const payload = await previewAdmittedSuggestions(
        reader,
        request,
        reviewFor(file),
        [{ findingIndex: 0, expected: candidateExpected, replacement }],
        [{ findingIndex: 0, side: 'RIGHT' }],
      );

      expect(payload.review.commit_id).toBe(head);
      expect(payload.review.comments).toHaveLength(1);
      expect(payload.review.comments[0]).toMatchObject({ path: file, line: 3, side: 'RIGHT' });
      expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
      if (replacement !== '') {
        expect(JSON.stringify(payload)).not.toContain(replacement);
      }
      expect(payload.writes).toEqual([]);
      expect(reader.read).toHaveBeenCalledTimes(2);
      expect(reader.close).not.toHaveBeenCalled();
    },
  );

  it('keeps an unprovable position summary-only without writes or replacement leakage', async () => {
    const reader = fakeReader();
    const leaked = '  "beta": 22';
    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      reviewFor(jsonPath),
      [{ findingIndex: 0, expected, replacement: leaked }],
      [{ findingIndex: 0, side: 'RIGHT', startLine: 9 }],
    );

    expect(payload.review.commit_id).toBe(head);
    expect(payload.review.comments).toEqual([]);
    expect(payload.summary.findings.summaryOnly).toBe(1);
    expect(JSON.stringify(payload)).not.toContain(leaked);
    expect(payload.writes).toEqual([]);
    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(reader.close).not.toHaveBeenCalled();
  });

  it('rejects a revoked second admission read without returning a payload', async () => {
    let reads = 0;
    const reader = fakeReader(() => {
      reads += 1;
      if (reads === 2) throw new Error('revoked');
      return admitted();
    });

    await expect(
      previewAdmittedSuggestions(
        reader,
        request,
        reviewFor(jsonPath),
        [{ findingIndex: 0, expected, replacement: validReplacement }],
        [{ findingIndex: 0, side: 'RIGHT' }],
      ),
    ).rejects.toThrow();
    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(reader.close).not.toHaveBeenCalled();
  });
});
