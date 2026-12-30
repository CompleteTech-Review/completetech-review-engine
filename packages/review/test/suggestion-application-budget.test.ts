import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { runMockReview } from '../src/pipeline.js';
import { composeConsolidatedReview, type DiffPositionContext } from '../src/publisher.js';

const headSha = 'c'.repeat(40);
const path = 'src/config.ts';
const original =
  [
    'export const header = "stable";',
    'const alpha = 1;',
    'const beta = 0;',
    'const gamma = 1;',
    'const delta = 0;',
    'const epsilon = 0;',
    'export {};',
  ].join('\n') + '\n';

function pinnedContext(): DiffPositionContext {
  return {
    snapshot: {
      owner: 'synthetic',
      repo: 'inline-acceptance',
      pullNumber: 41,
      headSha,
      files: [
        {
          filename: path,
          status: 'modified',
          sha: createHash('sha1')
            .update(`blob ${Buffer.byteLength(original)}\0`)
            .update(original)
            .digest('hex'),
          additions: 3,
          deletions: 2,
          changes: 5,
          content: original,
        },
      ],
      diff: [
        `diff --git a/${path} b/${path}`,
        `--- a/${path}`,
        `+++ b/${path}`,
        '@@ -1,6 +1,7 @@',
        ' export const header = "stable";',
        '-const alpha = 0;',
        '+const alpha = 1;',
        ' const beta = 0;',
        '-const gamma = 0;',
        '+const gamma = 1;',
        ' const delta = 0;',
        '+const epsilon = 0;',
        ' export {};',
      ].join('\n'),
    },
    ranges: Array.from({ length: 5 }, (_, findingIndex) => ({
      findingIndex,
      side: 'RIGHT' as const,
    })),
    suggestions: new Map([
      [0, { expected: 'const alpha = 1;', replacement: 'const alpha = 2;' }],
      [1, { expected: 'const gamma = 0;', replacement: 'const gamma = 2;' }],
      [2, { expected: 'const epsilon = 0;', replacement: 'const epsilon = 3;' }],
      [3, { expected: 'const beta = 0;', replacement: 'const beta = 2;' }],
      [4, { expected: 'export {};', replacement: 'export const beyondBudget = true;' }],
    ]),
  };
}

function applySerializedSuggestions(
  comments: ReturnType<typeof composeConsolidatedReview>['review']['comments'],
): string {
  const edits = comments.flatMap((comment) => {
    const match = /```suggestion\n([\s\S]*?)\n```/.exec(comment.body);
    if (!match) return [];
    const replacement = match[1]!.endsWith('\n') ? match[1]!.slice(0, -1) : match[1]!;
    return [{ start: comment.start_line ?? comment.line, end: comment.line, replacement }];
  });
  const lines = original.trimEnd().split('\n');
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    lines.splice(edit.start - 1, edit.end - edit.start + 1, ...edit.replacement.split('\n'));
  }
  return `${lines.join('\n')}\n`;
}

it('applies serialized inline suggestions to the pinned head within the noise budget', async () => {
  const base = await runMockReview({
    tenantId: 'synthetic-acceptance',
    repository: 'synthetic/inline-acceptance',
    pullRequestNumber: 41,
    headSha,
    files: [{ path, content: original }],
  });
  const findings = [2, 4, 6, 3, 7].map((line, index) => ({
    id: `suggestion-${index}`,
    fingerprint: `fingerprint-${index}`,
    agentId: 'synthetic-check',
    title: `Synthetic finding ${index}`,
    body: 'A deterministic inline acceptance finding.',
    severity: 'high' as const,
    evidenceLevel: 'static_tool' as const,
    confidence: 1,
    file: path,
    line,
    status: 'open' as const,
    headSha,
  }));
  const result = {
    ...base,
    findings,
    policy: {
      ...base.policy,
      values: { ...base.policy.values, maxInlineComments: 4 },
    },
  };
  const context = pinnedContext();
  const payload = composeConsolidatedReview(result, context);
  const serialized = JSON.parse(JSON.stringify(payload)) as typeof payload;

  expect(serialized.review.commit_id).toBe(headSha);
  expect(serialized.check.head_sha).toBe(headSha);
  expect(serialized.review.comments).toHaveLength(4);
  expect(serialized.noiseBudget).toMatchObject({
    maxInlineComments: 4,
    evaluated: 5,
    inlineFindingIds: findings.slice(0, 4).map(({ id }) => id),
    summaryFindingIds: ['suggestion-4'],
  });
  expect(serialized.summary.findings).toEqual({ total: 5, inline: 4, summaryOnly: 1 });
  expect(serialized.review.comments.map(({ line }) => line)).toEqual([2, 4, 6, 3]);
  expect(serialized.review.comments.map(({ body }) => /```suggestion\n/.test(body))).toEqual([
    true,
    false,
    true,
    true,
  ]);
  expect(serialized.review.comments.some(({ body }) => body.includes('beyondBudget'))).toBe(false);
  expect(serialized.review.comments.some(({ body }) => body.includes('const gamma = 2;'))).toBe(
    false,
  );

  expect(applySerializedSuggestions(serialized.review.comments)).toBe(
    [
      'export const header = "stable";',
      'const alpha = 2;',
      'const beta = 2;',
      'const gamma = 1;',
      'const delta = 0;',
      'const epsilon = 3;',
      'export {};',
    ].join('\n') + '\n',
  );
});
