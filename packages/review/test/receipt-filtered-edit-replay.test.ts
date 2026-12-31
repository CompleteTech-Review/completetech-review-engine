import { createHash } from 'node:crypto';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import type { Finding } from '@ctr/core';
import { runMockReview } from '../src/pipeline.js';
import {
  projectPostedFingerprintHistory,
  type PostedFingerprintReceiptObservation,
} from '../src/posted-fingerprint-history.js';
import {
  planReviewWithPostedFingerprints,
  type DiffPositionContext,
  type DryRunPayload,
  type InlineComment,
} from '../src/publisher.js';

const algorithm = 'ctr-finding/v2';
const anchorCodec = 'typescript-5.9.3/ast-v1';
const identity = { algorithm, anchorCodec };
const scope = {
  tenantId: 'synthetic-tenant',
  repository: 'synthetic/edit-replay',
  pullRequestNumber: 57,
};
const receiptScope = { ...scope, ...identity };

const head1Sha = '1'.repeat(40);
const head2Sha = '2'.repeat(40);

const primaryPath = 'src/primary.ts';
const secondaryPath = 'src/secondary.ts';

const head1Primary = [
  'export const alpha = 1;',
  'export const beta = 1;',
  'export const gamma = 1;',
  'export const delta = 1;',
  'export const epsilon = 1;',
  'export {};',
  '',
].join('\n');

const head2Primary = [
  'export const alpha = 1;',
  'export const beta = 2;',
  'export const gamma = 3;',
  'export const delta = 4;',
  'export const epsilon = 5;',
  'export {};',
  '',
].join('\n');

const head2Secondary = [
  'export const alpha = 10;',
  'export const beta = 20;',
  'export const gamma = 30;',
  'export const delta = 40;',
  'export const epsilon = 50;',
  'export {};',
  '',
].join('\n');

function blobSha(content: string): string {
  return createHash('sha1')
    .update(`blob ${Buffer.byteLength(content)}\0`)
    .update(content)
    .digest('hex');
}

function buildFileDiff(filename: string, before: string, after: string): string {
  const beforeLines = before.trimEnd().split('\n');
  const afterLines = after.trimEnd().split('\n');
  const body = afterLines.map((line, index) => {
    const prior = beforeLines[index];
    if (prior === line) return ` ${line}`;
    return [`-${prior}`, `+${line}`].join('\n');
  });
  return [
    `diff --git a/${filename} b/${filename}`,
    `--- a/${filename}`,
    `+++ b/${filename}`,
    `@@ -1,${beforeLines.length} +1,${afterLines.length} @@`,
    ...body,
    '',
  ].join('\n');
}

function makeFinding(
  headSha: string,
  agentId: string,
  overrides: Pick<Finding, 'id' | 'fingerprint' | 'file' | 'line' | 'severity' | 'confidence'>,
): Finding {
  return {
    ...overrides,
    agentId,
    title: `Synthetic finding ${overrides.id}`,
    body: `Deterministic replay finding for ${overrides.file}:${overrides.line}.`,
    evidenceLevel: 'static_tool',
    status: 'open',
    headSha,
  };
}

function syntheticObservation(
  overrides: Partial<PostedFingerprintReceiptObservation>,
): PostedFingerprintReceiptObservation {
  return {
    receiptId: 'synthetic-receipt',
    ...receiptScope,
    fingerprint: 'fp-suppressed-alpha',
    placement: 'inline',
    outcome: 'confirmed',
    ...overrides,
  };
}

