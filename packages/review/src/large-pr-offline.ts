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
  const headSha = snapshot.headSha;
  const { headSha: reviewHeadSha, ...reviewRest } = review;
  if (!/^[0-9a-f]{40}$/.test(headSha) || headSha !== reviewHeadSha)
    throw new Error('Snapshot head mismatch');
  const sourceFiles = snapshot.files;
  if (!Array.isArray(sourceFiles) || !Number.isSafeInteger(sourceFiles.length))
    throw new TypeError('Invalid snapshot files');
  const fileCount = sourceFiles.length;
  const seenFilenames = new Set<string>();
  const capturedFiles: { path: string; content: string | null }[] = [];
  let additions = 0;
  let deletions = 0;
  for (let index = 0; index < fileCount; index += 1) {
    if (!Object.hasOwn(sourceFiles, index)) throw new TypeError('Sparse snapshot file inventory');
    const entry = sourceFiles[index];
    if (entry === null || typeof entry !== 'object')
      throw new TypeError('Invalid snapshot file entry');
    const filename = entry.filename;
    const fileAdditions = entry.additions;
    const fileDeletions = entry.deletions;
    const content = entry.content;
    if (typeof filename !== 'string' || filename.length === 0)
      throw new TypeError('Invalid snapshot filename');
    if (seenFilenames.has(filename)) throw new Error('Duplicate snapshot filename');
    seenFilenames.add(filename);
    if (
      !Number.isSafeInteger(fileAdditions) ||
      fileAdditions < 0 ||
      !Number.isSafeInteger(fileDeletions) ||
      fileDeletions < 0
    )
      throw new RangeError('Invalid snapshot counts');
    additions += fileAdditions;
    deletions += fileDeletions;
    if (
      !Number.isSafeInteger(additions) ||
      !Number.isSafeInteger(deletions) ||
      !Number.isSafeInteger(additions + deletions)
    )
      throw new RangeError('Snapshot counts exceed the safe integer range');
    if (content !== null && typeof content !== 'string')
      throw new TypeError('Invalid snapshot content');
    capturedFiles.push({ path: filename, content });
  }
  const changedLines = additions + deletions;
  const mode = selectLargePrReviewMode({
    changedLines,
    maxChangedLinesAuto,
    explicitFullReview:
      decision !== undefined &&
      decision !== null &&
      decision.headSha === headSha &&
      decision.approved === true,
  });
  if (mode === 'summary-only') {
    return {
      mode,
      headSha,
      changedLines,
      filesChanged: capturedFiles.length,
      additions,
      deletions,
      requiredReview: 'incomplete' as const,
    };
  }
  const files = capturedFiles.map((file) => {
    if (file.content === null) throw new Error('Snapshot content unavailable');
    return { path: file.path, content: file.content };
  });
  return { mode, review: await runMockReview({ ...reviewRest, headSha, files }) };
}
