import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdmittedCaptureRead, AdmittedCaptureReader } from '@ctr/db';
import { runMockReview, type MockReviewResult, type PostedFingerprintHistory } from '@ctr/review';
import {
  projectPostedFingerprintHistory,
  type PostedFingerprintReceiptObservation,
} from '../../../packages/review/dist/posted-fingerprint-history.js';
import {
  previewAdmittedSuggestionsWithPostedFingerprints,
  type SuggestionCandidate,
  type SuggestionRange,
} from '../src/admitted-suggestion-preview.js';

const tenantId = '11111111-1111-1111-1111-111111111111';
const runId = '22222222-2222-2222-2222-222222222222';
const id = '33333333-3333-3333-3333-333333333333';
const firstHead = 'a'.repeat(40);
const secondHead = 'c'.repeat(40);
const base = 'b'.repeat(40);
const repository = 'acme/repo';
const pullRequestNumber = 9;
const filePath = 'src/example.ts';

const identity = {
  algorithm: 'ctr-finding/v2',
  anchorCodec: 'typescript-5.9.3/ast-v1',
} as const;

const sourceLines = [
  'const a = 1;',
  'const b = 2;',
  'const c = 3;',
  'const d = 4;',
  'const e = 5;',
  'const f = 6;',
  'const gap = 0;',
  'const g = 7;',
  'const h = 8;',
  'const tail = 9;',
  'const mismatch = 10;',
];
const content = `${sourceLines.join('\n')}\n`;

const requestFor = (headSha: string) => ({
  tenantId,
  runId,
  expectedRepository: repository,
  expectedPullRequestNumber: pullRequestNumber,
  expectedHeadSha: headSha,
});

