import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MockReviewPublisher,
  planReviewWithPostedFingerprints,
  renderDryRunPayload,
  runMockReview,
  storeDryRunPayload,
  type DryRunPayload,
  type ReviewInput,
} from '../src/index.js';
import { projectPostedFingerprintHistory } from '../src/posted-fingerprint-history.js';
import { syntheticDiffContext } from './support/synthetic-diff-context.js';

const TENANT_ID = 'tenant-roundtrip';
const REPOSITORY = 'CompleteTech-Review/sandbox';
const PULL_REQUEST_NUMBER = 42;
const FIRST_HEAD = 'a'.repeat(40);
const NEXT_HEAD = 'b'.repeat(40);

const CLEAN_FILES = [{ path: 'src/types.d.ts', content: 'export type Answer = number;\n' }];
const BLOCKING_FILES = [
  { path: 'src/eval-first.ts', content: 'export const run = (value: string) => eval(value);\n' },
  { path: 'src/eval-second.ts', content: 'export const exec = (value: string) => eval(value);\n' },
];
const SINGLE_BLOCKING_FILES = [
  { path: 'src/eval-only.ts', content: 'export const only = (value: string) => eval(value);\n' },
];

function reviewInput(
  headSha: string,
  files: ReviewInput['files'],
  overrides: Partial<ReviewInput> = {},
): ReviewInput {
  return {
    tenantId: TENANT_ID,
    repository: REPOSITORY,
    pullRequestNumber: PULL_REQUEST_NUMBER,
    headSha,
    files,
    reviewEventPolicy: 'state_driven',
    ...overrides,
  };
}

function readStoredMockRecord(directory: string): {
  readonly fileName: string;
  readonly raw: string;
} {
  const entries = readdirSync(directory);
  expect(entries).toHaveLength(1);
  const fileName = entries[0]!;
  return { fileName, raw: readFileSync(join(directory, fileName), 'utf8') };
}

