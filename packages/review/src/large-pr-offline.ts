import { selectLargePrReviewMode } from '@ctr/core';
import { runMockReview } from './pipeline.js';
import type { ReviewInput } from './types.js';

/** Caller-supplied snapshot data for offline experiments; no authority is implied. */
export interface OfflineLargePrSnapshot {
  readonly headSha: string;
  readonly files: readonly {
    readonly filename: string;
    readonly additions: number;
    readonly deletions: number;
    readonly content: string | null;
  }[];
}

/** A caller-supplied full-review decision for one head. It is synthetic input and authorizes nothing; see docs/architecture/large-pr-policy.md. */
export interface OfflineLargePrFullReviewDecision {
  readonly headSha: string;
  readonly approved: boolean;
}

/** Produces a non-passing change summary or runs the existing mock review. */
export async function executeOfflineLargePrReview(
  snapshot: OfflineLargePrSnapshot,
  review: Omit<ReviewInput, 'files'>,
  maxChangedLinesAuto: number,
  decision?: OfflineLargePrFullReviewDecision,
) {
  if (!/^[0-9a-f]{40}$/.test(snapshot.headSha) || snapshot.headSha !== review.headSha)
    throw new Error('Snapshot head mismatch');
  let additions = 0;
  let deletions = 0;
  for (const file of snapshot.files) {
    if (
      !Number.isSafeInteger(file.additions) ||
      file.additions < 0 ||
      !Number.isSafeInteger(file.deletions) ||
      file.deletions < 0
    )
      throw new RangeError('Invalid snapshot counts');
    additions += file.additions;
    deletions += file.deletions;
    if (!Number.isSafeInteger(additions) || !Number.isSafeInteger(deletions))
      throw new RangeError('Snapshot counts exceed the safe integer range');
  }
  const changedLines = additions + deletions;
  const mode = selectLargePrReviewMode({
    changedLines,
    maxChangedLinesAuto,
    explicitFullReview: decision?.headSha === snapshot.headSha && decision.approved === true,
  });
  if (mode === 'summary-only') {
    return {
      mode,
      headSha: snapshot.headSha,
      changedLines,
      filesChanged: snapshot.files.length,
      additions,
      deletions,
      requiredReview: 'incomplete' as const,
    };
  }
  const files = snapshot.files.map((file) => {
    if (typeof file.content !== 'string') throw new Error('Snapshot content unavailable');
    return { path: file.filename, content: file.content };
  });
  return { mode, review: await runMockReview({ ...review, files }) };
}
