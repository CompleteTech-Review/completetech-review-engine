import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { runMockReview } from '../src/pipeline.js';
import {
  composeConsolidatedReview,
  renderDryRunPayload,
  type DiffPositionContext,
  type DryRunPayload,
} from '../src/publisher.js';

const headSha = 'f'.repeat(40);
const repository = 'synthetic/joint-suggestions';
const pullRequestNumber = 52;

function blobSha(content: string): string {
  return createHash('sha1')
    .update(`blob ${Buffer.byteLength(content)}\0`)
    .update(content)
    .digest('hex');
}

function makeAddedFile(filename: string, content: string) {
  const lines = content.replace(/\n$/, '').split('\n');
  return {
    file: {
      filename,
      status: 'added' as const,
      sha: blobSha(content),
      additions: lines.length,
      deletions: 0,
      changes: lines.length,
      content,
    },
    diff: [
      `diff --git a/${filename} b/${filename}`,
      '--- /dev/null',
      `+++ b/${filename}`,
      `@@ -0,0 +1,${lines.length} @@`,
      ...lines.map((line) => `+${line}`),
    ].join('\n'),
  };
}

function makeSnapshot(
  entries: readonly { readonly filename: string; readonly content: string }[],
  snapshotHeadSha = headSha,
) {
  const built = entries.map(({ filename, content }) => makeAddedFile(filename, content));
  return {
    owner: 'synthetic',
    repo: 'joint-suggestions',
    pullNumber: pullRequestNumber,
    headSha: snapshotHeadSha,
    files: built.map((entry) => entry.file),
    diff: built.map((entry) => entry.diff).join('\n'),
  };
}

interface FindingInput {
  readonly file: string;
  readonly line: number;
  readonly severity?: 'blocker' | 'high' | 'medium' | 'low' | 'info';
  readonly confidence?: number;
}

async function makeReview(
  entries: readonly { readonly filename: string; readonly content: string }[],
  findingInputs: readonly FindingInput[],
  maxInlineComments = 10,
) {
  const base = await runMockReview({
    tenantId: 'synthetic-joint',
    repository,
    pullRequestNumber,
    headSha,
    files: entries.map(({ filename, content }) => ({ path: filename, content })),
  });
  return {
    ...base,
    findings: findingInputs.map((input, index) => ({
      id: `joint-${index}`,
      fingerprint: `joint-fp-${index}`,
      agentId: 'synthetic-check',
      title: `Finding ${index}`,
      body: `Joint suggestion check ${index}.`,
      severity: input.severity ?? ('high' as const),
      evidenceLevel: 'static_tool' as const,
      confidence: input.confidence ?? 1,
      file: input.file,
      line: input.line,
      status: 'open' as const,
      headSha,
    })),
    policy: {
      ...base.policy,
      values: { ...base.policy.values, maxInlineComments },
    },
  };
}

