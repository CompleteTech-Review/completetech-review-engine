import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { executeOfflineLargePrReview } from '../src/large-pr-offline.js';

const headSha = 'a'.repeat(40);
const otherHeadSha = 'b'.repeat(40);
const snapshot = {
  headSha,
  files: [{ filename: 'src/a.ts', additions: 7, deletions: 4, content: 'const x = 1;' }],
};
const review = { tenantId: 'tenant', repository: 'org/repo', pullRequestNumber: 1, headSha };
const decision = { headSha, approved: true };

describe('offline large PR full-review trigger', () => {
  it('documents that the caller-supplied decision carries no authority', async () => {
    const source = await readFile(new URL('../src/large-pr-offline.ts', import.meta.url), 'utf8');
    expect(source).toContain(
      '/** A caller-supplied full-review decision for one head. It is synthetic input and authorizes nothing; see docs/architecture/large-pr-policy.md. */',
    );
  });

  it('keeps an oversized snapshot summary-only without an affirmative decision', async () => {
    const result = await executeOfflineLargePrReview(snapshot, review, 10);
    expect(result.mode).toBe('summary-only');
  });

  it('runs the existing mock review for an oversized snapshot with a same-head decision', async () => {
    const result = await executeOfflineLargePrReview(snapshot, review, 10, decision);
    expect(result.mode).toBe('full');
    if (result.mode === 'full') expect(result.review.headSha).toBe(headSha);
  });

  it('runs the full review at the exact threshold without a decision', async () => {
    const result = await executeOfflineLargePrReview(snapshot, review, 11);
    expect(result.mode).toBe('full');
  });

  it('does not let a stale decision unlock an oversized snapshot', async () => {
    const result = await executeOfflineLargePrReview(snapshot, review, 10, {
      ...decision,
      headSha: otherHeadSha,
    });
    expect(result.mode).toBe('summary-only');
  });

  it('does not let a truthy nonboolean decision unlock an oversized snapshot', async () => {
    const malformedDecision = { headSha, approved: 'yes' } as unknown as typeof decision;
    const result = await executeOfflineLargePrReview(snapshot, review, 10, malformedDecision);
    expect(result.mode).toBe('summary-only');
  });

  it('returns the summary when contents are unavailable, while full execution fails', async () => {
    const unavailableSnapshot = {
      ...snapshot,
      files: [{ ...snapshot.files[0]!, content: null }],
    };
    const summary = await executeOfflineLargePrReview(unavailableSnapshot, review, 10);
    expect(summary.mode).toBe('summary-only');
    if (summary.mode === 'summary-only') expect(summary.requiredReview).toBe('incomplete');

    await expect(
      executeOfflineLargePrReview(unavailableSnapshot, review, 10, decision),
    ).rejects.toThrow('Snapshot content unavailable');
  });
});
