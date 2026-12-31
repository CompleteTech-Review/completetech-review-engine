import { createHash } from 'node:crypto';
import ts from 'typescript';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdmittedCaptureRead, AdmittedCaptureReader } from '@ctr/db';
import { runMockReview, type DryRunPayload, type MockReviewResult } from '@ctr/review';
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
const pullNumber = 9;

const request: AdmittedSuggestionPreviewRequest = {
  tenantId,
  runId,
  expectedRepository: repository,
  expectedPullRequestNumber: pullNumber,
  expectedHeadSha: headSha,
};

const blobSha = (text: string) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(text)}\0`)
    .update(text)
    .digest('hex');

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function splitLines(text: string): { lines: string[]; hasFinalNewline: boolean } {
  const lines = text.split('\n');
  const hasFinalNewline = text.endsWith('\n');
  if (hasFinalNewline) lines.pop();
  return { lines, hasFinalNewline };
}

function buildDiff(filename: string, content: string): string {
  const { lines, hasFinalNewline } = splitLines(content);
  return [
    `diff --git a/${filename} b/${filename}`,
    '--- /dev/null',
    `+++ b/${filename}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
    ...(hasFinalNewline ? [] : ['\\ No newline at end of file']),
    '',
  ].join('\n');
}

function admittedCapture(filename: string, content: string): AdmittedCaptureRead {
  const { lines } = splitLines(content);
  const binding = {
    tenantId,
    runId,
    snapshotId: id,
    repositoryId: id,
    pullNumber,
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
    pullNumber,
    headSha,
    baseSha,
    mergeBaseSha: baseSha,
    files: [
      {
        filename,
        status: 'added',
        sha: blobSha(content),
        additions: lines.length,
        deletions: 0,
        changes: lines.length,
        content,
      },
    ],
    diff: buildDiff(filename, content),
  });
  return {
    binding,
    capture: {
      tenantId,
      runId,
      snapshotId: id,
      repositoryId: id,
      pullNumber,
      headSha,
      app: 'review',
      installationId: id,
      githubAppId: 2,
      document,
      contentHash: sha256(document),
    },
  };
}

function fakeReader(
  read: () => AdmittedCaptureRead | Promise<AdmittedCaptureRead>,
): AdmittedCaptureReader {
  return {
    read: vi.fn(async () => read()),
    close: vi.fn(async () => {}),
  } as unknown as AdmittedCaptureReader;
}

function extractSuggestion(payload: DryRunPayload) {
  const comment = payload.review.comments[0];
  expect(comment).toBeDefined();
  const match = /\n\n```suggestion\n([\s\S]*?)```$/.exec(comment!.body);
  expect(match).not.toBeNull();
  const raw = match![1]!;
  const replacement = raw === '' ? '' : raw.endsWith('\n') ? raw.slice(0, -1) : raw;
  return {
    comment: comment!,
    startLine: comment!.start_line ?? comment!.line,
    endLine: comment!.line,
    replacement,
  };
}

function applySuggestionLines(
  source: string,
  startLine: number,
  endLine: number,
  replacement: string,
): string {
  const { lines, hasFinalNewline } = splitLines(source);
  const nextLines = [
    ...lines.slice(0, startLine - 1),
    ...(replacement === '' ? [] : replacement.split('\n')),
    ...lines.slice(endLine),
  ];
  return hasFinalNewline && nextLines.length > 0
    ? `${nextLines.join('\n')}\n`
    : nextLines.join('\n');
}

