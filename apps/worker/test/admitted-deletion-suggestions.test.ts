import { createHash } from 'node:crypto';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import type { AdmittedCaptureRead, AdmittedCaptureReader } from '@ctr/db';
import { runMockReview, type MockReviewResult } from '@ctr/review';
import {
  previewAdmittedSuggestions,
  type AdmittedSuggestionPreviewRequest,
  type SuggestionCandidate,
  type SuggestionRange,
} from '../src/admitted-suggestion-preview.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const runId = '22222222-2222-2222-2222-222222222222';
const id = '33333333-3333-3333-3333-333333333333';
const headSha = 'a'.repeat(40);
const baseSha = 'b'.repeat(40);
const repository = 'acme/repo';
const pullRequestNumber = 9;
const EMPTY_SUGGESTION_FENCE = '\n\n```suggestion\n```';

const request: AdmittedSuggestionPreviewRequest = {
  tenantId,
  runId,
  expectedRepository: repository,
  expectedPullRequestNumber: pullRequestNumber,
  expectedHeadSha: headSha,
};

function blobSha(text: string): string {
  return createHash('sha1')
    .update(`blob ${Buffer.byteLength(text)}\0`)
    .update(text)
    .digest('hex');
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

interface FixtureFile {
  readonly filename: string;
  readonly status: 'added' | 'modified';
  readonly content: string;
  readonly additions: number;
  readonly deletions: number;
  readonly diff: string;
}

function addedFileDiff(filename: string, content: string): { diff: string; additions: number } {
  const hasFinalNewline = content.endsWith('\n');
  const lines = content.split('\n');
  if (hasFinalNewline) lines.pop();
  const body = lines
    .map((line, idx) => {
      const prefix = `+${line}`;
      if (!hasFinalNewline && idx === lines.length - 1) {
        return `${prefix}\n\\ No newline at end of file`;
      }
      return prefix;
    })
    .join('\n');
  const diff = [
    `diff --git a/${filename} b/${filename}`,
    '--- /dev/null',
    `+++ b/${filename}`,
    `@@ -0,0 +1,${lines.length} @@`,
    body,
    '',
  ].join('\n');
  return { diff, additions: lines.length };
}

function addedFixtureFile(filename: string, content: string): FixtureFile {
  const { diff, additions } = addedFileDiff(filename, content);
  return {
    filename,
    status: 'added',
    content,
    additions,
    deletions: 0,
    diff,
  };
}

function admittedFromFiles(files: readonly FixtureFile[]): AdmittedCaptureRead {
  const binding = {
    tenantId,
    runId,
    snapshotId: id,
    repositoryId: id,
    pullNumber: pullRequestNumber,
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
    pullNumber: pullRequestNumber,
    headSha,
    baseSha,
    mergeBaseSha: baseSha,
    files: files.map((file) => ({
      filename: file.filename,
      status: file.status,
      sha: blobSha(file.content),
      additions: file.additions,
      deletions: file.deletions,
      changes: file.additions + file.deletions,
      content: file.content,
    })),
    diff: files.map((file) => file.diff).join(''),
  });
  return {
    binding,
    capture: {
      tenantId,
      runId,
      snapshotId: id,
      repositoryId: id,
      pullNumber: pullRequestNumber,
      headSha,
      app: 'review',
      installationId: id,
      githubAppId: 2,
      document,
      contentHash: sha256(document),
    },
  };
}

function fakeReader(files: readonly FixtureFile[]) {
  const read = vi.fn(async () => admittedFromFiles(files));
  const close = vi.fn(async () => {});
  return {
    reader: { read, close } as unknown as AdmittedCaptureReader,
    read,
    close,
  };
}

async function buildReview(
  files: readonly FixtureFile[],
  findings: readonly {
    id: string;
    file: string;
    line: number;
    title: string;
    body?: string;
    confidence?: number;
  }[],
): Promise<MockReviewResult> {
  const base = await runMockReview({
    tenantId,
    repository,
    pullRequestNumber,
    headSha,
    files: files.map((file) => ({ path: file.filename, content: file.content })),
  });
  return {
    ...base,
    runId,
    policy: {
      ...base.policy,
      values: {
        ...base.policy.values,
        maxInlineComments: Math.max(base.policy.values.maxInlineComments, findings.length + 2),
      },
    },
    findings: findings.map((item) => ({
      id: item.id,
      fingerprint: item.id,
      agentId: 'mock-reviewer',
      title: item.title,
      body: item.body ?? `Review finding for ${item.id}.`,
      severity: 'high' as const,
      evidenceLevel: 'static_tool' as const,
      confidence: item.confidence ?? 1,
      status: 'open' as const,
      file: item.file,
      line: item.line,
      headSha,
    })),
  };
}

