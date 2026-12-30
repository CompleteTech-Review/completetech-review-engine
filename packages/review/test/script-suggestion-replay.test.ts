import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { runMockReview } from '../src/pipeline.js';
import { renderDryRunPayload, type DiffPositionContext } from '../src/publisher.js';

const headSha = 'a'.repeat(40);
const repository = 'synthetic/script-suggestion-replay';
const pullRequestNumber = 73;

function blobSha(content: string): string {
  return createHash('sha1')
    .update(`blob ${Buffer.byteLength(content)}\0`)
    .update(content)
    .digest('hex');
}

function makeShiftedModifiedSnapshot(
  filename: string,
  content: string,
  options: {
    readonly oldPrefixLines: readonly string[];
    readonly newPrefixLines: readonly string[];
    readonly sharedBodyLines: readonly string[];
    readonly fileSha?: string;
    readonly snapshotHeadSha?: string;
  },
) {
  const { oldPrefixLines, newPrefixLines, sharedBodyLines } = options;
  const oldLines = [...oldPrefixLines, ...sharedBodyLines];
  const newLines = [...newPrefixLines, ...sharedBodyLines];
  const additions = newPrefixLines.length;
  const deletions = oldPrefixLines.length;
  const diffLines = [
    `diff --git a/${filename} b/${filename}`,
    `--- a/${filename}`,
    `+++ b/${filename}`,
    `@@ -1,${oldLines.length} +1,${newLines.length} @@`,
    ...oldPrefixLines.map((line) => `-${line}`),
    ...newPrefixLines.map((line) => `+${line}`),
    ...sharedBodyLines.map((line) => ` ${line}`),
  ];
  if (!content.endsWith('\n')) {
    diffLines.push('\\ No newline at end of file');
  }
  const diff = diffLines.join('\n');

  return {
    owner: 'synthetic',
    repo: 'script-suggestion-replay',
    pullNumber: pullRequestNumber,
    headSha: options.snapshotHeadSha ?? headSha,
    files: [
      {
        filename,
        status: 'modified' as const,
        sha: options.fileSha ?? blobSha(content),
        additions,
        deletions,
        changes: additions + deletions,
        content,
      },
    ],
    diff,
  };
}

function extractSuggestionFence(body: string): string | null {
  const match = /```suggestion\n([\s\S]*?)```/.exec(body);
  if (!match) return null;
  const raw = match[1]!;
  if (raw === '') return '';
  return raw.endsWith('\n') ? raw.slice(0, -1) : raw;
}

function applySerializedSuggestions(
  original: string,
  comments: ReturnType<typeof renderDryRunPayload>['review']['comments'],
): string {
  const hasFinalNewline = original.endsWith('\n');
  const lines = original.split('\n');
  if (hasFinalNewline) lines.pop();

  const edits = comments.flatMap((comment) => {
    const replacement = extractSuggestionFence(comment.body);
    if (replacement === null) return [];
    return [{ start: comment.start_line ?? comment.line, end: comment.line, replacement }];
  });

  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    const replacementLines = edit.replacement === '' ? [] : edit.replacement.split('\n');
    lines.splice(edit.start - 1, edit.end - edit.start + 1, ...replacementLines);
  }

  if (hasFinalNewline && lines.length > 0) lines.push('');
  return lines.join('\n');
}

async function reviewResult(file: string, content: string, line: number, mockContent = content) {
  const base = await runMockReview({
    tenantId: 'synthetic-script-replay',
    repository,
    pullRequestNumber,
    headSha,
    files: [{ path: file, content: mockContent }],
  });

  return {
    ...base,
    findings: [
      {
        id: 'script-finding-1',
        fingerprint: 'script-fingerprint-1',
        agentId: 'synthetic-check',
        title: 'Adjust script lines',
        body: 'Validate prospective script syntax before rendering a suggestion.',
        severity: 'high' as const,
        evidenceLevel: 'static_tool' as const,
        confidence: 1,
        file,
        line,
        status: 'open' as const,
        headSha,
      },
    ],
    policy: {
      ...base.policy,
      values: { ...base.policy.values, maxInlineComments: 4 },
    },
  };
}