const blob = (text: string) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(text)}\0`)
    .update(text)
    .digest('hex');
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function admitted(headSha: string): AdmittedCaptureRead {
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
  const added = sourceLines.map((line) => `+${line}`).join('\n');
  const document = JSON.stringify({
    schemaVersion: 1,
    app: 'review',
    installationId: 3,
    repositoryId: 4,
    owner: 'acme',
    repo: 'repo',
    pullNumber: pullRequestNumber,
    headSha,
    baseSha: base,
    mergeBaseSha: base,
    files: [
      {
        filename: filePath,
        status: 'added',
        sha: blob(content),
        additions: sourceLines.length,
        deletions: 0,
        changes: sourceLines.length,
        content,
      },
    ],
    diff: `diff --git a/${filePath} b/${filePath}\n--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1,${sourceLines.length} @@\n${added}\n`,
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

function fakeReader(read: () => AdmittedCaptureRead | Promise<AdmittedCaptureRead>) {
  return {
    read: vi.fn(async () => read()),
    close: vi.fn(async () => {}),
  } as unknown as AdmittedCaptureReader;
}

function projectHistory(
  observations: readonly PostedFingerprintReceiptObservation[],
): PostedFingerprintHistory {
  const projection = projectPostedFingerprintHistory({
    tenantId,
    repository,
    pullRequestNumber,
    algorithm: identity.algorithm,
    anchorCodec: identity.anchorCodec,
    complete: true,
    observations,
  });
  if (projection.status !== 'projected') {
    throw new Error(`Expected projected history, got ${projection.reason}`);
  }
  return projection.history;
}

const confirmedInlineReceipt = (
  receiptId: string,
  fingerprint: string,
): PostedFingerprintReceiptObservation => ({
  receiptId,
  tenantId,
  repository,
  pullRequestNumber,
  algorithm: identity.algorithm,
  anchorCodec: identity.anchorCodec,
  fingerprint,
  placement: 'inline',
  outcome: 'confirmed',
});

interface ParsedEdit {
  startLine: number;
  line: number;
  replacement: string;
}

function extractSuggestions(
  comments: readonly { start_line?: number; line: number; body: string }[],
): ParsedEdit[] {
  const edits: ParsedEdit[] = [];
  for (const comment of comments) {
    const match = /```suggestion\n([\s\S]*?)\n```/u.exec(comment.body);
    if (!match) continue;
    edits.push({
      startLine: comment.start_line ?? comment.line,
      line: comment.line,
      replacement: match[1]!,
    });
  }
  return edits;
}

function applySuggestions(
  original: string,
  edits: readonly ParsedEdit[],
): { ok: true; content: string } | { ok: false; conflicts: readonly [ParsedEdit, ParsedEdit][] } {
  const ordered = [...edits].sort(
    (left, right) => left.startLine - right.startLine || left.line - right.line,
  );
  const conflicts: [ParsedEdit, ParsedEdit][] = [];
  for (let i = 1; i < ordered.length; i += 1) {
    const prev = ordered[i - 1]!;
    const curr = ordered[i]!;
    if (prev.line >= curr.startLine) {
      conflicts.push([prev, curr]);
    }
  }
  if (conflicts.length > 0) return { ok: false, conflicts };

  const hasFinalNewline = original.endsWith('\n');
  const lines = original.split('\n');
  if (hasFinalNewline) lines.pop();

  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    const edit = ordered[i]!;
    lines.splice(
      edit.startLine - 1,
      edit.line - edit.startLine + 1,
      ...edit.replacement.split('\n'),
    );
  }
  if (hasFinalNewline && lines.length > 0) lines.push('');
  return { ok: true, content: lines.join('\n') };
}

const candidates: readonly SuggestionCandidate[] = [
  {
    findingIndex: 0,
    expected: 'const a = 1;\nconst b = 2;\nconst c = 3;',
    replacement: 'const a = 10;\nconst b = 20;\nconst c = 30;',
  },
  {
    findingIndex: 1,
    expected: 'const b = 2;\nconst c = 3;\nconst d = 4;',
    replacement: 'const b = 200;\nconst c = 300;\nconst d = 400;',
  },
  {
    findingIndex: 2,
    expected: 'const e = 5;\nconst f = 6;',
    replacement: 'const e = 50;\nconst f = 60;',
  },
  {
    findingIndex: 3,
    expected: 'const g = 7;\nconst h = 8;',
    replacement: 'const g = 70;\nconst h = 80;',
  },
  {
    findingIndex: 4,
    expected: 'const mismatch = 999;',
    replacement: 'const mismatch = 100;',
  },
];

const ranges: readonly SuggestionRange[] = [
  { findingIndex: 0, side: 'RIGHT', startLine: 1 },
  { findingIndex: 1, side: 'RIGHT', startLine: 2 },
  { findingIndex: 2, side: 'RIGHT', startLine: 5 },
  { findingIndex: 3, side: 'RIGHT', startLine: 8 },
  { findingIndex: 4, side: 'RIGHT' },
];

let reviewTemplate: MockReviewResult;

function buildReview(headSha: string): MockReviewResult {
  const baseFinding = reviewTemplate.findings[0]!;
  return {
    ...reviewTemplate,
    runId,
    headSha,
    fingerprintIdentity: identity,
    findings: [
      {
        ...baseFinding,
        id: 'overlap-posted',
        fingerprint: 'fp-overlap-posted',
        title: 'Posted overlapping edit',
        body: 'Update lines 1-3.',
        line: 3,
        headSha,
      },
      {
        ...baseFinding,
        id: 'overlap-surviving',
        fingerprint: 'fp-overlap-surviving',
        title: 'Surviving overlapping edit',
        body: 'Update lines 2-4.',
        line: 4,
        headSha,
      },
      {
        ...baseFinding,
        id: 'adjacent',
        fingerprint: 'fp-adjacent',
        title: 'Adjacent edit',
        body: 'Update lines 5-6.',
        line: 6,
        headSha,
      },
      {
        ...baseFinding,
        id: 'independent',
        fingerprint: 'fp-independent',
        title: 'Independent edit',
        body: 'Update lines 8-9.',
        line: 9,
        headSha,
      },
      {
        ...baseFinding,
        id: 'mismatched',
        fingerprint: 'fp-mismatched',
        title: 'Mismatched expected text',
        body: 'Update line 11.',
        line: 11,
        headSha,
      },
    ],
    policy: {
      ...reviewTemplate.policy,
      values: {
        ...reviewTemplate.policy.values,
        maxInlineComments: 10,
      },
    },
  };
}

beforeAll(async () => {
  const raw = await runMockReview({
    tenantId,
    repository,
    pullRequestNumber,
    headSha: firstHead,
    files: [{ path: filePath, content }],
  });
  reviewTemplate = {
    ...raw,
    runId,
    findings: [
      {
        id: 'seed',
        fingerprint: 'seed',
        agentId: 'mock-reviewer',
        title: 'Seed finding',
        body: 'Seed body.',
        severity: 'high',
        evidenceLevel: 'static_tool',
        confidence: 1,
        status: 'open',
        file: filePath,
        line: 1,
        headSha: firstHead,
      },
    ],
  };
});

describe('receipt-filtered range conflicts', () => {
  it('emits conflicting overlapping multiline edits when both are eligible under existing policy', async () => {
    const reader = fakeReader(() => admitted(firstHead));
    const result = await previewAdmittedSuggestionsWithPostedFingerprints(
      reader,
      requestFor(firstHead),
      buildReview(firstHead),
      candidates,
      ranges,
      projectHistory([]),
    );

    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(reader.close).not.toHaveBeenCalled();
    expect(result.payload.review.commit_id).toBe(firstHead);
    expect(result.payload.writes).toEqual([]);

    const edits = extractSuggestions(result.payload.review.comments);
    expect(edits).toHaveLength(4);
    const applied = applySuggestions(content, edits);
    expect(applied.ok).toBe(false);
    if (!applied.ok) {
      expect(applied.conflicts).toHaveLength(1);
      expect(applied.conflicts[0]?.[0]).toMatchObject({ startLine: 1, line: 3 });
      expect(applied.conflicts[0]?.[1]).toMatchObject({ startLine: 2, line: 4 });
    }
  });

  it('matches a control preview with the posted edit omitted and applies remaining edits cleanly', async () => {
    const history = projectHistory([confirmedInlineReceipt('rcpt-1', 'fp-overlap-posted')]);
    const reader = fakeReader(() => admitted(secondHead));
    const filtered = await previewAdmittedSuggestionsWithPostedFingerprints(
      reader,
      requestFor(secondHead),
      buildReview(secondHead),
      candidates,
      ranges,
      history,
    );

    const baseControl = buildReview(secondHead);
    const controlReview: MockReviewResult = {
      ...baseControl,
      findings: [{ ...baseControl.findings[0]!, confidence: 0 }, ...baseControl.findings.slice(1)],
    };
    const control = await previewAdmittedSuggestionsWithPostedFingerprints(
      fakeReader(() => admitted(secondHead)),
      requestFor(secondHead),
      controlReview,
      candidates.slice(1),
      ranges.slice(1),
      projectHistory([]),
    );

    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(reader.close).not.toHaveBeenCalled();
    expect(filtered.payload.writes).toEqual([]);
    expect(filtered.payload.review.commit_id).toBe(secondHead);

    expect(filtered.payload.noiseBudget.summaryFindingIds).toEqual(['overlap-posted']);
    expect(filtered.payload.noiseBudget.inlineFindingIds).toEqual([
      'adjacent',
      'independent',
      'mismatched',
      'overlap-surviving',
    ]);
    expect(filtered.postedOnSuccess).toEqual([
      'fp-adjacent',
      'fp-independent',
      'fp-mismatched',
      'fp-overlap-surviving',
    ]);

    expect(filtered.payload.review.comments).toEqual(control.payload.review.comments);
    expect(filtered.payload.noiseBudget.inlineFindingIds).toEqual(
      control.payload.noiseBudget.inlineFindingIds,
    );
    expect(filtered.payload.noiseBudget.summaryFindingIds).toEqual(
      control.payload.noiseBudget.summaryFindingIds,
    );
    expect(filtered.payload.summary.findings).toEqual(control.payload.summary.findings);
    expect(filtered.postedOnSuccess).toEqual(control.postedOnSuccess);
    expect(filtered.payload.writes).toEqual(control.payload.writes);

    const mismatchedComment = filtered.payload.review.comments.find((c) => c.line === 11);
    expect(mismatchedComment).toBeDefined();
    expect(mismatchedComment?.body).not.toContain('```suggestion');

    const edits = extractSuggestions(filtered.payload.review.comments);
    expect(edits).toHaveLength(3);
    const applied = applySuggestions(content, edits);
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.content).toBe(
        [
          'const a = 1;',
          'const b = 200;',
          'const c = 300;',
          'const d = 400;',
          'const e = 50;',
          'const f = 60;',
          'const gap = 0;',
          'const g = 70;',
          'const h = 80;',
          'const tail = 9;',
          'const mismatch = 10;',
          '',
        ].join('\n'),
      );
    }
  });

  it('produces identical output when candidates and ranges are provided in reverse order', async () => {
    const history = projectHistory([confirmedInlineReceipt('rcpt-1', 'fp-overlap-posted')]);
    const forward = await previewAdmittedSuggestionsWithPostedFingerprints(
      fakeReader(() => admitted(secondHead)),
      requestFor(secondHead),
      buildReview(secondHead),
      candidates,
      ranges,
      history,
    );
    const reversed = await previewAdmittedSuggestionsWithPostedFingerprints(
      fakeReader(() => admitted(secondHead)),
      requestFor(secondHead),
      buildReview(secondHead),
      [...candidates].reverse(),
      [...ranges].reverse(),
      history,
    );

    expect(reversed.payload.review.comments).toEqual(forward.payload.review.comments);
    expect(reversed.payload.noiseBudget.inlineFindingIds).toEqual(
      forward.payload.noiseBudget.inlineFindingIds,
    );
    expect(reversed.payload.noiseBudget.summaryFindingIds).toEqual(
      forward.payload.noiseBudget.summaryFindingIds,
    );
    expect(reversed.postedOnSuccess).toEqual(forward.postedOnSuccess);
    expect(reversed.payload.writes).toEqual([]);
  });

  it('prevents output when the admission is revoked at the second read', async () => {
    let reads = 0;
    const reader = fakeReader(() => {
      reads += 1;
      if (reads === 2) throw new Error('revoked');
      return admitted(secondHead);
    });
    const history = projectHistory([confirmedInlineReceipt('rcpt-1', 'fp-overlap-posted')]);

    await expect(
      previewAdmittedSuggestionsWithPostedFingerprints(
        reader,
        requestFor(secondHead),
        buildReview(secondHead),
        candidates,
        ranges,
        history,
      ),
    ).rejects.toThrow();

    expect(reader.read).toHaveBeenCalledTimes(2);
    expect(reader.close).not.toHaveBeenCalled();
  });

  it('blocks projection for incomplete, ambiguous, and conflicting receipt batches', () => {
    const receipt = confirmedInlineReceipt('rcpt-1', 'fp-overlap-posted');

    expect(
      projectPostedFingerprintHistory({
        tenantId,
        repository,
        pullRequestNumber,
        algorithm: identity.algorithm,
        anchorCodec: identity.anchorCodec,
        complete: false,
        observations: [receipt],
      }),
    ).toEqual({ status: 'blocked', reason: 'incomplete' });

    expect(
      projectPostedFingerprintHistory({
        tenantId,
        repository,
        pullRequestNumber,
        algorithm: identity.algorithm,
        anchorCodec: identity.anchorCodec,
        complete: true,
        observations: [{ ...receipt, outcome: 'ambiguous' }],
      }),
    ).toEqual({ status: 'blocked', reason: 'ambiguous' });

    expect(
      projectPostedFingerprintHistory({
        tenantId,
        repository,
        pullRequestNumber,
        algorithm: identity.algorithm,
        anchorCodec: identity.anchorCodec,
        complete: true,
        observations: [receipt, { ...receipt, fingerprint: 'fp-other' }],
      }),
    ).toEqual({ status: 'blocked', reason: 'conflict' });
  });
});