function head2Context(): DiffPositionContext {
  const secondaryBefore = [
    'export const alpha = 10;',
    'export const beta = 10;',
    'export const gamma = 10;',
    'export const delta = 10;',
    'export const epsilon = 10;',
    'export {};',
    '',
  ].join('\n');
  return {
    snapshot: {
      owner: 'synthetic',
      repo: 'edit-replay',
      pullNumber: scope.pullRequestNumber,
      headSha: head2Sha,
      files: [
        {
          filename: primaryPath,
          status: 'modified',
          sha: blobSha(head2Primary),
          additions: 4,
          deletions: 4,
          changes: 8,
          content: head2Primary,
        },
        {
          filename: secondaryPath,
          status: 'modified',
          sha: blobSha(head2Secondary),
          additions: 4,
          deletions: 4,
          changes: 8,
          content: head2Secondary,
        },
      ],
      diff: [
        buildFileDiff(primaryPath, head1Primary, head2Primary),
        buildFileDiff(secondaryPath, secondaryBefore, head2Secondary),
      ].join(''),
    },
    ranges: [
      { findingIndex: 0, side: 'RIGHT', startLine: 2 },
      { findingIndex: 1, side: 'RIGHT' },
      { findingIndex: 2, side: 'RIGHT' },
      { findingIndex: 3, side: 'RIGHT' },
      { findingIndex: 4, side: 'RIGHT' },
      { findingIndex: 5, side: 'RIGHT' },
      { findingIndex: 6, side: 'RIGHT' },
    ],
    suggestions: new Map([
      // Suppressed on head 2, overlapping lines 2-3 of src/primary.ts.
      [
        0,
        {
          expected: 'export const beta = 2;\nexport const gamma = 3;',
          replacement: 'export const beta = 200;\nexport const gamma = 300;',
        },
      ],
      // Fresh edit competing for line 2 of src/primary.ts.
      [1, { expected: 'export const beta = 2;', replacement: 'export const beta = 22;' }],
      // Adjacent fresh edit on line 3 of src/primary.ts.
      [2, { expected: 'export const gamma = 3;', replacement: 'export const gamma = 33;' }],
      // Fresh edit rejected by TypeScript syntax screening; must remain an ordinary comment.
      [3, { expected: 'export const delta = 4;', replacement: 'export const delta = ;' }],
      // Fresh edit on line 2 of src/secondary.ts (same line number as finding 1).
      [4, { expected: 'export const beta = 20;', replacement: 'export const beta = 220;' }],
      // Fresh edit beyond the inline budget.
      [5, { expected: 'export const epsilon = 5;', replacement: 'export const epsilon = 55;' }],
      // Suppressed on head 2, competing for line 5 of src/primary.ts.
      [6, { expected: 'export const epsilon = 5;', replacement: 'export const epsilon = 500;' }],
    ]),
  };
}

function applySerializedSuggestionsByFile(
  sources: Readonly<Record<string, string>>,
  comments: readonly InlineComment[],
): Record<string, string> {
  const byFile = new Map<string, { start: number; end: number; replacement: string }[]>();
  for (const comment of comments) {
    const match = /\n\n```suggestion\n([\s\S]*?)(?:\n)?```$/.exec(comment.body);
    if (!match) continue;
    const edits = byFile.get(comment.path) ?? [];
    edits.push({
      start: comment.start_line ?? comment.line,
      end: comment.line,
      replacement: match[1]!,
    });
    byFile.set(comment.path, edits);
  }

  const result: Record<string, string> = {};
  for (const [filename, source] of Object.entries(sources)) {
    const edits = (byFile.get(filename) ?? []).sort((a, b) => a.start - b.start);
    for (let i = 1; i < edits.length; i++) {
      expect(edits[i]!.start, `overlapping suggestion edits in ${filename}`).toBeGreaterThan(
        edits[i - 1]!.end,
      );
    }
    const lines = source.trimEnd().split('\n');
    for (const edit of edits.reverse()) {
      lines.splice(edit.start - 1, edit.end - edit.start + 1, ...edit.replacement.split('\n'));
    }
    result[filename] = `${lines.join('\n')}\n`;
  }
  return result;
}

