import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { runMockReview } from '../src/pipeline.js';
import { composeConsolidatedReview, type DiffPositionContext } from '../src/publisher.js';
import type { MockReviewResult } from '../src/types.js';

const headSha = 'a'.repeat(40);
const path = 'src/greeting.ts';
const expected = 'export const greeting: string = "Hello";';
const content = `${expected}\n`;
const snapshot: DiffPositionContext['snapshot'] = {
  owner: 'synthetic',
  repo: 'repo',
  pullNumber: 7,
  headSha,
  files: [
    {
      filename: path,
      status: 'added',
      sha: createHash('sha1')
        .update(`blob ${Buffer.byteLength(content)}\0`)
        .update(content)
        .digest('hex'),
      content,
      additions: 1,
      deletions: 0,
      changes: 1,
    },
  ],
  diff: `diff --git a/${path} b/${path}\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+${expected}\n`,
};

describe('offline TypeScript type annotation syntax', () => {
  let baseline: MockReviewResult;
  beforeAll(async () => {
    baseline = await runMockReview({
      tenantId: 'synthetic-tenant',
      repository: 'synthetic/repo',
      pullRequestNumber: 7,
      headSha,
      files: [{ path, content }],
    });
  });

  it('checks the whole prospective file, including unchanged lines', () => {
    const brokenLine = 'export const broken = ;';
    const fullContent = `${expected}\n${brokenLine}\n`;
    const fullSnapshot: DiffPositionContext['snapshot'] = {
      ...snapshot,
      files: [
        {
          ...snapshot.files[0]!,
          content: fullContent,
          sha: createHash('sha1')
            .update(`blob ${Buffer.byteLength(fullContent)}\0`)
            .update(fullContent)
            .digest('hex'),
          status: 'modified',
          additions: 1,
          deletions: 1,
          changes: 2,
        },
      ],
      diff: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-export const greeting: string = "Hi";\n+${expected}\n`,
    };
    const result: MockReviewResult = {
      ...structuredClone(baseline),
      findings: [
        {
          id: 'greeting',
          fingerprint: 'greeting',
          agentId: 'mock-reviewer',
          title: 'Update greeting',
          body: 'Use a different greeting.',
          severity: 'high',
          evidenceLevel: 'static_tool',
          confidence: 1,
          status: 'open',
          file: path,
          line: 1,
          headSha,
        },
      ],
    };
    const ordinary = composeConsolidatedReview(result, { snapshot: fullSnapshot });
    const payload = composeConsolidatedReview(result, {
      snapshot: fullSnapshot,
      suggestions: new Map([
        [0, { expected, replacement: 'export const greeting: string = "Welcome";' }],
      ]),
    });
    expect(ordinary.review.comments).toHaveLength(1);
    expect(payload.review.comments).toEqual(ordinary.review.comments);
    expect(payload.writes).toEqual([]);
  });

  it.each([
    { replacement: 'export const greeting: string = "Welcome";', valid: true },
    { replacement: 'export const greeting: = "Welcome";', valid: false },
  ])('checks a prospective TypeScript file: $replacement', async ({ replacement, valid }) => {
    const base = structuredClone(baseline);
    const result = {
      ...base,
      findings: [
        {
          id: 'greeting',
          fingerprint: 'greeting',
          agentId: 'mock-reviewer',
          title: 'Update greeting',
          body: 'Use a different greeting.',
          severity: 'high' as const,
          evidenceLevel: 'static_tool' as const,
          confidence: 1,
          status: 'open' as const,
          file: path,
          line: 1,
          headSha,
        },
      ],
    };
    const payload = composeConsolidatedReview(result, {
      snapshot,
      suggestions: new Map([[0, { expected, replacement }]]),
    });
    const comment = payload.review.comments[0];
    expect(comment).toMatchObject({ path, line: 1, side: 'RIGHT' });
    if (valid) expect(comment?.body).toContain(`\n\n\`\`\`suggestion\n${replacement}\n\`\`\``);
    else expect(comment?.body).not.toContain('```suggestion');
    expect(payload.writes).toEqual([]);
  });
});
