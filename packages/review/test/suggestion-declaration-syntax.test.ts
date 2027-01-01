import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { runMockReview } from '../src/pipeline.js';
import {
  composeConsolidatedReview,
  renderDryRunPayload,
  type DiffPositionContext,
} from '../src/publisher.js';
import type { MockReviewResult } from '../src/types.js';

const headSha = 'c'.repeat(40);
const repository = 'synthetic/declaration-suggestions';
const pullRequestNumber = 23;

function blobSha(content: string): string {
  return createHash('sha1')
    .update(`blob ${Buffer.byteLength(content)}\0`)
    .update(content)
    .digest('hex');
}

function makeAddedSnapshot(filename: string, content: string, snapshotHeadSha = headSha) {
  const lines = content.replace(/\n$/, '').split('\n');
  const diff = [
    `diff --git a/${filename} b/${filename}`,
    '--- /dev/null',
    `+++ b/${filename}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
  ].join('\n');

  return {
    owner: 'synthetic',
    repo: 'declaration-suggestions',
    pullNumber: pullRequestNumber,
    headSha: snapshotHeadSha,
    files: [
      {
        filename,
        status: 'added' as const,
        sha: blobSha(content),
        additions: lines.length,
        deletions: 0,
        changes: lines.length,
        content,
      },
    ],
    diff,
  };
}

function makeLeftSideSnapshot(filename: string, oldLine: string) {
  const content = 'export interface Retained {\n  id: string;\n}\n';
  const diff = [
    `diff --git a/${filename} b/${filename}`,
    `--- a/${filename}`,
    `+++ b/${filename}`,
    '@@ -1 +0,0 @@',
    `-${oldLine}`,
  ].join('\n');

  return {
    owner: 'synthetic',
    repo: 'declaration-suggestions',
    pullNumber: pullRequestNumber,
    headSha,
    files: [
      {
        filename,
        status: 'modified' as const,
        sha: blobSha(content),
        additions: 0,
        deletions: 1,
        changes: 1,
        content,
      },
    ],
    diff,
  };
}

async function reviewResult(
  file: string,
  content: string,
  line: number,
): Promise<MockReviewResult> {
  const base = await runMockReview({
    tenantId: 'synthetic-declaration',
    repository,
    pullRequestNumber,
    headSha,
    files: [{ path: file, content }],
  });
  return {
    ...base,
    findings: [
      {
        id: 'decl-finding-1',
        fingerprint: 'decl-fingerprint-1',
        agentId: 'synthetic-check',
        title: 'Refine declaration',
        body: 'Validate prospective declaration syntax before rendering a suggestion.',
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

describe('TypeScript declaration suggestion syntax validation', () => {
  it.each(['types/api.d.ts', 'types/api.d.mts', 'types/api.d.cts'])(
    'accepts a valid interface edit in %s',
    async (file) => {
      const content =
        ['export interface User {', '  id: string;', '  name: string;', '}'].join('\n') + '\n';
      const expected = '  id: string;';
      const replacement = '  readonly id: string;';

      const result = await reviewResult(file, content, 2);
      const payload = renderDryRunPayload(result, {
        snapshot: makeAddedSnapshot(file, content),
        suggestions: new Map([[0, { expected, replacement }]]),
      });

      expect(payload.writes).toEqual([]);
      expect(payload.review.comments).toHaveLength(1);
      expect(payload.review.comments[0]).toMatchObject({ path: file, line: 2, side: 'RIGHT' });
      expect(payload.review.comments[0]?.body).toContain(
        '\n\n```suggestion\n' + replacement + '\n```',
      );
    },
  );

  it('accepts a valid multiline declaration edit', async () => {
    const file = 'types/session.d.ts';
    const content =
      [
        'export interface Session {',
        '  id: string;',
        '  label: string;',
        '  active: boolean;',
        '}',
      ].join('\n') + '\n';
    const expected = '  id: string;\n  label: string;';
    const replacement = '  readonly id: string;\n  readonly label: string;';

    const result = await reviewResult(file, content, 3);
    const context: DiffPositionContext = {
      snapshot: makeAddedSnapshot(file, content),
      ranges: [{ findingIndex: 0, side: 'RIGHT', startLine: 2 }],
      suggestions: new Map([[0, { expected, replacement }]]),
    };

    const payload = renderDryRunPayload(result, context);
    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]).toMatchObject({
      path: file,
      start_line: 2,
      start_side: 'RIGHT',
      line: 3,
      side: 'RIGHT',
    });
    expect(payload.review.comments[0]?.body).toContain(
      '\n\n```suggestion\n' + replacement + '\n```',
    );
  });

  it('accepts a deletion that preserves valid declaration syntax', async () => {
    const file = 'types/user.d.ts';
    const content =
      ['export interface User {', '  id: string;', '  nickname?: string;', '}'].join('\n') + '\n';

    const result = await reviewResult(file, content, 3);
    const payload = renderDryRunPayload(result, {
      snapshot: makeAddedSnapshot(file, content),
      suggestions: new Map([[0, { expected: '  nickname?: string;', replacement: '' }]]),
    });

    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]?.body).toContain('\n\n```suggestion\n```');
  });

  it('rejects a deletion that leaves broken syntax in the surrounding declaration file', async () => {
    const file = 'types/broken-delete.d.ts';
    const content = ['export interface User {', '  id: string;', '}'].join('\n') + '\n';

    const result = await reviewResult(file, content, 3);
    const ordinary = composeConsolidatedReview(result, {
      snapshot: makeAddedSnapshot(file, content),
    });
    const payload = composeConsolidatedReview(result, {
      snapshot: makeAddedSnapshot(file, content),
      suggestions: new Map([[0, { expected: '}', replacement: '' }]]),
    });

    expect(payload.writes).toEqual([]);
    expect(ordinary.review.comments).toHaveLength(1);
    expect(payload.review.comments).toEqual(ordinary.review.comments);
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
  });

  it('rejects invalid declaration syntax introduced by a replacement', async () => {
    const file = 'types/invalid-edit.d.mts';
    const content = ['export interface User {', '  id: string;', '}'].join('\n') + '\n';

    const result = await reviewResult(file, content, 2);
    const ordinary = composeConsolidatedReview(result, {
      snapshot: makeAddedSnapshot(file, content),
    });
    const payload = composeConsolidatedReview(result, {
      snapshot: makeAddedSnapshot(file, content),
      suggestions: new Map([[0, { expected: '  id: string;', replacement: '  id: ;' }]]),
    });

    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toEqual(ordinary.review.comments);
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
  });

  it('rejects mismatched expected text in a declaration file', async () => {
    const file = 'types/mismatch.d.cts';
    const content = ['export interface User {', '  id: string;', '}'].join('\n') + '\n';

    const result = await reviewResult(file, content, 2);
    const ordinary = composeConsolidatedReview(result, {
      snapshot: makeAddedSnapshot(file, content),
    });
    const payload = composeConsolidatedReview(result, {
      snapshot: makeAddedSnapshot(file, content),
      suggestions: new Map([
        [0, { expected: '  name: string;', replacement: '  readonly name: string;' }],
      ]),
    });

    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toEqual(ordinary.review.comments);
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
  });

  it('preserves the 4096-character size bound for declaration replacements', async () => {
    const file = 'types/oversized.d.ts';
    const content = 'export declare const label: string;\n';
    const replacement = `export declare const label: "${'a'.repeat(4096)}";`;

    const result = await reviewResult(file, content, 1);
    const ordinary = composeConsolidatedReview(result, {
      snapshot: makeAddedSnapshot(file, content),
    });
    const payload = composeConsolidatedReview(result, {
      snapshot: makeAddedSnapshot(file, content),
      suggestions: new Map([[0, { expected: 'export declare const label: string;', replacement }]]),
    });

    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toEqual(ordinary.review.comments);
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
  });

  it('routes a stale head snapshot to the summary without inline suggestion markup', async () => {
    const file = 'types/stale.d.ts';
    const content = ['export interface User {', '  id: string;', '}'].join('\n') + '\n';

    const result = await reviewResult(file, content, 2);
    const payload = renderDryRunPayload(result, {
      snapshot: makeAddedSnapshot(file, content, 'f'.repeat(40)),
      suggestions: new Map([
        [0, { expected: '  id: string;', replacement: '  readonly id: string;' }],
      ]),
    });

    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toEqual([]);
    expect(payload.summary.findings).toEqual({ total: 1, inline: 0, summaryOnly: 1 });
  });

  it('does not attach a suggestion to a left-side declaration edit', async () => {
    const file = 'types/left.d.ts';
    const oldLine = '  legacy: string;';
    const result = await reviewResult(file, 'export interface Retained {\n  id: string;\n}\n', 1);

    const payload = renderDryRunPayload(result, {
      snapshot: makeLeftSideSnapshot(file, oldLine),
      ranges: [{ findingIndex: 0, side: 'LEFT' }],
      suggestions: new Map([[0, { expected: oldLine, replacement: '  readonly legacy: string;' }]]),
    });

    expect(payload.writes).toEqual([]);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]).toMatchObject({ path: file, line: 1, side: 'LEFT' });
    expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
  });

  it.each([
    {
      file: 'src/control.ts',
      expected: 'export const version: string = "1";',
      replacement: 'export const version: string = "2";',
      valid: true,
    },
    {
      file: 'src/control.mts',
      expected: 'export const version: string = "1";',
      replacement: 'export const version: string = "2";',
      valid: true,
    },
    {
      file: 'src/control.ts',
      expected: 'export const version: string = "1";',
      replacement: 'export const version: = "2";',
      valid: false,
    },
  ])(
    'keeps ordinary script checks working for $file (valid=$valid)',
    async ({ file, expected, replacement, valid }) => {
      const content = `${expected}\n`;
      const result = await reviewResult(file, content, 1);
      const payload = renderDryRunPayload(result, {
        snapshot: makeAddedSnapshot(file, content),
        suggestions: new Map([[0, { expected, replacement }]]),
      });

      expect(payload.writes).toEqual([]);
      expect(payload.review.comments).toHaveLength(1);
      if (valid) {
        expect(payload.review.comments[0]?.body).toContain(
          '\n\n```suggestion\n' + replacement + '\n```',
        );
      } else {
        expect(payload.review.comments[0]?.body).not.toContain('```suggestion');
      }
    },
  );
});