interface PairedScriptCase {
  readonly extension: string;
  readonly filename: string;
  readonly oldPrefixLines: readonly string[];
  readonly newPrefixLines: readonly string[];
  readonly sharedBodyLines: readonly string[];
  readonly startLine: number;
  readonly endLine: number;
  readonly validReplacement: string;
  readonly brokenReplacement: string;
  readonly hasFinalNewline: boolean;
}

const pairedModuleCases: readonly PairedScriptCase[] = [
  {
    extension: '.js',
    filename: 'src/settings.js',
    oldPrefixLines: ['// prior header'],
    newPrefixLines: ['// updated header', 'const version = 1;'],
    sharedBodyLines: [
      'export const settings = {',
      '  alpha: 1,',
      '  beta: 2,',
      '  gamma: 3,',
      '};',
    ],
    startLine: 4,
    endLine: 5,
    validReplacement: '  alpha: 10,\n  beta: 20,',
    // Missing comma between beta and surrounding unchanged gamma line.
    brokenReplacement: '  alpha: 10,\n  beta: 20',
    hasFinalNewline: true,
  },
  {
    extension: '.mjs',
    filename: 'src/module.mjs',
    oldPrefixLines: ['// old esm note'],
    newPrefixLines: ['// new esm note', 'const flag = true;'],
    sharedBodyLines: [
      'export const payload = {',
      '  first: "one",',
      '  second: "two",',
      '  third: "three",',
      '};',
    ],
    startLine: 4,
    endLine: 5,
    validReplacement: '  first: "uno",\n  second: "dos",',
    // Leaves an unclosed property value against the unchanged third property.
    brokenReplacement: '  first: "uno",\n  second:',
    hasFinalNewline: false,
  },
  {
    extension: '.cjs',
    filename: 'src/common.cjs',
    oldPrefixLines: ['// old cjs note'],
    newPrefixLines: ['// new cjs note', 'const mode = "strict";'],
    sharedBodyLines: [
      'module.exports = {',
      '  host: "local",',
      '  port: 3000,',
      '  active: true,',
      '};',
    ],
    startLine: 4,
    endLine: 5,
    validReplacement: '  host: "remote",\n  port: 4000,',
    // Missing separator before the unchanged active property.
    brokenReplacement: '  host: "remote",\n  port: 4000',
    hasFinalNewline: true,
  },
  {
    extension: '.mts',
    filename: 'src/typed.mts',
    oldPrefixLines: ['// old mts note'],
    newPrefixLines: ['// new mts note', 'const tag = "esm";'],
    sharedBodyLines: [
      'export const counts: Record<string, number> = {',
      '  reads: 1,',
      '  writes: 2,',
      '  retries: 0,',
      '};',
    ],
    startLine: 4,
    endLine: 5,
    validReplacement: '  reads: 4,\n  writes: 5,',
    // Missing comma before unchanged retries property.
    brokenReplacement: '  reads: 4,\n  writes: 5',
    hasFinalNewline: false,
  },
  {
    extension: '.cts',
    filename: 'src/typed.cts',
    oldPrefixLines: ['// old cts note'],
    newPrefixLines: ['// new cts note', 'const tag = "cjs";'],
    sharedBodyLines: [
      'const limits: Record<string, number> = {',
      '  min: 1,',
      '  max: 10,',
      '  step: 1,',
      '};',
      'export = limits;',
    ],
    startLine: 4,
    endLine: 5,
    validReplacement: '  min: 2,\n  max: 20,',
    // Dangling colon against unchanged step property.
    brokenReplacement: '  min: 2,\n  max:',
    hasFinalNewline: true,
  },
];

