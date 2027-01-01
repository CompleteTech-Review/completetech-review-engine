import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdmittedCaptureRead, AdmittedCaptureReader } from '@ctr/db';
import { runMockReview, type MockReviewResult } from '@ctr/review';
import {
  previewAdmittedSuggestions,
  type SuggestionCandidate,
  type SuggestionRange,
} from '../src/admitted-suggestion-preview.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const runId = '22222222-2222-2222-2222-222222222222';
const id = '33333333-3333-3333-3333-333333333333';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const repository = 'acme/repo';
const pullRequestNumber = 17;

const request = {
  tenantId,
  runId,
  expectedRepository: repository,
  expectedPullRequestNumber: pullRequestNumber,
  expectedHeadSha: head,
};

const blob = (text: string) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(text)}\0`)
    .update(text)
    .digest('hex');
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

interface SnapshotFile {
  readonly filename: string;
  readonly previousFilename?: string;
  readonly status: 'renamed' | 'copied' | 'unchanged';
  readonly sha: string;
  readonly additions: number;
  readonly deletions: number;
  readonly changes: number;
  readonly content: string;
}

function buildAdmittedRead(files: readonly SnapshotFile[], diff: string): AdmittedCaptureRead {
  const binding = {
    tenantId,
    runId,
    snapshotId: id,
    repositoryId: id,
    pullNumber: pullRequestNumber,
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
    pullNumber: pullRequestNumber,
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
      pullNumber: pullRequestNumber,
      headSha: head,
      app: 'review',
      installationId: id,
      githubAppId: 2,
      document,
      contentHash: sha256(document),
    },
  };
}

function fakeReader(reads: readonly AdmittedCaptureRead[]) {
  let index = 0;
  return {
    read: vi.fn(async () => {
      const value = reads[Math.min(index, reads.length - 1)];
      index += 1;
      return value!;
    }),
    close: vi.fn(async () => {}),
  } as unknown as AdmittedCaptureReader;
}

// Edited rename fixture with distinct old and new paths and a source-only deletion line.
const renameOldPath = 'src/legacy-total.js';
const renameNewPath = 'src/current-total.js';
const renameOldLines = [
  'export function computeTotal(price) {',
  '  const legacyRate = 1;',
  '  const removedSourceOnly = true;',
  '  const base = price + legacyRate;',
  '  return base;',
  '}',
];
const renameNewLines = [
  'export function computeTotal(price) {',
  '  const currentRate = 2;',
  '  const base = price + currentRate;',
  '  return base;',
  '}',
];
const renameOldContent = `${renameOldLines.join('\n')}\n`;
const renameNewContent = `${renameNewLines.join('\n')}\n`;
const renameOldSha = blob(renameOldContent);
const renameNewSha = blob(renameNewContent);

function buildRenameDiff(overrides?: {
  gitHeader?: string;
  similarity?: string;
  renameFrom?: string;
  renameTo?: string;
  oldHeader?: string;
  newHeader?: string;
  includeHunk?: boolean;
}): string {
  const gitHeader = overrides?.gitHeader ?? `diff --git a/${renameOldPath} b/${renameNewPath}`;
  const similarity = overrides?.similarity ?? 'similarity index 65%';
  const renameFrom = overrides?.renameFrom ?? `rename from ${renameOldPath}`;
  const renameTo = overrides?.renameTo ?? `rename to ${renameNewPath}`;
  const oldHeader = overrides?.oldHeader ?? `--- a/${renameOldPath}`;
  const newHeader = overrides?.newHeader ?? `+++ b/${renameNewPath}`;
  const headerLines = [
    gitHeader,
    similarity,
    renameFrom,
    renameTo,
    `index ${renameOldSha.slice(0, 12)}..${renameNewSha.slice(0, 12)} 100644`,
    oldHeader,
    newHeader,
  ];
  if (overrides?.includeHunk === false) {
    return `${headerLines.join('\n')}\n`;
  }
  return (
    [
      ...headerLines,
      '@@ -1,6 +1,5 @@',
      ' export function computeTotal(price) {',
      '-  const legacyRate = 1;',
      '-  const removedSourceOnly = true;',
      '-  const base = price + legacyRate;',
      '+  const currentRate = 2;',
      '+  const base = price + currentRate;',
      '   return base;',
      ' }',
    ].join('\n') + '\n'
  );
}

function buildRenameFiles(): SnapshotFile[] {
  return [
    {
      filename: renameNewPath,
      previousFilename: renameOldPath,
      status: 'renamed',
      sha: renameNewSha,
      additions: 2,
      deletions: 3,
      changes: 5,
      content: renameNewContent,
    },
  ];
}

// Edited copy fixture where the original still exists and both files contain the candidate text.
const copySourcePath = 'src/shared-calc.js';
const copyDestPath = 'src/copied-calc.js';
const copyCandidateLine = 'const sharedValue = 1;';
const copySourceLines = [
  'const sharedHeader = 1;',
  copyCandidateLine,
  'const variant = 10;',
  'const sharedTail = 9;',
];
const copyDestLines = [
  'const sharedHeader = 1;',
  copyCandidateLine,
  'const variant = 20;',
  'const sharedTail = 9;',
];
const copySourceContent = `${copySourceLines.join('\n')}\n`;
const copyDestContent = `${copyDestLines.join('\n')}\n`;
const copySourceSha = blob(copySourceContent);
const copyDestSha = blob(copyDestContent);

function buildCopyDiff(overrides?: {
  copyFrom?: string;
  copyTo?: string;
  includeDestHunk?: boolean;
}): string {
  const sourceSection = [
    `diff --git a/${copySourcePath} b/${copySourcePath}`,
    `index ${copySourceSha.slice(0, 12)}..${copySourceSha.slice(0, 12)} 100644`,
    `--- a/${copySourcePath}`,
    `+++ b/${copySourcePath}`,
  ].join('\n');
  const destHeader = [
    `diff --git a/${copySourcePath} b/${copyDestPath}`,
    'similarity index 75%',
    overrides?.copyFrom ?? `copy from ${copySourcePath}`,
    overrides?.copyTo ?? `copy to ${copyDestPath}`,
    `index ${copySourceSha.slice(0, 12)}..${copyDestSha.slice(0, 12)} 100644`,
    `--- a/${copySourcePath}`,
    `+++ b/${copyDestPath}`,
  ];
  const destSection =
    overrides?.includeDestHunk === false
      ? destHeader.join('\n')
      : [
          ...destHeader,
          '@@ -1,4 +1,4 @@',
          ' const sharedHeader = 1;',
          ` ${copyCandidateLine}`,
          '-const variant = 10;',
          '+const variant = 20;',
          ' const sharedTail = 9;',
        ].join('\n');
  return `${sourceSection}\n${destSection}\n`;
}

function buildCopyFiles(): SnapshotFile[] {
  return [
    {
      filename: copySourcePath,
      status: 'unchanged',
      sha: copySourceSha,
      additions: 0,
      deletions: 0,
      changes: 0,
      content: copySourceContent,
    },
    {
      filename: copyDestPath,
      previousFilename: copySourcePath,
      status: 'copied',
      sha: copyDestSha,
      additions: 1,
      deletions: 1,
      changes: 2,
      content: copyDestContent,
    },
  ];
}

let baseReview: MockReviewResult;
beforeAll(async () => {
  baseReview = await runMockReview({
    tenantId,
    repository,
    pullRequestNumber,
    headSha: head,
    files: [{ path: renameNewPath, content: renameNewContent }],
  });
});

function buildReview(
  file: string,
  line: number,
  _content: string,
  title = 'Update line',
): MockReviewResult {
  return {
    ...baseReview,
    runId,
    findings: [
      {
        id: 'path-transition-finding',
        fingerprint: 'path-transition-finding',
        agentId: 'mock-reviewer',
        title,
        body: 'Review this transition edit.',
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

describe('admitted path transition suggestions', () => {
  it('renders an edited rename suggestion on the exact destination path and right-side range', async () => {
    const admitted = buildAdmittedRead(buildRenameFiles(), buildRenameDiff());
    const reader = fakeReader([admitted, admitted]);
    const review = await buildReview(renameNewPath, 3, renameNewContent, 'Adjust rename edit');
    const candidates: SuggestionCandidate[] = [
      {
        findingIndex: 0,
        expected: '  const currentRate = 2;\n  const base = price + currentRate;',
        replacement: '  const currentRate = 3;\n  const base = price + currentRate;',
      },
    ];
    const ranges: SuggestionRange[] = [{ findingIndex: 0, side: 'RIGHT', startLine: 2 }];

    const payload = await previewAdmittedSuggestions(reader, request, review, candidates, ranges);

    expect(payload.review.commit_id).toBe(head);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]).toMatchObject({
      path: renameNewPath,
      start_line: 2,
      start_side: 'RIGHT',
      line: 3,
      side: 'RIGHT',
    });
    expect(payload.review.comments[0]?.body).toContain(
      '```suggestion\n  const currentRate = 3;\n  const base = price + currentRate;\n```',
    );
    expect(payload.review.comments[0]?.path).not.toBe(renameOldPath);
    expect(payload.writes).toEqual([]);
    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(reader.read).toHaveBeenNthCalledWith(
      1,
      { tenantId, runId, expectedHeadSha: head },
      undefined,
    );
    expect(reader.read).toHaveBeenNthCalledWith(
      2,
      { tenantId, runId, expectedHeadSha: head },
      undefined,
    );
    expect(reader.close).not.toHaveBeenCalled();
  });

  it('renders an edited copy suggestion only on the destination path when the original still exists', async () => {
    const admitted = buildAdmittedRead(buildCopyFiles(), buildCopyDiff());
    const reader = fakeReader([admitted, admitted]);
    const review = await buildReview(copyDestPath, 2, copyDestContent, 'Update copied value');
    const candidates: SuggestionCandidate[] = [
      {
        findingIndex: 0,
        expected: copyCandidateLine,
        replacement: 'const sharedValue = 2;',
      },
    ];
    const ranges: SuggestionRange[] = [{ findingIndex: 0, side: 'RIGHT' }];

    const payload = await previewAdmittedSuggestions(reader, request, review, candidates, ranges);

    expect(payload.review.commit_id).toBe(head);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]).toMatchObject({
      path: copyDestPath,
      line: 2,
      side: 'RIGHT',
    });
    expect(payload.review.comments[0]?.body).toContain(
      '```suggestion\nconst sharedValue = 2;\n```',
    );
    expect(payload.review.comments.some((comment) => comment.path === copySourcePath)).toBe(false);
    expect(payload.writes).toEqual([]);
    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(reader.close).not.toHaveBeenCalled();
  });

  it.each([
    ['diff --git header', { gitHeader: `diff --git a/${renameOldPath} b/src/wrong.js` }],
    ['rename from header', { renameFrom: 'rename from src/wrong-old.js' }],
    ['rename to header', { renameTo: 'rename to src/wrong-new.js' }],
    ['--- header', { oldHeader: '--- a/src/wrong-old.js' }],
    ['+++ header', { newHeader: '+++ b/src/wrong-new.js' }],
    ['extended header kind mismatch', { renameFrom: `copy from ${renameOldPath}` }],
  ] as const)('keeps findings summary-only when %s is altered', async (_label, override) => {
    const admitted = buildAdmittedRead(buildRenameFiles(), buildRenameDiff(override));
    const reader = fakeReader([admitted, admitted]);
    const review = await buildReview(renameNewPath, 2, renameNewContent);

    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      review,
      [
        {
          findingIndex: 0,
          expected: '  const currentRate = 2;',
          replacement: '  const currentRate = 3;',
        },
      ],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );

    expect(payload.review.comments).toEqual([]);
    expect(payload.summary.findings.summaryOnly).toBe(1);
    expect(payload.writes).toEqual([]);
    expect(reader.read).toHaveBeenCalledTimes(2);
  });

  it('prevents suggestions when the destination hunk is removed', async () => {
    const renameAdmitted = buildAdmittedRead(
      buildRenameFiles(),
      buildRenameDiff({ includeHunk: false }),
    );
    const renameReader = fakeReader([renameAdmitted, renameAdmitted]);
    const renameReview = await buildReview(renameNewPath, 2, renameNewContent);

    const renamePayload = await previewAdmittedSuggestions(
      renameReader,
      request,
      renameReview,
      [
        {
          findingIndex: 0,
          expected: '  const currentRate = 2;',
          replacement: '  const currentRate = 3;',
        },
      ],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );

    expect(renamePayload.review.comments).toEqual([]);
    expect(renamePayload.summary.findings.summaryOnly).toBe(1);
    expect(renamePayload.writes).toEqual([]);

    const copyAdmitted = buildAdmittedRead(
      buildCopyFiles(),
      buildCopyDiff({ includeDestHunk: false }),
    );
    const copyReader = fakeReader([copyAdmitted, copyAdmitted]);
    const copyReview = await buildReview(copyDestPath, 2, copyDestContent);

    const copyPayload = await previewAdmittedSuggestions(
      copyReader,
      request,
      copyReview,
      [
        {
          findingIndex: 0,
          expected: copyCandidateLine,
          replacement: 'const sharedValue = 2;',
        },
      ],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );

    expect(copyPayload.review.comments).toEqual([]);
    expect(copyPayload.summary.findings.summaryOnly).toBe(1);
    expect(copyPayload.writes).toEqual([]);
  });

  it('does not attach a suggestion to a source-only LEFT deletion line', async () => {
    const admitted = buildAdmittedRead(buildRenameFiles(), buildRenameDiff());
    const reader = fakeReader([admitted, admitted]);
    const review = await buildReview(renameNewPath, 3, renameOldContent, 'Source-only line');

    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      review,
      [
        {
          findingIndex: 0,
          expected: '  const removedSourceOnly = true;',
          replacement: '  const removedSourceOnly = false;',
        },
      ],
      [{ findingIndex: 0, side: 'LEFT' }],
    );

    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]).toMatchObject({
      path: renameNewPath,
      line: 3,
      side: 'LEFT',
    });
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
    expect(payload.writes).toEqual([]);
    expect(reader.read).toHaveBeenCalledTimes(2);
  });

  it('keeps findings targeting the removed previousFilename summary-only', async () => {
    const admitted = buildAdmittedRead(buildRenameFiles(), buildRenameDiff());
    const reader = fakeReader([admitted, admitted]);
    const review = await buildReview(renameOldPath, 2, renameOldContent, 'Old path finding');

    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      review,
      [
        {
          findingIndex: 0,
          expected: '  const legacyRate = 1;',
          replacement: '  const legacyRate = 2;',
        },
      ],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );

    expect(payload.review.comments).toEqual([]);
    expect(payload.summary.findings.summaryOnly).toBe(1);
    expect(payload.writes).toEqual([]);
    expect(reader.read).toHaveBeenCalledTimes(2);
  });

  it('rejects the payload when the second admission changes the transition metadata', async () => {
    const first = buildAdmittedRead(buildCopyFiles(), buildCopyDiff());
    const secondFiles = buildCopyFiles().map((file) =>
      file.filename === copyDestPath ? { ...file, previousFilename: 'src/other-source.js' } : file,
    );
    const second = buildAdmittedRead(
      secondFiles,
      buildCopyDiff({ copyFrom: 'copy from src/other-source.js' }),
    );
    const reader = fakeReader([first, second]);
    const review = await buildReview(copyDestPath, 2, copyDestContent, 'Copy transition');

    await expect(
      previewAdmittedSuggestions(
        reader,
        request,
        review,
        [
          {
            findingIndex: 0,
            expected: copyCandidateLine,
            replacement: 'const sharedValue = 2;',
          },
        ],
        [{ findingIndex: 0, side: 'RIGHT' }],
      ),
    ).rejects.toThrow();

    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(reader.close).not.toHaveBeenCalled();
  });
});