describe('posted budget writer roundtrip', () => {
  it('enforces COMMENT-only publication after filtering confirmed inline receipts while retaining failed ones', async () => {
    const first = await runMockReview(reviewInput(FIRST_HEAD, BLOCKING_FILES));
    const firstPreview = renderDryRunPayload(first, syntheticDiffContext(first));
    expect(firstPreview.reviewEventPolicy).toBe('state_driven');
    expect(firstPreview.review.event).toBe('REQUEST_CHANGES');
    expect(firstPreview.check.conclusion).toBe('failure');
    expect(first.fingerprintIdentity).not.toBeNull();

    const identity = first.fingerprintIdentity!;
    const confirmedFinding = first.findings.find(
      (finding) => finding.file === 'src/eval-first.ts' && finding.severity === 'blocker',
    );
    const failedFinding = first.findings.find(
      (finding) => finding.file === 'src/eval-second.ts' && finding.severity === 'blocker',
    );
    expect(confirmedFinding).toBeDefined();
    expect(failedFinding).toBeDefined();

    const projected = projectPostedFingerprintHistory({
      tenantId: TENANT_ID,
      repository: REPOSITORY,
      pullRequestNumber: PULL_REQUEST_NUMBER,
      algorithm: identity.algorithm,
      anchorCodec: identity.anchorCodec,
      complete: true,
      observations: [
        {
          receiptId: 'receipt-confirmed-blocker',
          tenantId: TENANT_ID,
          repository: REPOSITORY,
          pullRequestNumber: PULL_REQUEST_NUMBER,
          algorithm: identity.algorithm,
          anchorCodec: identity.anchorCodec,
          fingerprint: confirmedFinding!.fingerprint,
          placement: 'inline',
          outcome: 'confirmed',
        },
        {
          receiptId: 'receipt-failed-blocker',
          tenantId: TENANT_ID,
          repository: REPOSITORY,
          pullRequestNumber: PULL_REQUEST_NUMBER,
          algorithm: identity.algorithm,
          anchorCodec: identity.anchorCodec,
          fingerprint: failedFinding!.fingerprint,
          placement: 'inline',
          outcome: 'failed',
        },
      ],
    });
    expect(projected.status).toBe('projected');
    if (projected.status !== 'projected') throw new Error('expected projected history');
    expect(projected.history.fingerprints).toEqual([confirmedFinding!.fingerprint]);

    const next = await runMockReview(reviewInput(NEXT_HEAD, BLOCKING_FILES));
    const nextPreview = renderDryRunPayload(next, syntheticDiffContext(next));
    expect(nextPreview.reviewEventPolicy).toBe('state_driven');
    expect(nextPreview.review.event).toBe('REQUEST_CHANGES');
    expect(nextPreview.runId).toBe(next.runId);

    const plan = planReviewWithPostedFingerprints(
      next,
      syntheticDiffContext(next),
      projected.history,
    );
    const nextConfirmed = next.findings.find(
      (finding) => finding.file === 'src/eval-first.ts' && finding.severity === 'blocker',
    )!;
    const nextFailed = next.findings.find(
      (finding) => finding.file === 'src/eval-second.ts' && finding.severity === 'blocker',
    )!;

    expect(plan.payload.reviewEventPolicy).toBe('comment_only');
    expect(plan.payload.summary.reviewEventPolicy).toBe('comment_only');
    expect(plan.payload.review.event).toBe('COMMENT');
    expect(plan.payload.summary.reviewEvent).toBe('COMMENT');
    expect(plan.payload.noiseBudget.summaryFindingIds).toContain(nextConfirmed.id);
    expect(plan.payload.noiseBudget.inlineFindingIds).not.toContain(nextConfirmed.id);
    expect(plan.payload.noiseBudget.inlineFindingIds).toEqual([nextFailed.id]);
    expect(plan.postedOnSuccess).toEqual([nextFailed.fingerprint]);
    expect(plan.payload.summary.blocking).toBe(true);
    expect(plan.payload.check.conclusion).toBe('failure');
    expect(plan.payload.summary.checkConclusion).toBe('failure');

    const root = mkdtempSync(join(tmpdir(), 'posted-budget-roundtrip-blocking-'));
    const dryRunDir = join(root, 'dry-run');
    const mockDir = join(root, 'mock');
    try {
      const dryRunPath = storeDryRunPayload(plan.payload, dryRunDir);
      const publisher = new MockReviewPublisher(mockDir);
      publisher.publish(plan.payload);

      const storedDryRunRaw = readFileSync(dryRunPath, 'utf8');
      const storedDryRun = JSON.parse(storedDryRunRaw) as DryRunPayload;
      expect(storedDryRun.noiseBudget.inlineFindingIds).toEqual(
        plan.payload.noiseBudget.inlineFindingIds,
      );
      expect(storedDryRun.noiseBudget.summaryFindingIds).toEqual(
        plan.payload.noiseBudget.summaryFindingIds,
      );
      expect(storedDryRun.review.comments).toHaveLength(plan.payload.review.comments.length);
      expect(storedDryRun.review.commit_id).toBe(NEXT_HEAD);
      expect(storedDryRun.check.head_sha).toBe(NEXT_HEAD);
      expect(storedDryRun.summary.headSha).toBe(NEXT_HEAD);
      expect(storedDryRun.review.event).toBe('COMMENT');
      expect(storedDryRun.reviewEventPolicy).toBe('comment_only');
      expect(storedDryRun.summary).toEqual(plan.payload.summary);
      expect(storedDryRun.check.conclusion).toBe('failure');
      expect(storedDryRun.check.output.summary).toBe(plan.payload.check.output.summary);

      const storedMockFile = readStoredMockRecord(mockDir);
      const storedMock = publisher.read(
        REPOSITORY,
        PULL_REQUEST_NUMBER,
        plan.payload.summary.reviewKey,
      );
      expect(storedMock.reviewKey).toBe(plan.payload.summary.reviewKey);
      expect(storedMock.repository).toBe(REPOSITORY);
      expect(storedMock.pullRequestNumber).toBe(PULL_REQUEST_NUMBER);
      expect(storedMock.review.commit_id).toBe(NEXT_HEAD);
      expect(storedMock.review.event).toBe('COMMENT');
      expect(storedMock.review.comments).toHaveLength(plan.payload.review.comments.length);
      expect(storedMock.review.body).toBe(plan.payload.review.body);

      // Retry in the same directories.
      const retryDryRunPath = storeDryRunPayload(plan.payload, dryRunDir);
      publisher.publish(plan.payload);
      expect(retryDryRunPath).toBe(dryRunPath);
      expect(readFileSync(dryRunPath, 'utf8')).toBe(storedDryRunRaw);
      expect(readdirSync(dryRunDir)).toHaveLength(1);
      expect(readStoredMockRecord(mockDir)).toEqual(storedMockFile);

      // Attempt to replace the valid COMMENT record with a state-driven preview.
      expect(() => storeDryRunPayload(nextPreview, dryRunDir)).toThrow();
      expect(() => publisher.publish(nextPreview)).toThrow();

      expect(readFileSync(dryRunPath, 'utf8')).toBe(storedDryRunRaw);
      expect(readdirSync(dryRunDir)).toHaveLength(1);
      expect(readStoredMockRecord(mockDir)).toEqual(storedMockFile);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 25_000);

  it('cannot turn a failing check into success when the only blocking finding was already posted', async () => {
    const first = await runMockReview(reviewInput(FIRST_HEAD, SINGLE_BLOCKING_FILES));
    const identity = first.fingerprintIdentity!;
    const blocker = first.findings.find((finding) => finding.severity === 'blocker')!;
    expect(blocker).toBeDefined();

    const projected = projectPostedFingerprintHistory({
      tenantId: TENANT_ID,
      repository: REPOSITORY,
      pullRequestNumber: PULL_REQUEST_NUMBER,
      algorithm: identity.algorithm,
      anchorCodec: identity.anchorCodec,
      complete: true,
      observations: [
        {
          receiptId: 'receipt-only-blocker',
          tenantId: TENANT_ID,
          repository: REPOSITORY,
          pullRequestNumber: PULL_REQUEST_NUMBER,
          algorithm: identity.algorithm,
          anchorCodec: identity.anchorCodec,
          fingerprint: blocker.fingerprint,
          placement: 'inline',
          outcome: 'confirmed',
        },
      ],
    });
    expect(projected.status).toBe('projected');
    if (projected.status !== 'projected') throw new Error('expected projected history');

    const next = await runMockReview(reviewInput(NEXT_HEAD, SINGLE_BLOCKING_FILES));
    const plan = planReviewWithPostedFingerprints(
      next,
      syntheticDiffContext(next),
      projected.history,
    );
    expect(plan.payload.review.event).toBe('COMMENT');
    expect(plan.payload.reviewEventPolicy).toBe('comment_only');
    expect(plan.payload.noiseBudget.inlineFindingIds).toEqual([]);
    expect(plan.payload.review.comments).toHaveLength(0);
    expect(plan.postedOnSuccess).toEqual([]);
    expect(plan.payload.summary.blocking).toBe(true);
    expect(plan.payload.check.conclusion).toBe('failure');
    expect(plan.payload.summary.checkConclusion).toBe('failure');
  }, 25_000);

  it('downgrades clean state-driven previews to COMMENT-only records and rejects APPROVE overwrites', async () => {
    const first = await runMockReview(reviewInput(FIRST_HEAD, CLEAN_FILES));
    const firstPreview = renderDryRunPayload(first, syntheticDiffContext(first));
    expect(firstPreview.reviewEventPolicy).toBe('state_driven');
    expect(firstPreview.review.event).toBe('APPROVE');
    expect(firstPreview.check.conclusion).toBe('success');
    expect(first.fingerprintIdentity).not.toBeNull();

    const identity = first.fingerprintIdentity!;
    const projected = projectPostedFingerprintHistory({
      tenantId: TENANT_ID,
      repository: REPOSITORY,
      pullRequestNumber: PULL_REQUEST_NUMBER,
      algorithm: identity.algorithm,
      anchorCodec: identity.anchorCodec,
      complete: true,
      observations: [],
    });
    expect(projected.status).toBe('projected');
    if (projected.status !== 'projected') throw new Error('expected projected history');
    expect(projected.history.fingerprints).toEqual([]);

    const next = await runMockReview(reviewInput(NEXT_HEAD, CLEAN_FILES));
    const nextPreview = renderDryRunPayload(next, syntheticDiffContext(next));
    expect(nextPreview.reviewEventPolicy).toBe('state_driven');
    expect(nextPreview.review.event).toBe('APPROVE');

    const plan = planReviewWithPostedFingerprints(
      next,
      syntheticDiffContext(next),
      projected.history,
    );
    expect(plan.payload.reviewEventPolicy).toBe('comment_only');
    expect(plan.payload.review.event).toBe('COMMENT');
    expect(plan.payload.summary.reviewEvent).toBe('COMMENT');
    expect(plan.payload.summary.reviewEventPolicy).toBe('comment_only');
    expect(plan.payload.check.conclusion).toBe('success');
    expect(plan.payload.review.comments).toHaveLength(0);
    expect(plan.postedOnSuccess).toEqual([]);

    const root = mkdtempSync(join(tmpdir(), 'posted-budget-roundtrip-clean-'));
    const dryRunDir = join(root, 'dry-run');
    const mockDir = join(root, 'mock');
    try {
      const dryRunPath = storeDryRunPayload(plan.payload, dryRunDir);
      const publisher = new MockReviewPublisher(mockDir);
      publisher.publish(plan.payload);

      const storedDryRunRaw = readFileSync(dryRunPath, 'utf8');
      const storedDryRun = JSON.parse(storedDryRunRaw) as DryRunPayload;
      expect(storedDryRun.noiseBudget.inlineFindingIds).toEqual([]);
      expect(storedDryRun.noiseBudget.summaryFindingIds).toEqual([]);
      expect(storedDryRun.review.comments).toHaveLength(0);
      expect(storedDryRun.review.commit_id).toBe(NEXT_HEAD);
      expect(storedDryRun.review.event).toBe('COMMENT');
      expect(storedDryRun.summary).toEqual(plan.payload.summary);

      const storedMockFile = readStoredMockRecord(mockDir);
      const storedMock = publisher.read(
        REPOSITORY,
        PULL_REQUEST_NUMBER,
        plan.payload.summary.reviewKey,
      );
      expect(storedMock.review.commit_id).toBe(NEXT_HEAD);
      expect(storedMock.review.event).toBe('COMMENT');
      expect(storedMock.review.comments).toHaveLength(0);
      expect(storedMock.review.body).toBe(plan.payload.review.body);

      // Retry in the same directories.
      storeDryRunPayload(plan.payload, dryRunDir);
      publisher.publish(plan.payload);
      expect(readFileSync(dryRunPath, 'utf8')).toBe(storedDryRunRaw);
      expect(readdirSync(dryRunDir)).toHaveLength(1);
      expect(readStoredMockRecord(mockDir)).toEqual(storedMockFile);

      // Attempt to replace the valid COMMENT record with a state-driven APPROVE preview.
      expect(() => storeDryRunPayload(nextPreview, dryRunDir)).toThrow();
      expect(() => publisher.publish(nextPreview)).toThrow();

      expect(readFileSync(dryRunPath, 'utf8')).toBe(storedDryRunRaw);
      expect(readdirSync(dryRunDir)).toHaveLength(1);
      expect(readStoredMockRecord(mockDir)).toEqual(storedMockFile);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 25_000);
});
