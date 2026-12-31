import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import ts from 'typescript';
import { renderDryRunPayload, type DiffPositionContext } from '../src/publisher.js';
import { runMockReview } from '../src/pipeline.js';
import type { MockReviewResult } from '../src/types.js';

const headSha = 'c'.repeat(40);
const path = 'src/reviewed.json';
const seed = '{\n  "é": "café",\n  "first": 1,\n  "middle": 2,\n  "last": 3\n}';
const seedWithNewline = `${seed}\n`;
const replacementCases = [
  {
    label: 'expands the final property without a terminating newline',
    content: seed,
    start: 5,
    end: 5,
    expected: '  "last": 3',
    replacement: '  "last": 3,\n  "added": 4',
  },
  {
    label: 'expands the final property with a terminating newline',
    content: seedWithNewline,
    start: 5,
    end: 5,
    expected: '  "last": 3',
    replacement: '  "last": 3,\n  "added": 4',
  },
  {
    label: 'replaces the first eligible property with a terminating newline',
    content: seedWithNewline,
    start: 3,
    end: 3,
    expected: '  "first": 1,',
    replacement: '  "first": 10,',
  },
  {
    label: 'replaces the first eligible property without a terminating newline',
    content: seed,
    start: 3,
    end: 3,
    expected: '  "first": 1,',
    replacement: '  "first": 10,',
  },
  {
    label: 'replaces the last eligible property without a terminating newline',
    content: seed,
    start: 5,
    end: 5,
    expected: '  "last": 3',
    replacement: '  "last": 30',
  },
  {
    label: 'replaces the last eligible property with a terminating newline',
    content: seedWithNewline,
    start: 5,
    end: 5,
    expected: '  "last": 3',
    replacement: '  "last": 30',
  },
  {
    label: 'deletes a complete property with a terminating newline',
    content: seedWithNewline,
    start: 4,
    end: 4,
    expected: '  "middle": 2,',
    replacement: '',
  },
  {
    label: 'deletes a complete property without a terminating newline',
    content: seed,
    start: 4,
    end: 4,
    expected: '  "middle": 2,',
    replacement: '',
  },
  {
    label: 'replaces a multiline span without a terminating newline',
    content: seed,
    start: 3,
    end: 4,
    expected: '  "first": 1,\n  "middle": 2,',
    replacement: '  "combined": 12,',
  },
  {
    label: 'replaces a multiline span with a terminating newline',
    content: seedWithNewline,
    start: 3,
    end: 4,
    expected: '  "first": 1,\n  "middle": 2,',
    replacement: '  "combined": 12,',
  },
] as const;

function blobSha(content: string): string {
  return createHash('sha1')
    .update(`blob ${Buffer.byteLength(content)}\0`)
    .update(content)
    .digest('hex');
}