function hasSuggestion(body: string): boolean {
  return /```suggestion\n/.test(body);
}

function applySerializedSuggestionsForFile(
  comments: DryRunPayload['review']['comments'],
  path: string,
  original: string,
): string {
  const edits = comments
    .filter((comment) => comment.path === path)
    .flatMap((comment) => {
      const match = /```suggestion\n([\s\S]*?)```/.exec(comment.body);
      if (!match) return [];
      const raw = match[1]!;
      const replacement = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
      return [{ start: comment.start_line ?? comment.line, end: comment.line, replacement }];
    });
  const lines = original.split('\n');
  const hasFinalNewline = original.endsWith('\n');
  if (hasFinalNewline) lines.pop();
  for (const edit of edits.sort((left, right) => right.start - left.start)) {
    const replacementLines = edit.replacement === '' ? [] : edit.replacement.split('\n');
    lines.splice(edit.start - 1, edit.end - edit.start + 1, ...replacementLines);
  }
  if (hasFinalNewline && lines.length > 0) lines.push('');
  return lines.join('\n');
}

describe('joint suggestion applicability', () => {
  it('omits suggestions with identical ranges while keeping ordinary comments and unrelated files', async () => {
    const mainFile = 'src/main.ts';
    const mainContent = ['const alpha = 1;', 'const beta = 2;', 'export {};'].join('\n') + '\n';
    const otherFile = 'src/other.ts';
    const otherContent = 'export const value = 1;\n';

    const entries = [
      { filename: mainFile, content: mainContent },
      { filename: otherFile, content: otherContent },
    ];
    const result = await makeReview(entries, [
      { file: mainFile, line: 1 },
      { file: mainFile, line: 1 },
      { file: otherFile, line: 1 },
    ]);

    const payload = composeConsolidatedReview(result, {
      snapshot: makeSnapshot(entries),
      ranges: [
        { findingIndex: 0, side: 'RIGHT' },
        { findingIndex: 1, side: 'RIGHT' },
        { findingIndex: 2, side: 'RIGHT' },
      ],
      suggestions: new Map([
        [0, { expected: 'const alpha = 1;', replacement: 'const alpha = 10;' }],
        [1, { expected: 'const alpha = 1;', replacement: 'const alpha = 20;' }],
        [2, { expected: 'export const value = 1;', replacement: 'export const value = 2;' }],
      ]),
    });
    const serialized = JSON.parse(JSON.stringify(payload)) as DryRunPayload;

    expect(serialized.writes).toEqual([]);
    expect(serialized.review.commit_id).toBe(headSha);
    expect(serialized.check.head_sha).toBe(headSha);
    expect(serialized.summary.findings).toEqual({ total: 3, inline: 3, summaryOnly: 0 });
    expect(serialized.noiseBudget.inlineFindingIds).toEqual(['joint-0', 'joint-1', 'joint-2']);
    expect(serialized.review.comments.map((comment) => hasSuggestion(comment.body))).toEqual([
      false,
      false,
      true,
    ]);
    expect(
      applySerializedSuggestionsForFile(serialized.review.comments, mainFile, mainContent),
    ).toBe(mainContent);
    expect(
      applySerializedSuggestionsForFile(serialized.review.comments, otherFile, otherContent),
    ).toBe('export const value = 2;\n');
  });

  it('omits partly overlapping multiline suggestions and keeps non-overlapping edits in the same file', async () => {
    const file = 'src/overlap.ts';
    const content =
      [
        'const a = 1;',
        'const b = 2;',
        'const c = 3;',
        'const d = 4;',
        'const e = 5;',
        'export {};',
      ].join('\n') + '\n';

    const entries = [{ filename: file, content }];
    const result = await makeReview(entries, [
      { file, line: 2 },
      { file, line: 3 },
      { file, line: 5 },
    ]);

    const payload = composeConsolidatedReview(result, {
      snapshot: makeSnapshot(entries),
      ranges: [
        { findingIndex: 0, side: 'RIGHT', startLine: 1 },
        { findingIndex: 1, side: 'RIGHT', startLine: 2 },
        { findingIndex: 2, side: 'RIGHT' },
      ],
      suggestions: new Map([
        [
          0,
          { expected: 'const a = 1;\nconst b = 2;', replacement: 'const a = 10;\nconst b = 20;' },
        ],
        [
          1,
          { expected: 'const b = 2;\nconst c = 3;', replacement: 'const b = 21;\nconst c = 31;' },
        ],
        [2, { expected: 'const e = 5;', replacement: 'const e = 50;' }],
      ]),
    });
    const serialized = JSON.parse(JSON.stringify(payload)) as DryRunPayload;

    expect(serialized.review.comments).toHaveLength(3);
    expect(serialized.review.comments.map((comment) => hasSuggestion(comment.body))).toEqual([
      false,
      false,
      true,
    ]);
    expect(applySerializedSuggestionsForFile(serialized.review.comments, file, content)).toBe(
      [
        'const a = 1;',
        'const b = 2;',
        'const c = 3;',
        'const d = 4;',
        'const e = 50;',
        'export {};',
      ].join('\n') + '\n',
    );
  });

  it('accepts adjacent multiline edits and applies them from bottom to top against pinned content', async () => {
    const file = 'src/adjacent.ts';
    const content =
      [
        'const a = 1;',
        'const b = 2;',
        'const c = 3;',
        'const d = 4;',
        'export const sum = a + b + c + d;',
      ].join('\n') + '\n';

    const entries = [{ filename: file, content }];
    const result = await makeReview(entries, [
      { file, line: 2 },
      { file, line: 4 },
    ]);

    const payload = composeConsolidatedReview(result, {
      snapshot: makeSnapshot(entries),
      ranges: [
        { findingIndex: 0, side: 'RIGHT', startLine: 1 },
        { findingIndex: 1, side: 'RIGHT', startLine: 3 },
      ],
      suggestions: new Map([
        [
          0,
          {
            expected: 'const a = 1;\nconst b = 2;',
            replacement: 'const a = 10;\nconst b = 20;\nconst extra = 0;',
          },
        ],
        [
          1,
          { expected: 'const c = 3;\nconst d = 4;', replacement: 'const c = 30;\nconst d = 40;' },
        ],
      ]),
    });
    const serialized = JSON.parse(JSON.stringify(payload)) as DryRunPayload;

    expect(serialized.review.commit_id).toBe(headSha);
    expect(serialized.check.head_sha).toBe(headSha);
    expect(serialized.review.comments.map((comment) => hasSuggestion(comment.body))).toEqual([
      true,
      true,
    ]);
    expect(applySerializedSuggestionsForFile(serialized.review.comments, file, content)).toBe(
      [
        'const a = 10;',
        'const b = 20;',
        'const extra = 0;',
        'const c = 30;',
        'const d = 40;',
        'export const sum = a + b + c + d;',
      ].join('\n') + '\n',
    );
  });

  it('omits two individually valid TypeScript deletions whose combined prospective file is invalid', async () => {
    const file = 'src/total.ts';
    const content = ['export const total =', '  1', '  + 2;'].join('\n') + '\n';
    const otherFile = 'src/clean.txt';
    const otherContent = 'old\n';

    const entries = [
      { filename: file, content },
      { filename: otherFile, content: otherContent },
    ];
    const result = await makeReview(entries, [
      { file, line: 2 },
      { file, line: 3 },
      { file: otherFile, line: 1 },
    ]);

    const payload = renderDryRunPayload(result, {
      snapshot: makeSnapshot(entries),
      ranges: [
        { findingIndex: 0, side: 'RIGHT' },
        { findingIndex: 1, side: 'RIGHT' },
        { findingIndex: 2, side: 'RIGHT' },
      ],
      suggestions: new Map([
        [0, { expected: '  1', replacement: '' }],
        [1, { expected: '  + 2;', replacement: '' }],
        [2, { expected: 'old', replacement: 'new' }],
      ]),
    });
    const serialized = JSON.parse(JSON.stringify(payload)) as DryRunPayload;

    expect(serialized.summary.findings).toEqual({ total: 3, inline: 3, summaryOnly: 0 });
    expect(serialized.review.comments.map((comment) => hasSuggestion(comment.body))).toEqual([
      false,
      false,
      true,
    ]);
    expect(applySerializedSuggestionsForFile(serialized.review.comments, file, content)).toBe(
      content,
    );
    expect(
      applySerializedSuggestionsForFile(serialized.review.comments, otherFile, otherContent),
    ).toBe('new\n');
  });

  it('handles JSON deletions safely: omits overlapping deletions and applies disjoint valid deletions', async () => {
    const file = 'config/settings.json';
    const content = ['{', '  "alpha": 1,', '  "beta": 2,', '  "gamma": 3', '}'].join('\n') + '\n';

    const entries = [{ filename: file, content }];

    // Disjoint valid JSON deletions apply cleanly bottom-to-top.
    const disjointResult = await makeReview(entries, [
      { file, line: 2 },
      { file, line: 3 },
    ]);
    const disjointPayload = renderDryRunPayload(disjointResult, {
      snapshot: makeSnapshot(entries),
      suggestions: new Map([
        [0, { expected: '  "alpha": 1,', replacement: '' }],
        [1, { expected: '  "beta": 2,', replacement: '' }],
      ]),
    });
    const disjointSerialized = JSON.parse(JSON.stringify(disjointPayload)) as DryRunPayload;
    expect(
      disjointSerialized.review.comments.map((comment) => hasSuggestion(comment.body)),
    ).toEqual([true, true]);
    const appliedDisjoint = applySerializedSuggestionsForFile(
      disjointSerialized.review.comments,
      file,
      content,
    );
    expect(JSON.parse(appliedDisjoint)).toEqual({ gamma: 3 });

    // Overlapping individually valid JSON deletions are both omitted.
    const overlapResult = await makeReview(entries, [
      { file, line: 2 },
      { file, line: 3 },
    ]);
    const overlapPayload = renderDryRunPayload(overlapResult, {
      snapshot: makeSnapshot(entries),
      ranges: [
        { findingIndex: 0, side: 'RIGHT' },
        { findingIndex: 1, side: 'RIGHT', startLine: 2 },
      ],
      suggestions: new Map([
        [0, { expected: '  "alpha": 1,', replacement: '' }],
        [1, { expected: '  "alpha": 1,\n  "beta": 2,', replacement: '' }],
      ]),
    });
    const overlapSerialized = JSON.parse(JSON.stringify(overlapPayload)) as DryRunPayload;
    expect(overlapSerialized.review.comments.map((comment) => hasSuggestion(comment.body))).toEqual(
      [false, false],
    );
    expect(
      applySerializedSuggestionsForFile(overlapSerialized.review.comments, file, content),
    ).toBe(content);
  });

  it('ignores conflicts from unselected findings beyond the noise budget', async () => {
    const file = 'src/budget.ts';
    const content = 'export const x = 1;\n';
    const entries = [{ filename: file, content }];

    const result = await makeReview(
      entries,
      [
        { file, line: 1, severity: 'high' },
        { file, line: 1, severity: 'low' },
      ],
      1,
    );

    const payload = composeConsolidatedReview(result, {
      snapshot: makeSnapshot(entries),
      suggestions: new Map([
        [0, { expected: 'export const x = 1;', replacement: 'export const x = 2;' }],
        [1, { expected: 'export const x = 1;', replacement: 'export const x = 3;' }],
      ]),
    });

    expect(payload.summary.findings).toEqual({ total: 2, inline: 1, summaryOnly: 1 });
    expect(payload.noiseBudget.inlineFindingIds).toEqual(['joint-0']);
    expect(payload.noiseBudget.summaryFindingIds).toEqual(['joint-1']);
    expect(hasSuggestion(payload.review.comments[0]!.body)).toBe(true);
  });

  it('consults optional candidate accessors at most once per call and occurrence', async () => {
    const file = 'src/accessors.ts';
    const content = ['export const first = 1;', 'export const second = 2;'].join('\n') + '\n';
    const entries = [{ filename: file, content }];
    const result = await makeReview(entries, [
      { file, line: 1 },
      { file, line: 2 },
    ]);

    let suggestionsReads = 0;
    let getReads = 0;
    let getCalls = 0;
    let expectedReads = 0;
    let replacementReads = 0;

    const map = new Map<number, { expected: string; replacement: string }>([
      [
        0,
        {
          get expected() {
            expectedReads += 1;
            return 'export const first = 1;';
          },
          get replacement() {
            replacementReads += 1;
            return 'export const first = 10;';
          },
        },
      ],
      [
        1,
        {
          get expected() {
            expectedReads += 1;
            return 'export const second = 2;';
          },
          get replacement() {
            replacementReads += 1;
            return 'export const second = 20;';
          },
        },
      ],
    ]);
    const boundGet = map.get.bind(map);
    Object.defineProperty(map, 'get', {
      get() {
        getReads += 1;
        return (index: number) => {
          getCalls += 1;
          return boundGet(index);
        };
      },
    });

    const context: DiffPositionContext = {
      snapshot: makeSnapshot(entries),
      get suggestions() {
        suggestionsReads += 1;
        return map;
      },
    };

    const payload = composeConsolidatedReview(result, context);
    expect(payload.review.comments.map((comment) => hasSuggestion(comment.body))).toEqual([
      true,
      true,
    ]);
    expect(suggestionsReads).toBe(1);
    expect(getReads).toBe(1);
    expect(getCalls).toBe(2);
    expect(expectedReads).toBe(2);
    expect(replacementReads).toBe(2);
  });

  it('preserves unsupported-file and sanitizer rejections alongside valid edits', async () => {
    const jsoncFile = 'config/extra.jsonc';
    const jsoncContent = '{\n  "a": 1\n}\n';
    const txtFile = 'notes/note.txt';
    const txtContent = ['first line', 'second line'].join('\n') + '\n';
    const entries = [
      { filename: jsoncFile, content: jsoncContent },
      { filename: txtFile, content: txtContent },
    ];
    const result = await makeReview(entries, [
      { file: jsoncFile, line: 2 },
      { file: txtFile, line: 1 },
      { file: txtFile, line: 2 },
    ]);

    const payload = composeConsolidatedReview(result, {
      snapshot: makeSnapshot(entries),
      suggestions: new Map([
        [0, { expected: '  "a": 1', replacement: '  "a": 2' }],
        [1, { expected: 'first line', replacement: 'safe replacement' }],
        [2, { expected: 'second line', replacement: 'escaped (parens)' }],
      ]),
    });

    expect(payload.review.comments).toHaveLength(3);
    expect(payload.review.comments.map((comment) => hasSuggestion(comment.body))).toEqual([
      false,
      true,
      false,
    ]);
    expect(applySerializedSuggestionsForFile(payload.review.comments, txtFile, txtContent)).toBe(
      ['safe replacement', 'second line'].join('\n') + '\n',
    );
  });
});
