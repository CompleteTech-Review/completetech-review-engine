import type { AdmittedCaptureRead, AdmittedCaptureReader } from '@ctr/db';
import { executeOfflineLargePrReview, type OfflineLargePrSnapshot } from '@ctr/review';
import {
  readAdmittedSnapshot,
  type AdmittedIncrementalPins,
} from './admitted-incremental-comparison.js';

export type AdmittedLargePrPins = AdmittedIncrementalPins;

/** Synthetic head-bound decision for offline preview experiments; authorizes nothing. */
export type AdmittedLargePrFullReviewDecision = NonNullable<
  Parameters<typeof executeOfflineLargePrReview>[3]
>;

export type AdmittedLargePrPreviewResult = {
  readonly binding: AdmittedCaptureRead['binding'];
  readonly contentHash: string;
  readonly result: Awaited<ReturnType<typeof executeOfflineLargePrReview>>;
};

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid admitted large PR preview');
}

function copyDecision(
  decision: AdmittedLargePrFullReviewDecision | undefined,
): AdmittedLargePrFullReviewDecision | undefined {
  if (decision === undefined || decision === null || typeof decision !== 'object') {
    return undefined;
  }
  return {
    headSha: decision.headSha,
    approved: decision.approved,
  };
}

/**
 * Offline preview that connects the checked admitted capture reader to
 * `executeOfflineLargePrReview` independently of between-push eligibility checks.
 *
 * Command authorization, base-policy threshold selection, quote treatment,
 * scheduling, and customer publication remain outside this experiment.
 */
export async function executeAdmittedLargePrPreview(
  reader: AdmittedCaptureReader,
  pinsInput: AdmittedLargePrPins,
  maxChangedLinesAuto: number,
  decisionInput?: AdmittedLargePrFullReviewDecision,
  signal?: AbortSignal,
): Promise<AdmittedLargePrPreviewResult> {
  check(Number.isSafeInteger(maxChangedLinesAuto) && maxChangedLinesAuto >= 0);
  const decision = copyDecision(decisionInput);
  const { binding, snapshot } = await readAdmittedSnapshot(reader, pinsInput, signal);
  signal?.throwIfAborted();

  check(
    typeof binding.owner === 'string' &&
      binding.owner.length > 0 &&
      typeof binding.repo === 'string' &&
      binding.repo.length > 0 &&
      binding.headSha === snapshot.headSha,
  );
  check(typeof snapshot.contentHash === 'string' && snapshot.contentHash.length > 0);

  // Derive every filename, count, and content value from the full admitted snapshot
  // before any file selection or exclusion.
  const files: OfflineLargePrSnapshot['files'][number][] = [];
  for (const file of snapshot.files) {
    check(typeof file.filename === 'string' && file.filename.length > 0);
    check(
      Number.isSafeInteger(file.additions) &&
        file.additions >= 0 &&
        Number.isSafeInteger(file.deletions) &&
        file.deletions >= 0 &&
        Number.isSafeInteger(file.changes) &&
        file.changes === file.additions + file.deletions,
    );
    check(file.content === null || typeof file.content === 'string');
    files.push({
      filename: file.filename,
      additions: file.additions,
      deletions: file.deletions,
      content: file.content,
    });
  }

  const offlineSnapshot: OfflineLargePrSnapshot = {
    headSha: snapshot.headSha,
    files,
  };

  const review = {
    tenantId: binding.tenantId,
    repository: `${binding.owner}/${binding.repo}`,
    pullRequestNumber: binding.pullNumber,
    headSha: binding.headSha,
  };

  const result = await executeOfflineLargePrReview(
    offlineSnapshot,
    review,
    maxChangedLinesAuto,
    decision,
  );
  signal?.throwIfAborted();

  return {
    binding,
    contentHash: snapshot.contentHash,
    result,
  };
}