function snapshotFor(
  content: string,
  start: number,
  end: number,
  filePath = path,
): DiffPositionContext['snapshot'] {
  const lines = content.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const oldLines = [...lines];
  oldLines.splice(start - 1, end - start + 1, '  "prior": 0,');
  const diff = [
    `diff --git a/${filePath} b/${filePath}`,
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -1,${oldLines.length} +1,${lines.length} @@`,
    ...oldLines.map((line) => `-${line}`),
    ...lines.map((line) => `+${line}`),
    ...(content.endsWith('\n') ? [] : ['\\ No newline at end of file']),
    '',
  ].join('\n');
  return {
    owner: 'oracle',
    repo: 'fixture',
    pullNumber: 11,
    headSha,
    files: [
      {
        filename: filePath,
        status: 'modified',
        sha: blobSha(content),
        content,
        additions: lines.length,
        deletions: oldLines.length,
        changes: lines.length + oldLines.length,
      },
    ],
    diff,
  };
}

function applyCoordinatesByByteSplice(
  original: string,
  startLine: number,
  endLine: number,
  replacement: string,
): Buffer {
  const bytes = Buffer.from(original, 'utf8');
  const starts = [0];
  for (let index = 0; index < bytes.length; index++) {
    if (bytes[index] === 0x0a) starts.push(index + 1);
  }
  const start = starts[startLine - 1];
  const nextLineStart = starts[endLine];
  const end = nextLineStart ?? bytes.length;
  const carriesNewline = nextLineStart !== undefined;
  const inserted = Buffer.from(
    replacement === '' ? '' : replacement + (carriesNewline ? '\n' : ''),
    'utf8',
  );
  return Buffer.concat([bytes.subarray(0, start), inserted, bytes.subarray(end)]);
}

function suggestionFrom(payload: ReturnType<typeof renderDryRunPayload>) {
  const comment = payload.review.comments[0];
  expect(comment).toBeDefined();
  const fence = /\n\n```suggestion\n([\s\S]*?)(?:\n)?```$/.exec(comment!.body);
  expect(fence).not.toBeNull();
  return {
    comment: comment!,
    replacement: fence![1]!,
    startLine: comment!.start_line ?? comment!.line,
    endLine: comment!.line,
  };
}

function assertWholeFileParses(content: string, filePath = path): void {
  if (filePath.endsWith('.json')) {
    expect(() => JSON.parse(content)).not.toThrow();
    return;
  }
  const source = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true);
  const diagnostics = (source as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] })
    .parseDiagnostics;
  expect(diagnostics).toEqual([]);
}

describe('dry-run suggestion whole-file splice oracle', () => {
  let baseline: MockReviewResult;
  beforeAll(async () => {
    baseline = await runMockReview({
      tenantId: 'splice-oracle',
      repository: 'oracle/fixture',
      pullRequestNumber: 11,
      headSha,
      files: [{ path, content: seed }],
    });
  });

  function resultFor(content: string, line: number, filePath = path): MockReviewResult {
    return {
      ...structuredClone(baseline),
      findings: [
        {
          id: 'splice-oracle-finding',
          fingerprint: 'splice-oracle-finding',
          agentId: 'oracle-reviewer',
          title: 'Check the reviewed value',
          body: 'The reviewed value needs an update.',
          severity: 'high',
          evidenceLevel: 'static_tool',
          confidence: 1,
          status: 'open',
          file: filePath,
          line,
          headSha,
        },
      ],
      headSha,
      repository: 'oracle/fixture',
      pullRequestNumber: 11,
    } as MockReviewResult;
  }

  it.each(replacementCases)('$label', ({ content, start, end, expected, replacement }) => {
    const snapshot = snapshotFor(content, start, end);
    const result = resultFor(content, end);
    const payload = renderDryRunPayload(result, {
      snapshot,
      ranges: [{ findingIndex: 0, side: 'RIGHT', startLine: start }],
      suggestions: new Map([[0, { expected, replacement }]]),
    });
    const emitted = suggestionFrom(payload);
    expect(emitted.comment).toMatchObject({ path, line: end, side: 'RIGHT' });
    if (start < end) {
      expect(emitted.comment).toMatchObject({ start_line: start, start_side: 'RIGHT' });
    }
    const applied = applyCoordinatesByByteSplice(
      content,
      emitted.startLine,
      emitted.endLine,
      emitted.replacement,
    );
    const expectedBytes = applyCoordinatesByByteSplice(content, start, end, replacement);
    expect(applied).toEqual(expectedBytes);
    assertWholeFileParses(applied.toString('utf8'));
    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toHaveLength(1);
  });

  it('splices and parses the complete TypeScript file with multibyte text before the range', () => {
    const filePath = 'src/reviewed.ts';
    const content = '// café\nexport const first = 1;\nexport const last = 2;\n';
    const expected = 'export const last = 2;';
    const replacement = 'export const last = 20;';
    const snapshot = snapshotFor(content, 3, 3, filePath);
    const result = resultFor(content, 3, filePath);
    const payload = renderDryRunPayload(result, {
      snapshot,
      suggestions: new Map([[0, { expected, replacement }]]),
    });
    const emitted = suggestionFrom(payload);
    const applied = applyCoordinatesByByteSplice(
      content,
      emitted.startLine,
      emitted.endLine,
      emitted.replacement,
    );
    const expectedBytes = applyCoordinatesByByteSplice(content, 3, 3, replacement);
    expect(applied).toEqual(expectedBytes);
    assertWholeFileParses(applied.toString('utf8'), filePath);
    expect(payload.writes).toEqual([]);
  });

  it.each([
    {
      label: 'stale blob',
      mutate: (snapshot: DiffPositionContext['snapshot']) => ({
        ...snapshot,
        files: [{ ...snapshot.files[0]!, sha: 'd'.repeat(40) }],
      }),
    },
    {
      label: 'stale head',
      mutate: (snapshot: DiffPositionContext['snapshot']) => ({
        ...snapshot,
        headSha: 'e'.repeat(40),
      }),
    },
  ])('falls back to an ordinary comment for $label', ({ mutate }) => {
    const snapshot = snapshotFor(seed, 3, 3);
    const payload = renderDryRunPayload(resultFor(seed, 3), {
      snapshot: mutate(snapshot),
      suggestions: new Map([[0, { expected: '  "first": 1,', replacement: '  "first": 9,' }]]),
    });
    expect(payload.review.comments).toEqual([]);
    expect(payload.summary.findings).toEqual({ total: 1, inline: 0, summaryOnly: 1 });
    expect(payload.writes).toEqual([]);
  });

  it.each([
    {
      label: 'wrong expected text',
      content: seed,
      expected: '  "first": 999,',
      replacement: '  "first": 9,',
      line: 3,
    },
    {
      label: 'malformed surrounding JSON syntax',
      content: '{\n  "é": "café",\n  "broken": ,\n  "last": 3\n}',
      expected: '  "last": 3',
      replacement: '  "last": 30',
      line: 5,
    },
  ])('falls back without writes for $label', ({ content, expected, replacement, line }) => {
    const snapshot = snapshotFor(content, line, line);
    const payload = renderDryRunPayload(resultFor(content, line), {
      snapshot,
      suggestions: new Map([[0, { expected, replacement }]]),
    });
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
    expect(payload.writes).toEqual([]);
  });
});
