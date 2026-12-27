import { describe, expect, it } from 'vitest';
import { executeOfflineLargePrReview } from '../src/large-pr-offline.js';

const headSha = 'a'.repeat(40);
const snapshot = {
  headSha,
  files: [{ filename: 'src/a.ts', additions: 7, deletions: 4, content: 'const x = 1;' }],
};
const review = { tenantId: 'tenant', repository: 'org/repo', pullRequestNumber: 1, headSha };

describe('offline large PR review', () => {
  it('summarizes an oversized snapshot and marks required review incomplete', async () => {
    const result = await executeOfflineLargePrReview(snapshot, review, 10);
    expect(result).toEqual({
      mode: 'summary-only',
      headSha,
      changedLines: 11,
      filesChanged: 1,
      additions: 7,
      deletions: 4,
      requiredReview: 'incomplete',
    });
  });

  it('runs the existing mock review at the threshold', async () => {
    const result = await executeOfflineLargePrReview(snapshot, review, 11);
    expect(result.mode).toBe('full');
    if (result.mode === 'full') expect(result.review.headSha).toBe(headSha);
  });

  it('rejects mismatched heads and invalid or overflowing counts', async () => {
    await expect(
      executeOfflineLargePrReview(snapshot, { ...review, headSha: 'b'.repeat(40) }, 1),
    ).rejects.toThrow();
    for (const additions of [-1, 1.5, Number.MAX_SAFE_INTEGER]) {
      await expect(
        executeOfflineLargePrReview(
          { ...snapshot, files: [{ ...snapshot.files[0]!, additions }] },
          review,
          1,
        ),
      ).rejects.toThrow();
    }
    await expect(executeOfflineLargePrReview(snapshot, review, -1)).rejects.toThrow();
  });
});