function assertValidTypeScript(filename: string, content: string): void {
  const transpiled = ts.transpileModule(content, {
    fileName: filename,
    compilerOptions: { target: ts.ScriptTarget.ESNext },
    reportDiagnostics: true,
  });
  const errors = (transpiled.diagnostics ?? []).filter(
    (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
  );
  expect(errors, `syntax diagnostics in ${filename}`).toEqual([]);
}

function findingIdsByCommentPosition(
  payload: DryRunPayload,
): { path: string; startLine: number; line: number; hasSuggestion: boolean }[] {
  return payload.review.comments.map((comment) => ({
    path: comment.path,
    startLine: comment.start_line ?? comment.line,
    line: comment.line,
    hasSuggestion: /```suggestion\n/.test(comment.body),
  }));
}

async function buildHead2Fixture() {
  const head2Base = await runMockReview({
    ...scope,
    headSha: head2Sha,
    files: [
      { path: primaryPath, content: head2Primary },
      { path: secondaryPath, content: head2Secondary },
    ],
  });
  const agentId = head2Base.execution.agent.key;
  const findings: Finding[] = [
    makeFinding(head2Sha, agentId, {
      id: '01-suppressed-overlap',
      fingerprint: 'fp-suppressed-alpha',
      file: primaryPath,
      line: 3,
      severity: 'blocker',
      confidence: 1,
    }),
    makeFinding(head2Sha, agentId, {
      id: '02-fresh-primary-line2',
      fingerprint: 'fp-fresh-beta',
      file: primaryPath,
      line: 2,
      severity: 'high',
      confidence: 0.99,
    }),
    makeFinding(head2Sha, agentId, {
      id: '03-fresh-primary-line3',
      fingerprint: 'fp-fresh-gamma',
      file: primaryPath,
      line: 3,
      severity: 'high',
      confidence: 0.98,
    }),
    makeFinding(head2Sha, agentId, {
      id: '04-fresh-syntax-rejected',
      fingerprint: 'fp-fresh-syntax',
      file: primaryPath,
      line: 4,
      severity: 'high',
      confidence: 0.97,
    }),
    makeFinding(head2Sha, agentId, {
      id: '05-fresh-secondary-line2',
      fingerprint: 'fp-fresh-secondary-beta',
      file: secondaryPath,
      line: 2,
      severity: 'high',
      confidence: 0.96,
    }),
    makeFinding(head2Sha, agentId, {
      id: '06-fresh-over-budget',
      fingerprint: 'fp-fresh-over-budget',
      file: primaryPath,
      line: 5,
      severity: 'high',
      confidence: 0.95,
    }),
    makeFinding(head2Sha, agentId, {
      id: '07-suppressed-syntax-control',
      fingerprint: 'fp-suppressed-syntax',
      file: primaryPath,
      line: 5,
      severity: 'blocker',
      confidence: 1,
    }),
  ];
  return {
    ...head2Base,
    fingerprintIdentity: identity,
    findings,
    policy: {
      ...head2Base.policy,
      values: { ...head2Base.policy.values, maxInlineComments: 4 },
    },
  };
}

describe('receipt-filtered edit replay across pushes', () => {
  it('suppresses repeated confirmed inline receipts without consuming budget or corrupting adjacent and cross-file edits', async () => {
    // First head: seed synthetic confirmed inline posts (no live write occurs).
    const head1Base = await runMockReview({
      ...scope,
      headSha: head1Sha,
      files: [{ path: primaryPath, content: head1Primary }],
    });
    const head1 = {
      ...head1Base,
      fingerprintIdentity: identity,
      findings: [
        makeFinding(head1Sha, head1Base.execution.agent.key, {
          id: 'h1-alpha',
          fingerprint: 'fp-suppressed-alpha',
          file: primaryPath,
          line: 2,
          severity: 'blocker',
          confidence: 1,
        }),
        makeFinding(head1Sha, head1Base.execution.agent.key, {
          id: 'h1-syntax',
          fingerprint: 'fp-suppressed-syntax',
          file: primaryPath,
          line: 5,
          severity: 'blocker',
          confidence: 1,
        }),
      ],
    };
    const emptyProjection = projectPostedFingerprintHistory({
      ...receiptScope,
      complete: true,
      observations: [],
    });
    expect(emptyProjection.status).toBe('projected');
    if (emptyProjection.status !== 'projected') throw new Error('expected empty projection');

    const head1Plan = planReviewWithPostedFingerprints(head1, undefined, emptyProjection.history);
    expect(head1Plan.payload.review.commit_id).toBe(head1Sha);
    expect(head1Plan.payload.writes).toEqual([]);

    // Synthetic receipts from head 1: confirmed inline (including exact replay and second receipt ID),
    // plus summary-only, planned, and failed controls that must not suppress later pushes.
    const alphaReceipt = syntheticObservation({
      receiptId: 'receipt-h1-alpha',
      fingerprint: 'fp-suppressed-alpha',
    });
    const projected = projectPostedFingerprintHistory({
      ...receiptScope,
      complete: true,
      observations: [
        alphaReceipt,
        alphaReceipt,
        syntheticObservation({
          receiptId: 'receipt-h1-syntax-1',
          fingerprint: 'fp-suppressed-syntax',
        }),
        syntheticObservation({
          receiptId: 'receipt-h1-syntax-2',
          fingerprint: 'fp-suppressed-syntax',
        }),
        syntheticObservation({
          receiptId: 'receipt-h1-summary',
          fingerprint: 'fp-fresh-beta',
          placement: 'summary',
          outcome: 'confirmed',
        }),
        syntheticObservation({
          receiptId: 'receipt-h1-planned',
          fingerprint: 'fp-fresh-gamma',
          placement: 'inline',
          outcome: 'planned',
        }),
        syntheticObservation({
          receiptId: 'receipt-h1-failed',
          fingerprint: 'fp-fresh-secondary-beta',
          placement: 'inline',
          outcome: 'failed',
        }),
      ],
    });
    expect(projected.status).toBe('projected');
    if (projected.status !== 'projected') throw new Error('expected projected history');
    expect(projected.history.fingerprints).toEqual(['fp-suppressed-alpha', 'fp-suppressed-syntax']);

    // Second head with overlapping suggestions and a tight 4-comment inline budget.
    const head2 = await buildHead2Fixture();
    const filteredPlan = planReviewWithPostedFingerprints(head2, head2Context(), projected.history);
    const serialized = JSON.parse(JSON.stringify(filteredPlan.payload)) as DryRunPayload;

    expect(serialized.review.commit_id).toBe(head2Sha);
    expect(serialized.check.head_sha).toBe(head2Sha);
    expect(serialized.writes).toEqual([]);
    expect(serialized.noiseBudget).toEqual({
      maxInlineComments: 4,
      evaluated: 7,
      inlineFindingIds: [
        '02-fresh-primary-line2',
        '03-fresh-primary-line3',
        '04-fresh-syntax-rejected',
        '05-fresh-secondary-line2',
      ],
      summaryFindingIds: [
        '01-suppressed-overlap',
        '06-fresh-over-budget',
        '07-suppressed-syntax-control',
      ],
    });
    expect(serialized.summary.findings).toEqual({ total: 7, inline: 4, summaryOnly: 3 });
    expect(filteredPlan.postedOnSuccess).toEqual([
      'fp-fresh-beta',
      'fp-fresh-gamma',
      'fp-fresh-syntax',
      'fp-fresh-secondary-beta',
    ]);
    expect(findingIdsByCommentPosition(serialized)).toEqual([
      { path: primaryPath, startLine: 2, line: 2, hasSuggestion: true },
      { path: primaryPath, startLine: 3, line: 3, hasSuggestion: true },
      { path: primaryPath, startLine: 4, line: 4, hasSuggestion: false },
      { path: secondaryPath, startLine: 2, line: 2, hasSuggestion: true },
    ]);

    // Suppressed replacements must never appear in inline comments; rejected syntax stays ordinary.
    const combinedBodies = serialized.review.comments.map((comment) => comment.body).join('\n');
    expect(combinedBodies).not.toContain('export const beta = 200;');
    expect(combinedBodies).not.toContain('export const gamma = 300;');
    expect(combinedBodies).not.toContain('export const epsilon = 500;');
    expect(combinedBodies).not.toContain('export const delta = ;');
    expect(serialized.review.body).toContain('01-suppressed-overlap');
    expect(serialized.review.body).toContain('06-fresh-over-budget');
    expect(serialized.review.body).toContain('07-suppressed-syntax-control');

    // Apply serialized suggestion blocks to head 2 across both files.
    const applied = applySerializedSuggestionsByFile(
      { [primaryPath]: head2Primary, [secondaryPath]: head2Secondary },
      serialized.review.comments,
    );
    expect(applied[primaryPath]).toBe(
      [
        'export const alpha = 1;',
        'export const beta = 22;',
        'export const gamma = 33;',
        'export const delta = 4;',
        'export const epsilon = 5;',
        'export {};',
        '',
      ].join('\n'),
    );
    expect(applied[secondaryPath]).toBe(
      [
        'export const alpha = 10;',
        'export const beta = 220;',
        'export const gamma = 30;',
        'export const delta = 40;',
        'export const epsilon = 50;',
        'export {};',
        '',
      ].join('\n'),
    );
    assertValidTypeScript(primaryPath, applied[primaryPath]!);
    assertValidTypeScript(secondaryPath, applied[secondaryPath]!);

    // Control without history: the two blocker suppressed fingerprints consume 2 of 4 slots,
    // displacing the ordinary syntax-rejected comment and the second file's edit.
    const unfilteredPlan = planReviewWithPostedFingerprints(
      head2,
      head2Context(),
      emptyProjection.history,
    );
    expect(unfilteredPlan.payload.noiseBudget.inlineFindingIds).toEqual([
      '01-suppressed-overlap',
      '07-suppressed-syntax-control',
      '02-fresh-primary-line2',
      '03-fresh-primary-line3',
    ]);
    expect(unfilteredPlan.payload.noiseBudget.summaryFindingIds).toEqual([
      '04-fresh-syntax-rejected',
      '05-fresh-secondary-line2',
      '06-fresh-over-budget',
    ]);
    expect(unfilteredPlan.postedOnSuccess).toEqual([
      'fp-suppressed-alpha',
      'fp-suppressed-syntax',
      'fp-fresh-beta',
      'fp-fresh-gamma',
    ]);
  });

  it('blocks incomplete, ambiguous, and conflicting synthetic receipt batches and rejects scope mismatches', async () => {
    const valid = syntheticObservation({ receiptId: 'valid-1' });
    expect(
      projectPostedFingerprintHistory({
        ...receiptScope,
        complete: false,
        observations: [valid],
      }),
    ).toEqual({ status: 'blocked', reason: 'incomplete' });

    expect(
      projectPostedFingerprintHistory({
        ...receiptScope,
        complete: true,
        observations: [
          valid,
          syntheticObservation({ receiptId: 'ambiguous-1', outcome: 'ambiguous' }),
        ],
      }),
    ).toEqual({ status: 'blocked', reason: 'ambiguous' });

    expect(
      projectPostedFingerprintHistory({
        ...receiptScope,
        complete: true,
        observations: [
          valid,
          syntheticObservation({ receiptId: 'valid-1', fingerprint: 'fp-conflict' }),
        ],
      }),
    ).toEqual({ status: 'blocked', reason: 'conflict' });

    const head2 = await buildHead2Fixture();
    expect(() =>
      planReviewWithPostedFingerprints(head2, head2Context(), {
        tenantId: 'other-tenant',
        repository: scope.repository,
        pullRequestNumber: scope.pullRequestNumber,
        fingerprintIdentity: identity,
        fingerprints: ['fp-suppressed-alpha'],
      }),
    ).toThrow('invalid posted fingerprint history');
  });
});