function parseErrors(filename: string, source: string): readonly ts.Diagnostic[] {
  const file = ts.createSourceFile(filename, source, ts.ScriptTarget.ESNext, true);
  return (file as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics;
}

function assertOrdinaryComment(
  payload: DryRunPayload,
  filename: string,
  line: number,
  title: string,
  body: string,
) {
  expect(payload.review.commit_id).toBe(headSha);
  expect(payload.review.comments).toHaveLength(1);
  const comment = payload.review.comments[0]!;
  expect(comment).toMatchObject({ path: filename, line, side: 'RIGHT' });
  expect(comment.body).toContain(title);
  expect(comment.body).toContain(body);
  expect(comment.body).not.toContain('```suggestion');
  expect(payload.writes).toEqual([]);
}

describe('admitted script preview replay', () => {
  let baseline: MockReviewResult;

  beforeAll(async () => {
    baseline = await runMockReview({
      tenantId,
      repository,
      pullRequestNumber: pullNumber,
      headSha,
      files: [{ path: 'src/seed.ts', content: 'export const seed = 1;\n' }],
    });
  });

  function reviewFor(
    filename: string,
    line: number,
    title = 'Update value',
    body = 'Use the replacement value.',
  ): MockReviewResult {
    return {
      ...structuredClone(baseline),
      runId,
      findings: [
        {
          id: 'script-replay',
          fingerprint: 'script-replay',
          agentId: 'mock-reviewer',
          title,
          body,
          severity: 'high',
          evidenceLevel: 'static_tool',
          confidence: 1,
          status: 'open',
          file: filename,
          line,
          headSha,
        },
      ],
    };
  }

  it.each([
    {
      label: 'angle-bracket type assertion parses in .ts and fails in .tsx',
      source:
        'const raw: unknown = "ok";\nexport const typed = <string>raw;\nexport const count = 1;\n',
      line: 3,
      expected: 'export const count = 1;',
      replacement: 'export const count = 2;',
      tsValid: true,
      tsxValid: false,
    },
    {
      label: 'JSX element parses in .tsx and fails in .ts',
      source: 'export const view = <div />;\nexport const count = 1;\n',
      line: 2,
      expected: 'export const count = 1;',
      replacement: 'export const count = 2;',
      tsValid: false,
      tsxValid: true,
    },
  ])(
    'uses the admitted filename when parsing paired TS and TSX captures: $label',
    async ({ source, line, expected, replacement, tsValid, tsxValid }) => {
      for (const [ext, shouldEmit] of [
        ['.ts', tsValid],
        ['.tsx', tsxValid],
      ] as const) {
        const filename = `src/paired${ext}`;
        const reader = fakeReader(() => admittedCapture(filename, source));
        const payload = await previewAdmittedSuggestions(
          reader,
          request,
          reviewFor(filename, line),
          [{ findingIndex: 0, expected, replacement }],
          [{ findingIndex: 0, side: 'RIGHT' }],
        );

        expect(reader.read).toHaveBeenCalledTimes(2);
        expect(payload.writes).toEqual([]);
        if (shouldEmit) {
          const emitted = extractSuggestion(payload);
          const applied = applySuggestionLines(
            source,
            emitted.startLine,
            emitted.endLine,
            emitted.replacement,
          );
          expect(emitted.comment).toMatchObject({ path: filename, line, side: 'RIGHT' });
          expect(applied).toBe(applySuggestionLines(source, line, line, replacement));
          expect(parseErrors(filename, applied)).toEqual([]);
        } else {
          assertOrdinaryComment(
            payload,
            filename,
            line,
            'Update value',
            'Use the replacement value.',
          );
          expect(
            parseErrors(filename, applySuggestionLines(source, line, line, replacement)),
          ).not.toEqual([]);
        }
      }
    },
  );

  it.each([
    {
      filename: 'src/module.js',
      source: 'export const count = 1;\n',
      expected: 'export const count = 1;',
      replacement: 'export const count = 2;',
    },
    {
      filename: 'src/module.mjs',
      source: 'export const count = 1;\n',
      expected: 'export const count = 1;',
      replacement: 'export const count = 2;',
    },
    {
      filename: 'src/module.cjs',
      source: 'module.exports = 1;\n',
      expected: 'module.exports = 1;',
      replacement: 'module.exports = 2;',
    },
    {
      filename: 'src/module.jsx',
      source: 'export const view = <section />;\nexport const count = 1;\n',
      expected: 'export const count = 1;',
      replacement: 'export const count = 2;',
      line: 2,
    },
    {
      filename: 'src/module.mts',
      source: 'export const label: string = "one";\n',
      expected: 'export const label: string = "one";',
      replacement: 'export const label: string = "two";',
    },
    {
      filename: 'src/module.cts',
      source: 'const label: string = "one";\nmodule.exports = label;\n',
      expected: 'const label: string = "one";',
      replacement: 'const label: string = "two";',
    },
  ])(
    'emits and independently parses valid suggestions for $filename',
    async ({ filename, source, expected, replacement, line = 1 }) => {
      const reader = fakeReader(() => admittedCapture(filename, source));
      const payload = await previewAdmittedSuggestions(
        reader,
        request,
        reviewFor(filename, line),
        [{ findingIndex: 0, expected, replacement }],
        [{ findingIndex: 0, side: 'RIGHT' }],
      );

      const emitted = extractSuggestion(payload);
      const applied = applySuggestionLines(
        source,
        emitted.startLine,
        emitted.endLine,
        emitted.replacement,
      );
      expect(emitted.comment).toMatchObject({ path: filename, line, side: 'RIGHT' });
      expect(applied).toBe(applySuggestionLines(source, line, line, replacement));
      expect(parseErrors(filename, applied)).toEqual([]);
      expect(payload.writes).toEqual([]);
    },
  );

  it.each(['src/typed.js', 'src/typed.mjs', 'src/typed.cjs', 'src/typed.jsx'])(
    'rejects TypeScript type annotations under JavaScript extension %s while preserving ordinary feedback',
    async (filename) => {
      const source = 'export const label = "one";\n';
      const expected = 'export const label = "one";';
      const replacement = 'export const label: string = "two";';
      const payload = await previewAdmittedSuggestions(
        fakeReader(() => admittedCapture(filename, source)),
        request,
        reviewFor(filename, 1),
        [{ findingIndex: 0, expected, replacement }],
        [{ findingIndex: 0, side: 'RIGHT' }],
      );

      assertOrdinaryComment(payload, filename, 1, 'Update value', 'Use the replacement value.');
    },
  );

  it('applies a multiline deletion across admitted script lines and parses the whole file', async () => {
    const filename = 'src/multiline.ts';
    const source = [
      'export const keep = 1;',
      'export const first = 2;',
      'export const second = 3;',
      'export const tail = 4;',
      '',
    ].join('\n');
    const candidates: readonly SuggestionCandidate[] = [
      {
        findingIndex: 0,
        expected: 'export const first = 2;\nexport const second = 3;',
        replacement: '',
      },
    ];
    const ranges: readonly SuggestionRange[] = [{ findingIndex: 0, side: 'RIGHT', startLine: 2 }];

    const payload = await previewAdmittedSuggestions(
      fakeReader(() => admittedCapture(filename, source)),
      request,
      reviewFor(filename, 3),
      candidates,
      ranges,
    );

    const emitted = extractSuggestion(payload);
    expect(emitted.comment).toMatchObject({
      path: filename,
      start_line: 2,
      start_side: 'RIGHT',
      line: 3,
      side: 'RIGHT',
    });
    expect(emitted.replacement).toBe('');
    const applied = applySuggestionLines(
      source,
      emitted.startLine,
      emitted.endLine,
      emitted.replacement,
    );
    expect(applied).toBe('export const keep = 1;\nexport const tail = 4;\n');
    expect(parseErrors(filename, applied)).toEqual([]);
    expect(payload.writes).toEqual([]);
  });

  it('handles a final line without a trailing newline and preserves absence of a final newline', async () => {
    const filename = 'src/no-eof-newline.ts';
    const source = 'export const first = 1;\nexport const last = 2';
    const expected = 'export const last = 2';
    const replacement = 'export const last = 2;\nexport const added = 3';

    const payload = await previewAdmittedSuggestions(
      fakeReader(() => admittedCapture(filename, source)),
      request,
      reviewFor(filename, 2),
      [{ findingIndex: 0, expected, replacement }],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );

    const emitted = extractSuggestion(payload);
    const applied = applySuggestionLines(
      source,
      emitted.startLine,
      emitted.endLine,
      emitted.replacement,
    );
    expect(applied).toBe('export const first = 1;\nexport const last = 2;\nexport const added = 3');
    expect(applied.endsWith('\n')).toBe(false);
    expect(parseErrors(filename, applied)).toEqual([]);
    expect(payload.writes).toEqual([]);
  });

  it('rejects edits when a surrounding construct is syntactically broken and keeps ordinary feedback', async () => {
    const filename = 'src/broken-surrounding.ts';
    const source = 'export const broken = ;\nexport const count = 1;\n';

    const payload = await previewAdmittedSuggestions(
      fakeReader(() => admittedCapture(filename, source)),
      request,
      reviewFor(filename, 2, 'Update count', 'Increment the count.'),
      [
        {
          findingIndex: 0,
          expected: 'export const count = 1;',
          replacement: 'export const count = 2;',
        },
      ],
      [{ findingIndex: 0, side: 'RIGHT' }],
    );

    assertOrdinaryComment(payload, filename, 2, 'Update count', 'Increment the count.');
    expect(
      parseErrors(filename, applySuggestionLines(source, 2, 2, 'export const count = 2;')),
    ).not.toEqual([]);
  });

  it.each([
    {
      label: 'syntax error in replacement',
      expected: 'export const count = 1;',
      replacement: 'export const count = ;',
    },
    {
      label: 'mismatched expected text',
      expected: 'export const count = 0;',
      replacement: 'export const count = 2;',
    },
    {
      label: 'sanitizer-altered replacement',
      expected: 'export const count = 1;',
      replacement: 'export const obj = { count: 2 };',
    },
  ])(
    'preserves ordinary feedback for a rejected edit: $label',
    async ({ expected, replacement }) => {
      const filename = 'src/rejected.ts';
      const source = 'export const count = 1;\n';

      const payload = await previewAdmittedSuggestions(
        fakeReader(() => admittedCapture(filename, source)),
        request,
        reviewFor(filename, 1, 'Review count', 'Check the count value.'),
        [{ findingIndex: 0, expected, replacement }],
        [{ findingIndex: 0, side: 'RIGHT' }],
      );

      assertOrdinaryComment(payload, filename, 1, 'Review count', 'Check the count value.');
    },
  );

  it('prevents any preview when the second admission changes the filename or capture', async () => {
    const source =
      'const raw: unknown = "ok";\nexport const typed = <string>raw;\nexport const count = 1;\n';
    const first = admittedCapture('src/changed.ts', source);
    const second = admittedCapture('src/changed.tsx', source);
    const reader = {
      read: vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second),
      close: vi.fn(async () => {}),
    } as unknown as AdmittedCaptureReader;

    await expect(
      previewAdmittedSuggestions(
        reader,
        request,
        reviewFor('src/changed.ts', 3),
        [
          {
            findingIndex: 0,
            expected: 'export const count = 1;',
            replacement: 'export const count = 2;',
          },
        ],
        [{ findingIndex: 0, side: 'RIGHT' }],
      ),
    ).rejects.toThrow('Admitted suggestion preview unavailable');

    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(reader.close).not.toHaveBeenCalled();
  });
});