describe('script suggestion replay via renderDryRunPayload', () => {
  for (const scenario of pairedModuleCases) {
    it(`replays paired valid and broken multi-line edits for ${scenario.extension}`, async () => {
      const content =
        [...scenario.newPrefixLines, ...scenario.sharedBodyLines].join('\n') +
        (scenario.hasFinalNewline ? '\n' : '');
      const expected = [...scenario.newPrefixLines, ...scenario.sharedBodyLines]
        .slice(scenario.startLine - 1, scenario.endLine)
        .join('\n');

      const snapshot = makeShiftedModifiedSnapshot(scenario.filename, content, {
        oldPrefixLines: scenario.oldPrefixLines,
        newPrefixLines: scenario.newPrefixLines,
        sharedBodyLines: scenario.sharedBodyLines,
      });

      const validPayload = renderDryRunPayload(
        await reviewResult(scenario.filename, content, scenario.endLine),
        {
          snapshot,
          ranges: [{ findingIndex: 0, side: 'RIGHT', startLine: scenario.startLine }],
          suggestions: new Map([[0, { expected, replacement: scenario.validReplacement }]]),
        },
      );
      const validSerialized = JSON.parse(JSON.stringify(validPayload)) as typeof validPayload;

      expect(validSerialized.writes).toEqual([]);
      expect(validSerialized.review.commit_id).toBe(headSha);
      expect(validSerialized.check.head_sha).toBe(headSha);
      expect(validSerialized.review.comments).toHaveLength(1);
      expect(validSerialized.review.comments[0]).toMatchObject({
        path: scenario.filename,
        start_line: scenario.startLine,
        start_side: 'RIGHT',
        line: scenario.endLine,
        side: 'RIGHT',
      });
      expect(validSerialized.review.comments[0]?.body).toContain(
        '\n\n```suggestion\n' + scenario.validReplacement + '\n```',
      );

      const expectedFileLines = [
        ...scenario.newPrefixLines,
        ...scenario.sharedBodyLines.slice(
          0,
          scenario.startLine - 1 - scenario.newPrefixLines.length,
        ),
        ...scenario.validReplacement.split('\n'),
        ...scenario.sharedBodyLines.slice(scenario.endLine - scenario.newPrefixLines.length),
      ];
      const literalExpectedFile =
        expectedFileLines.join('\n') + (scenario.hasFinalNewline ? '\n' : '');
      expect(applySerializedSuggestions(content, validSerialized.review.comments)).toBe(
        literalExpectedFile,
      );

      const brokenPayload = renderDryRunPayload(
        await reviewResult(scenario.filename, content, scenario.endLine),
        {
          snapshot,
          ranges: [{ findingIndex: 0, side: 'RIGHT', startLine: scenario.startLine }],
          suggestions: new Map([[0, { expected, replacement: scenario.brokenReplacement }]]),
        },
      );
      const brokenSerialized = JSON.parse(JSON.stringify(brokenPayload)) as typeof brokenPayload;

      expect(brokenSerialized.writes).toEqual([]);
      expect(brokenSerialized.review.commit_id).toBe(headSha);
      expect(brokenSerialized.check.head_sha).toBe(headSha);
      expect(brokenSerialized.review.comments).toHaveLength(1);
      expect(brokenSerialized.review.comments[0]).toMatchObject({
        path: scenario.filename,
        start_line: scenario.startLine,
        start_side: 'RIGHT',
        line: scenario.endLine,
        side: 'RIGHT',
      });
      expect(brokenSerialized.review.comments[0]?.body).not.toContain('```suggestion');
    });
  }

  for (const suffix of ['jsx', 'tsx'] as const) {
    it(`handles paired valid edit, valid deletion, and mismatched closing element in .${suffix}`, async () => {
      const filename = `src/view.${suffix}`;
      const oldPrefixLines = ['// old component note'];
      const newPrefixLines = ['// new component note', 'const title = "home";'];
      const sharedBodyLines = [
        'const heading = "initial";',
        'export const view = (',
        '  <section>',
        '    <article>',
        '      <span>{heading}</span>',
        '    </article>',
        '  </section>',
        ');',
      ];
      const hasFinalNewline = suffix === 'jsx';
      const content =
        [...newPrefixLines, ...sharedBodyLines].join('\n') + (hasFinalNewline ? '\n' : '');
      const snapshot = makeShiftedModifiedSnapshot(filename, content, {
        oldPrefixLines,
        newPrefixLines,
        sharedBodyLines,
      });

      // Valid multi-line edit on shifted RIGHT lines above unchanged JSX.
      const validStart = 2;
      const validEnd = 3;
      const validExpected = 'const title = "home";\nconst heading = "initial";';
      const validReplacement = 'const title = "about";\nconst heading = "updated";';
      const validPayload = renderDryRunPayload(await reviewResult(filename, content, validEnd), {
        snapshot,
        ranges: [{ findingIndex: 0, side: 'RIGHT', startLine: validStart }],
        suggestions: new Map([[0, { expected: validExpected, replacement: validReplacement }]]),
      });
      const validSerialized = JSON.parse(JSON.stringify(validPayload)) as typeof validPayload;

      expect(validSerialized.writes).toEqual([]);
      expect(validSerialized.review.commit_id).toBe(headSha);
      expect(validSerialized.check.head_sha).toBe(headSha);
      expect(validSerialized.review.comments[0]).toMatchObject({
        path: filename,
        start_line: validStart,
        start_side: 'RIGHT',
        line: validEnd,
        side: 'RIGHT',
      });
      expect(applySerializedSuggestions(content, validSerialized.review.comments)).toBe(
        [
          '// new component note',
          'const title = "about";',
          'const heading = "updated";',
          'export const view = (',
          '  <section>',
          '    <article>',
          '      <span>{heading}</span>',
          '    </article>',
          '  </section>',
          ');',
        ].join('\n') + (hasFinalNewline ? '\n' : ''),
      );

      // Valid deletion of an inner self-contained element line.
      const validDeleteLine = 7;
      const validDeletePayload = renderDryRunPayload(
        await reviewResult(filename, content, validDeleteLine),
        {
          snapshot,
          ranges: [{ findingIndex: 0, side: 'RIGHT' }],
          suggestions: new Map([
            [0, { expected: '      <span>{heading}</span>', replacement: '' }],
          ]),
        },
      );
      const validDeleteSerialized = JSON.parse(
        JSON.stringify(validDeletePayload),
      ) as typeof validDeletePayload;

      expect(validDeleteSerialized.writes).toEqual([]);
      expect(validDeleteSerialized.review.comments[0]).toMatchObject({
        path: filename,
        line: validDeleteLine,
        side: 'RIGHT',
      });
      expect(validDeleteSerialized.review.comments[0]?.body).toContain('\n\n```suggestion\n```');
      expect(applySerializedSuggestions(content, validDeleteSerialized.review.comments)).toBe(
        [
          '// new component note',
          'const title = "home";',
          'const heading = "initial";',
          'export const view = (',
          '  <section>',
          '    <article>',
          '    </article>',
          '  </section>',
          ');',
        ].join('\n') + (hasFinalNewline ? '\n' : ''),
      );

      // Broken deletion: removing `<article>` leaves a mismatched `</article>` inside `<section>`.
      const mismatchDeleteLine = 6;
      const mismatchPayload = renderDryRunPayload(
        await reviewResult(filename, content, mismatchDeleteLine),
        {
          snapshot,
          ranges: [{ findingIndex: 0, side: 'RIGHT' }],
          suggestions: new Map([[0, { expected: '    <article>', replacement: '' }]]),
        },
      );
      const mismatchSerialized = JSON.parse(
        JSON.stringify(mismatchPayload),
      ) as typeof mismatchPayload;

      expect(mismatchSerialized.writes).toEqual([]);
      expect(mismatchSerialized.review.commit_id).toBe(headSha);
      expect(mismatchSerialized.check.head_sha).toBe(headSha);
      expect(mismatchSerialized.review.comments).toHaveLength(1);
      expect(mismatchSerialized.review.comments[0]).toMatchObject({
        path: filename,
        line: mismatchDeleteLine,
        side: 'RIGHT',
      });
      expect(mismatchSerialized.review.comments[0]?.body).not.toContain('```suggestion');
    });
  }

  it('rejects a deletion that breaks surrounding delimiters in a .mts file', async () => {
    const filename = 'src/delimiters.mts';
    const oldPrefixLines = ['// old header'];
    const newPrefixLines = ['// new header', 'const ready = true;'];
    const sharedBodyLines = ['export const config = {', '  enabled: true,', '};'];
    const content = [...newPrefixLines, ...sharedBodyLines].join('\n') + '\n';
    const snapshot = makeShiftedModifiedSnapshot(filename, content, {
      oldPrefixLines,
      newPrefixLines,
      sharedBodyLines,
    });

    const payload = renderDryRunPayload(await reviewResult(filename, content, 5), {
      snapshot,
      ranges: [{ findingIndex: 0, side: 'RIGHT' }],
      suggestions: new Map([[0, { expected: '};', replacement: '' }]]),
    });
    const serialized = JSON.parse(JSON.stringify(payload)) as typeof payload;

    expect(serialized.writes).toEqual([]);
    expect(serialized.review.comments).toHaveLength(1);
    expect(serialized.review.comments[0]).toMatchObject({
      path: filename,
      line: 5,
      side: 'RIGHT',
    });
    expect(serialized.review.comments[0]?.body).not.toContain('```suggestion');
  });

  it('uses a parser-mode control distinguishing plain TypeScript from JSX/TSX', async () => {
    const oldPrefixLines = ['// old control'];
    const newPrefixLines = ['// new control'];
    const sharedBodyLines = ['const rawValue = 1;', 'export const typedValue = <string>rawValue;'];
    const content = [...newPrefixLines, ...sharedBodyLines].join('\n') + '\n';

    const evaluate = async (filename: string, mockContent = content) => {
      const context: DiffPositionContext = {
        snapshot: makeShiftedModifiedSnapshot(filename, content, {
          oldPrefixLines,
          newPrefixLines,
          sharedBodyLines,
        }),
        ranges: [{ findingIndex: 0, side: 'RIGHT' }],
        suggestions: new Map([
          [0, { expected: 'const rawValue = 1;', replacement: 'const rawValue = 2;' }],
        ]),
      };
      const payload = renderDryRunPayload(
        await reviewResult(filename, content, 2, mockContent),
        context,
      );
      return JSON.parse(JSON.stringify(payload)) as typeof payload;
    };

    const validStub = '// valid stub for mock review input\nexport const rawValue = 1;\n';
    const tsPayload = await evaluate('src/parser-mode.ts');
    const tsxPayload = await evaluate('src/parser-mode.tsx', validStub);
    const jsxPayload = await evaluate('src/parser-mode.jsx', validStub);

    expect(tsPayload.writes).toEqual([]);
    expect(tsPayload.review.comments).toHaveLength(1);
    expect(tsPayload.review.comments[0]?.body).toContain(
      '\n\n```suggestion\nconst rawValue = 2;\n```',
    );
    expect(applySerializedSuggestions(content, tsPayload.review.comments)).toBe(
      ['// new control', 'const rawValue = 2;', 'export const typedValue = <string>rawValue;'].join(
        '\n',
      ) + '\n',
    );

    for (const jsxModePayload of [tsxPayload, jsxPayload]) {
      expect(jsxModePayload.writes).toEqual([]);
      expect(jsxModePayload.review.comments).toHaveLength(1);
      expect(jsxModePayload.review.comments[0]).toMatchObject({ line: 2, side: 'RIGHT' });
      expect(jsxModePayload.review.comments[0]?.body).not.toContain('```suggestion');
    }
  });

  it('routes a stale blob snapshot to the summary fallback', async () => {
    const filename = 'src/stale.mjs';
    const oldPrefixLines = ['// old'];
    const newPrefixLines = ['// new'];
    const sharedBodyLines = ['export const count = 1;'];
    const content = [...newPrefixLines, ...sharedBodyLines].join('\n') + '\n';
    const staleSha = 'b'.repeat(40);

    const payload = renderDryRunPayload(await reviewResult(filename, content, 2), {
      snapshot: makeShiftedModifiedSnapshot(filename, content, {
        oldPrefixLines,
        newPrefixLines,
        sharedBodyLines,
        fileSha: staleSha,
      }),
      ranges: [{ findingIndex: 0, side: 'RIGHT' }],
      suggestions: new Map([
        [0, { expected: 'export const count = 1;', replacement: 'export const count = 2;' }],
      ]),
    });
    const serialized = JSON.parse(JSON.stringify(payload)) as typeof payload;

    expect(serialized.writes).toEqual([]);
    expect(serialized.review.commit_id).toBe(headSha);
    expect(serialized.check.head_sha).toBe(headSha);
    expect(serialized.review.comments).toEqual([]);
    expect(serialized.summary.findings).toEqual({ total: 1, inline: 0, summaryOnly: 1 });
  });
});
