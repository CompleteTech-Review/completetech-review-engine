import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdmittedCaptureReader, AdmittedCaptureRead } from '@ctr/db';
import { runMockReview, type MockReviewResult } from '@ctr/review';
import {
  previewAdmittedSuggestionsWithPostedFingerprints,
  type SuggestionCandidate,
  type SuggestionRange,
} from '../src/admitted-suggestion-preview.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const runId = '22222222-2222-2222-2222-222222222222';
const uuid = '33333333-3333-3333-3333-333333333333';
const headSha = 'a'.repeat(40);
const baseSha = 'b'.repeat(40);
const repository = 'acme/repo';
const pullNumber = 9;
const path = 'src/joint.js';
const content = 'const first = 1;\nconst second = 2;\nconst note = 3;\n';
const sourceLines = content.trimEnd().split('\n');
const request = {
  tenantId,
  runId,
  expectedRepository: repository,
  expectedPullRequestNumber: pullNumber,
  expectedHeadSha: headSha,
};
const identity = { algorithm: 'ctr-finding/v2', anchorCodec: 'typescript-5.9.3/ast-v1' };
const fingerprint = { first: 'fp-first', second: 'fp-second', ordinary: 'fp-ordinary' };

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const blobSha = (value: string) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(value)}\0`)
    .update(value)
    .digest('hex');

function capture(): AdmittedCaptureRead {
  const binding = {
    tenantId,
    runId,
    snapshotId: uuid,
    repositoryId: uuid,
    pullNumber,
    headSha,
    app: 'review' as const,
    installationId: uuid,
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
        filename: path,
        status: 'added',
        sha: blobSha(content),
        additions: sourceLines.length,
        deletions: 0,
        changes: sourceLines.length,
        content,
      },
    ],
    diff: [
      `diff --git a/${path} b/${path}`,
      '--- /dev/null',
      `+++ b/${path}`,
      `@@ -0,0 +1,${sourceLines.length} @@`,
      ...sourceLines.map((line) => `+${line}`),
      '',
    ].join('\n'),
  });
  return {
    binding,
    capture: {
      tenantId,
      runId,
      snapshotId: uuid,
      repositoryId: uuid,
      pullNumber,
      headSha,
      app: 'review',
      installationId: uuid,
      githubAppId: 2,
      document,
      contentHash: sha256(document),
    },
  };
}

function reader(): AdmittedCaptureReader {
  return {
    read: vi.fn(async () => capture()),
    close: vi.fn(async () => {}),
  } as unknown as AdmittedCaptureReader;
}

function finding(id: keyof typeof fingerprint, line: number) {
  return {
    id,
    fingerprint: fingerprint[id],
    agentId: 'synthetic-reviewer',
    title: id === 'ordinary' ? 'Independent note' : `Edit ${id}`,
    body: id === 'ordinary' ? 'This finding has no edit candidate.' : 'Review this edit.',
    severity: 'high' as const,
    evidenceLevel: 'static_tool' as const,
    confidence: 1,
    status: 'open' as const,
    file: path,
    line,
    headSha,
  };
}

function edits(order: readonly (keyof typeof fingerprint)[]): {
  candidates: SuggestionCandidate[];
  ranges: SuggestionRange[];
} {
  const replacements = {
    first: 'const shared = 1;',
    second: 'const shared = 2;',
    ordinary: undefined,
  };
  return {
    candidates: order.flatMap((id, findingIndex) =>
      replacements[id]
        ? [
            {
              findingIndex,
              expected: sourceLines[id === 'first' ? 0 : 1]!,
              replacement: replacements[id]!,
            },
          ]
        : [],
    ),
    ranges: order.map((_, findingIndex) => ({ findingIndex, side: 'RIGHT' as const })),
  };
}

function scriptParses(source: string): boolean {
  try {
    // Compilation only: the function body is never invoked.
    new Function(source);
    return true;
  } catch {
    return false;
  }
}

function suggestionBody(body: string): string | null {
  const match = /\n\n```suggestion\n([\s\S]*?)```$/.exec(body);
  if (!match) return null;
  return match[1]!.endsWith('\n') ? match[1]!.slice(0, -1) : match[1]!;
}

function applyPresentedSuggestions(
  comments: readonly { line: number; start_line?: number; body: string }[],
) {
  const replacements = comments
    .map((comment) => ({ line: comment.line, text: suggestionBody(comment.body) }))
    .filter((item): item is { line: number; text: string } => item.text !== null)
    .sort((left, right) => right.line - left.line);
  const lines = [...sourceLines];
  for (const { line, text } of replacements) lines.splice(line - 1, 1, text);
  return lines.join('\n') + '\n';
}

describe('admitted joint suggestion replay after posted fingerprint filtering', () => {
  let baseReview: MockReviewResult;

  beforeAll(async () => {
    const seeded = await runMockReview({
      tenantId,
      repository,
      pullRequestNumber: pullNumber,
      headSha,
      files: [{ path, content }],
    });
    baseReview = {
      ...seeded,
      runId,
      fingerprintIdentity: identity,
    };
  });

  function reviewFor(order: readonly (keyof typeof fingerprint)[]): MockReviewResult {
    return {
      ...structuredClone(baseReview),
      findings: order.map((id) => finding(id, id === 'first' ? 1 : id === 'second' ? 2 : 3)),
    };
  }

  function history(review: MockReviewResult, fingerprints: string[]) {
    return {
      tenantId,
      repository,
      pullRequestNumber: pullNumber,
      fingerprintIdentity: review.fingerprintIdentity!,
      fingerprints,
    };
  }

  async function preview(order: readonly (keyof typeof fingerprint)[], suppressed: string[] = []) {
    const review = reviewFor(order);
    const { candidates, ranges } = edits(order);
    return previewAdmittedSuggestionsWithPostedFingerprints(
      reader(),
      request,
      review,
      candidates,
      ranges,
      history(review, suppressed),
    );
  }

  it.each([
    ['normal order', ['first', 'second', 'ordinary'] as const],
    ['reversed conflict order', ['second', 'first', 'ordinary'] as const],
  ])('%s retains original finding and edit associations', async (_label, order) => {
    const unfiltered = await preview(order);
    const allComments = unfiltered.payload.review.comments;
    expect(allComments).toHaveLength(3);
    expect(allComments.map((comment) => comment.line).sort()).toEqual([1, 2, 3]);
    expect(allComments.find((comment) => comment.line === 1)?.body).toContain(
      '```suggestion\nconst shared = 1;\n```',
    );
    expect(allComments.find((comment) => comment.line === 2)?.body).toContain(
      '```suggestion\nconst shared = 2;\n```',
    );
    expect(allComments.find((comment) => comment.line === 3)?.body).not.toContain('```suggestion');
    const bothApplied = applyPresentedSuggestions(allComments);
    expect(
      scriptParses(
        sourceLines.map((line, index) => (index === 0 ? 'const shared = 1;' : line)).join('\n'),
      ),
    ).toBe(true);
    expect(
      scriptParses(
        sourceLines.map((line, index) => (index === 1 ? 'const shared = 2;' : line)).join('\n'),
      ),
    ).toBe(true);
    expect(scriptParses(bothApplied)).toBe(false);
    expect(unfiltered.payload.writes).toEqual([]);
    expect(unfiltered.payload.review.commit_id).toBe(headSha);

    for (const [suppressedId, remainingId] of [
      ['fp-first', 'second'],
      ['fp-second', 'first'],
    ] as const) {
      const replay = await preview(order, [suppressedId]);
      const comments = replay.payload.review.comments;
      expect(comments).toHaveLength(2);
      const retainedLine = remainingId === 'first' ? 1 : 2;
      const retained = comments.find((comment) => comment.line === retainedLine);
      expect(retained).toBeDefined();
      expect(suggestionBody(retained!.body)).toBe(
        remainingId === 'first' ? 'const shared = 1;' : 'const shared = 2;',
      );
      expect(comments.find((comment) => comment.line === 3)?.body).toContain('Independent note');
      expect(replay.payload.summary.findings.summaryOnly).toBe(1);
      expect(replay.payload.review.body).toContain(
        `| high | static_tool | ${path}:${suppressedId === 'fp-first' ? 1 : 2} | Edit ${suppressedId === 'fp-first' ? 'first' : 'second'}`,
      );
      expect(scriptParses(applyPresentedSuggestions(comments))).toBe(true);
      expect(replay.payload.review.commit_id).toBe(headSha);
      expect(replay.payload.writes).toEqual([]);
      expect(replay.postedOnSuccess).toContain(fingerprint[remainingId]);
    }
  });

  it('checks an invalid remaining candidate and rejects mismatched history scope', async () => {
    const review = reviewFor(['first', 'second', 'ordinary']);
    const { candidates, ranges } = edits(['first', 'second', 'ordinary']);
    const invalid = candidates.map((candidate) =>
      candidate.findingIndex === 1 ? { ...candidate, replacement: 'export default ;' } : candidate,
    );
    const invalidReplay = await previewAdmittedSuggestionsWithPostedFingerprints(
      reader(),
      request,
      review,
      invalid,
      ranges,
      history(review, [fingerprint.first]),
    );
    expect(invalidReplay.payload.review.comments).toHaveLength(2);
    expect(
      invalidReplay.payload.review.comments.find((comment) => comment.line === 2)?.body,
    ).not.toContain('```suggestion');
    expect(invalidReplay.payload.summary.findings.summaryOnly).toBe(1);
    expect(invalidReplay.payload.review.commit_id).toBe(headSha);
    expect(invalidReplay.payload.writes).toEqual([]);

    await expect(
      previewAdmittedSuggestionsWithPostedFingerprints(
        reader(),
        request,
        review,
        candidates,
        ranges,
        { ...history(review, []), repository: 'other/repo' },
      ),
    ).rejects.toThrow('invalid posted fingerprint history');
  });
});