/** Independently remove 1-based [startLine..endLine] from a fixture file. */
function removeLines(content: string, startLine: number, endLine: number): string {
  const hasFinalNewline = content.endsWith('\n');
  const lines = content.split('\n');
  if (hasFinalNewline) lines.pop();
  const next = [...lines.slice(0, startLine - 1), ...lines.slice(endLine)];
  if (hasFinalNewline && next.length > 0) next.push('');
  return next.join('\n');
}

function isValidTypeScript(filename: string, source: string): boolean {
  const diagnostics = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: { jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ESNext },
    reportDiagnostics: true,
  }).diagnostics;
  return !diagnostics?.some((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
}

function isValidJson(source: string): boolean {
  try {
    JSON.parse(source);
    return true;
  } catch {
    return false;
  }
}

describe('admitted deletion suggestions (empty replacement branch)', () => {
  it('deletes an entire right-side TypeScript line with exact empty suggestion fence', async () => {
    const filename = 'src/single.ts';
    const content = [
      'export const keep = 1;',
      'const unused = 2;',
      'export const total = keep + 1;',
      '',
    ].join('\n');
    const files = [addedFixtureFile(filename, content)];
    const expected = 'const unused = 2;';
    const prospective = removeLines(content, 2, 2);
    expect(prospective).toBe('export const keep = 1;\nexport const total = keep + 1;\n');
    expect(isValidTypeScript(filename, prospective)).toBe(true);

    const review = await buildReview(files, [
      { id: 'delete-unused', file: filename, line: 2, title: 'Remove unused binding' },
    ]);
    const { reader, read, close } = fakeReader(files);
    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      review,
      [{ findingIndex: 0, expected, replacement: '' }],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );

    expect(payload.review.commit_id).toBe(headSha);
    expect(payload.check.head_sha).toBe(headSha);
    expect(payload.review.comments).toHaveLength(1);
    const comment = payload.review.comments[0]!;
    expect(comment).toMatchObject({ path: filename, line: 2, side: 'RIGHT' });
    expect(comment.start_line).toBeUndefined();
    expect(comment.start_side).toBeUndefined();
    expect(comment.body.endsWith(EMPTY_SUGGESTION_FENCE)).toBe(true);
    expect(comment.body).not.toContain('```suggestion\n\n```');
    expect(payload.summary.findings).toEqual({ total: 1, inline: 1, summaryOnly: 0 });
    expect(payload.noiseBudget.inlineFindingIds).toEqual(['delete-unused']);
    expect(payload.writes).toEqual([]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledWith({ tenantId, runId, expectedHeadSha: headSha }, undefined);
    expect(close).not.toHaveBeenCalled();
  });

  it('deletes a multiline right-side TypeScript range inside one hunk', async () => {
    const filename = 'src/multiline.ts';
    const content = [
      'export const kept = 1;',
      'const firstUnused = 2;',
      'const secondUnused = 3;',
      'export const result = kept * 2;',
      '',
    ].join('\n');
    const files = [addedFixtureFile(filename, content)];
    const expected = 'const firstUnused = 2;\nconst secondUnused = 3;';
    const prospective = removeLines(content, 2, 3);
    expect(prospective).toBe('export const kept = 1;\nexport const result = kept * 2;\n');
    expect(isValidTypeScript(filename, prospective)).toBe(true);

    const review = await buildReview(files, [
      { id: 'delete-range', file: filename, line: 3, title: 'Remove unused block' },
    ]);
    const { reader } = fakeReader(files);
    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      review,
      [{ findingIndex: 0, expected, replacement: '' }],
      [{ findingIndex: 0, side: 'RIGHT', startLine: 2 }],
    );

    expect(payload.review.commit_id).toBe(headSha);
    expect(payload.review.comments).toHaveLength(1);
    const comment = payload.review.comments[0]!;
    expect(comment).toMatchObject({
      path: filename,
      start_line: 2,
      start_side: 'RIGHT',
      line: 3,
      side: 'RIGHT',
    });
    expect(comment.body.endsWith(EMPTY_SUGGESTION_FENCE)).toBe(true);
    expect(payload.summary.findings).toEqual({ total: 1, inline: 1, summaryOnly: 0 });
    expect(payload.writes).toEqual([]);
  });

  it.each([
    { label: 'with trailing newline', trailingNewline: true },
    { label: 'without trailing newline', trailingNewline: false },
  ])('deletes the final TypeScript line $label', async ({ trailingNewline }) => {
    const filename = trailingNewline ? 'src/final-nl.ts' : 'src/final-no-nl.ts';
    const content = trailingNewline
      ? 'export const kept = 1;\nconst trailingUnused = 2;\n'
      : 'export const kept = 1;\nconst trailingUnused = 2;';
    const expected = 'const trailingUnused = 2;';
    const prospective = removeLines(content, 2, 2);
    expect(prospective).toBe(
      trailingNewline ? 'export const kept = 1;\n' : 'export const kept = 1;',
    );
    expect(isValidTypeScript(filename, prospective)).toBe(true);

    const files = [addedFixtureFile(filename, content)];
    const review = await buildReview(files, [
      { id: 'delete-final-ts', file: filename, line: 2, title: 'Remove final unused line' },
    ]);
    const { reader } = fakeReader(files);
    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      review,
      [{ findingIndex: 0, expected, replacement: '' }],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );

    expect(payload.review.commit_id).toBe(headSha);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]).toMatchObject({ path: filename, line: 2, side: 'RIGHT' });
    expect(payload.review.comments[0]?.body.endsWith(EMPTY_SUGGESTION_FENCE)).toBe(true);
    expect(payload.writes).toEqual([]);
  });

  it.each([
    {
      label: 'valid standalone JSON line removal (trailing newline)',
      filename: 'config/valid-nl.json',
      content: '{\n  "keep": true\n}\n',
      startLine: 2,
      line: 2,
      expected: '  "keep": true',
      valid: true,
    },
    {
      label: 'valid standalone JSON line removal (no trailing newline)',
      filename: 'config/valid-no-nl.json',
      content: '{\n  "keep": true\n}',
      startLine: 2,
      line: 2,
      expected: '  "keep": true',
      valid: true,
    },
    {
      label: 'invalid JSON after removing last property leaving trailing comma',
      filename: 'config/trailing-comma.json',
      content: '{\n  "first": 1,\n  "second": 2\n}\n',
      startLine: 3,
      line: 3,
      expected: '  "second": 2',
      valid: false,
    },
    {
      label: 'invalid JSON after removing required closing brace',
      filename: 'config/missing-brace.json',
      content: '{\n  "first": 1\n}\n',
      startLine: 3,
      line: 3,
      expected: '}',
      valid: false,
    },
  ])('checks strict JSON deletion validity: $label', async (testCase) => {
    const prospective = removeLines(testCase.content, testCase.startLine, testCase.line);
    expect(isValidJson(prospective)).toBe(testCase.valid);

    const files = [addedFixtureFile(testCase.filename, testCase.content)];
    const review = await buildReview(files, [
      {
        id: 'json-delete',
        file: testCase.filename,
        line: testCase.line,
        title: 'Delete JSON line',
      },
    ]);
    const { reader } = fakeReader(files);
    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      review,
      [{ findingIndex: 0, expected: testCase.expected, replacement: '' }],
      [
        {
          findingIndex: 0,
          side: 'RIGHT',
          ...(testCase.startLine === testCase.line ? {} : { startLine: testCase.startLine }),
        },
      ],
    );

    expect(payload.review.commit_id).toBe(headSha);
    expect(payload.review.comments).toHaveLength(1);
    const comment = payload.review.comments[0]!;
    expect(comment).toMatchObject({ path: testCase.filename, line: testCase.line, side: 'RIGHT' });
    if (testCase.valid) {
      expect(comment.body.endsWith(EMPTY_SUGGESTION_FENCE)).toBe(true);
    } else {
      expect(comment.body).not.toContain('```suggestion');
    }
    expect(payload.summary.findings).toEqual({ total: 1, inline: 1, summaryOnly: 0 });
    expect(payload.writes).toEqual([]);
  });

  it('refuses deletion of a required TypeScript delimiter and keeps an ordinary comment', async () => {
    const filename = 'src/delimiter.ts';
    const content = [
      'export function add(a: number, b: number): number {',
      '  return a + b;',
      '}',
      '',
    ].join('\n');
    const prospective = removeLines(content, 3, 3);
    expect(isValidTypeScript(filename, prospective)).toBe(false);

    const files = [addedFixtureFile(filename, content)];
    const review = await buildReview(files, [
      { id: 'delete-brace', file: filename, line: 3, title: 'Remove closing brace' },
    ]);
    const { reader } = fakeReader(files);
    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      review,
      [{ findingIndex: 0, expected: '}', replacement: '' }],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );

    expect(payload.review.commit_id).toBe(headSha);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]).toMatchObject({ path: filename, line: 3, side: 'RIGHT' });
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
    expect(payload.summary.findings).toEqual({ total: 1, inline: 1, summaryOnly: 0 });
    expect(payload.noiseBudget.inlineFindingIds).toEqual(['delete-brace']);
    expect(payload.noiseBudget.summaryFindingIds).toEqual([]);
    expect(payload.writes).toEqual([]);
  });

  it('refuses deletion when expected text is stale and keeps an ordinary comment', async () => {
    const filename = 'src/stale.ts';
    const content = 'export const keep = 1;\nconst actualUnused = 2;\n';
    const files = [addedFixtureFile(filename, content)];
    const review = await buildReview(files, [
      { id: 'stale-delete', file: filename, line: 2, title: 'Remove stale line' },
    ]);
    const { reader } = fakeReader(files);
    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      review,
      [{ findingIndex: 0, expected: 'const olderUnused = 99;', replacement: '' }],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );

    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]).toMatchObject({ path: filename, line: 2, side: 'RIGHT' });
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
    expect(payload.summary.findings).toEqual({ total: 1, inline: 1, summaryOnly: 0 });
    expect(payload.noiseBudget.inlineFindingIds).toEqual(['stale-delete']);
    expect(payload.writes).toEqual([]);
  });

  it('refuses deletion on the left side and keeps an ordinary comment', async () => {
    const filename = 'src/left.ts';
    const oldLine = 'const removed = 1;';
    const content = 'export const kept = 2;\n';
    const files: FixtureFile[] = [
      {
        filename,
        status: 'modified',
        content,
        additions: 1,
        deletions: 1,
        diff: [
          `diff --git a/${filename} b/${filename}`,
          `--- a/${filename}`,
          `+++ b/${filename}`,
          '@@ -1 +1 @@',
          `-${oldLine}`,
          '+export const kept = 2;',
          '',
        ].join('\n'),
      },
    ];
    const review = await buildReview(files, [
      { id: 'left-delete', file: filename, line: 1, title: 'Removed old line' },
    ]);
    const { reader } = fakeReader(files);
    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      review,
      [{ findingIndex: 0, expected: oldLine, replacement: '' }],
      [{ findingIndex: 0, side: 'LEFT' }],
    );

    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]).toMatchObject({ path: filename, line: 1, side: 'LEFT' });
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
    expect(payload.summary.findings).toEqual({ total: 1, inline: 1, summaryOnly: 0 });
    expect(payload.noiseBudget.inlineFindingIds).toEqual(['left-delete']);
    expect(payload.writes).toEqual([]);
  });

  it('routes an unprovable range to summary-only findings', async () => {
    const filename = 'src/unprovable.ts';
    const content = 'export const first = 1;\nconst unused = 2;\n';
    const files = [addedFixtureFile(filename, content)];
    const review = await buildReview(files, [
      { id: 'unprovable-range', file: filename, line: 2, title: 'Unprovable deletion range' },
    ]);
    const { reader } = fakeReader(files);
    const payload = await previewAdmittedSuggestions(
      reader,
      request,
      review,
      [{ findingIndex: 0, expected: 'const unused = 2;', replacement: '' }],
      [{ findingIndex: 0, side: 'RIGHT', startLine: 3 }],
    );

    expect(payload.review.comments).toEqual([]);
    expect(payload.summary.findings).toEqual({ total: 1, inline: 0, summaryOnly: 1 });
    expect(payload.noiseBudget.inlineFindingIds).toEqual([]);
    expect(payload.noiseBudget.summaryFindingIds).toEqual(['unprovable-range']);
    const summarySection = payload.review.body.split('### Summary-only findings')[1]!;
    expect(summarySection).toContain('Unprovable deletion range');
    expect(payload.writes).toEqual([]);
  });

  it('distinguishes ordinary comments from summary-only findings while an unrelated valid edit survives', async () => {
    const tsFile = 'src/mixed.ts';
    const tsContent = [
      'export function compute(x: number): number {',
      '  const stale = 0;',
      '  return x + 1;',
      '}',
      'export const value = 1;',
      '',
    ].join('\n');
    const jsonFile = 'config/mixed.json';
    const jsonContent = '{\n  "a": 1,\n  "b": 2\n}\n';
    const files = [addedFixtureFile(tsFile, tsContent), addedFixtureFile(jsonFile, jsonContent)];

    // Confirm independently which edits stay valid
    expect(
      isValidTypeScript(
        tsFile,
        tsContent.replace('export const value = 1;', 'export const value = 2;'),
      ),
    ).toBe(true);
    expect(isValidJson(removeLines(jsonContent, 3, 3))).toBe(false);

    const review = await buildReview(files, [
      {
        id: 'invalid-json-delete',
        file: jsonFile,
        line: 3,
        title: 'Delete trailing JSON property',
        confidence: 0.99,
      },
      {
        id: 'stale-ts-delete',
        file: tsFile,
        line: 2,
        title: 'Delete stale TS line',
        confidence: 0.98,
      },
      {
        id: 'unprovable-ts-delete',
        file: tsFile,
        line: 4,
        title: 'Unprovable brace range',
        confidence: 0.97,
      },
      {
        id: 'valid-unrelated-edit',
        file: tsFile,
        line: 5,
        title: 'Update value constant',
        confidence: 0.96,
      },
    ]);
    const candidates: SuggestionCandidate[] = [
      { findingIndex: 0, expected: '  "b": 2', replacement: '' },
      { findingIndex: 1, expected: '  const wrong = 0;', replacement: '' },
      { findingIndex: 2, expected: '}', replacement: '' },
      {
        findingIndex: 3,
        expected: 'export const value = 1;',
        replacement: 'export const value = 2;',
      },
    ];
    const ranges: SuggestionRange[] = [
      { findingIndex: 0, side: 'RIGHT' },
      { findingIndex: 1, side: 'RIGHT' },
      { findingIndex: 2, side: 'RIGHT', startLine: 5 },
      { findingIndex: 3, side: 'RIGHT' },
    ];

    const { reader, read, close } = fakeReader(files);
    const payload = await previewAdmittedSuggestions(reader, request, review, candidates, ranges);

    expect(payload.review.commit_id).toBe(headSha);
    expect(payload.summary.findings).toEqual({ total: 4, inline: 3, summaryOnly: 1 });
    expect(payload.noiseBudget.inlineFindingIds).toEqual([
      'invalid-json-delete',
      'stale-ts-delete',
      'valid-unrelated-edit',
    ]);
    expect(payload.noiseBudget.summaryFindingIds).toEqual(['unprovable-ts-delete']);

    const byKey = (path: string, line: number) =>
      payload.review.comments.find((comment) => comment.path === path && comment.line === line);

    // Ordinary comments retained without suggestion markup
    const jsonComment = byKey(jsonFile, 3)!;
    expect(jsonComment).toMatchObject({ path: jsonFile, line: 3, side: 'RIGHT' });
    expect(jsonComment.body).not.toContain('```suggestion');

    const staleComment = byKey(tsFile, 2)!;
    expect(staleComment).toMatchObject({ path: tsFile, line: 2, side: 'RIGHT' });
    expect(staleComment.body).not.toContain('```suggestion');

    // Unprovable finding appears only in the summary section
    expect(byKey(tsFile, 4)).toBeUndefined();
    const summarySection = payload.review.body.split('### Summary-only findings')[1]!;
    expect(summarySection).toContain('Unprovable brace range');

    // Unrelated valid edit survives with its exact suggestion fence
    const survivingComment = byKey(tsFile, 5)!;
    expect(survivingComment).toMatchObject({ path: tsFile, line: 5, side: 'RIGHT' });
    expect(survivingComment.body).toContain('\n\n```suggestion\nexport const value = 2;\n```');

    expect(payload.writes).toEqual([]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(close).not.toHaveBeenCalled();
  });
});
