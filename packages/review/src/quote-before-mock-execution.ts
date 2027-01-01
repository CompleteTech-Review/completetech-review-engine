import {
  calculateSnapshotReviewUnitsV1,
  selectLargePrReviewMode,
  type ReviewUnitCalculationV1,
} from '@ctr/core';
import {
  createAggregateCheckLifecycle,
  type CheckRunRecord,
  type CheckRunWriter,
  type QueuedReviewEstimate,
} from './check-run.js';
import {
  executeOfflineLargePrReview,
  type OfflineLargePrFullReviewDecision,
  type OfflineLargePrSnapshot,
} from './large-pr-offline.js';
import { buildRunId } from './pipeline.js';
import type { ReviewInput } from './types.js';

const HEAD_SHA = /^[0-9a-f]{40}$/;

/** Confirmation request passed to the injected port after the queued estimate is created. */
export interface QueuedEstimateConfirmationRequest {
  readonly runId: string;
  readonly headSha: string;
  readonly checkRunId: number;
  readonly detailsUrl: string;
  readonly quote: ReviewUnitCalculationV1;
  readonly maxChangedLinesAuto: number;
  readonly reviewMode: 'summary-only' | 'full';
}

/**
 * Injected confirmation seam for offline composition. Returns boolean `true` only when
 * the queued estimate for this exact run and head is confirmed. It authorizes nothing in production.
 */
export type QueuedEstimateConfirmation = (
  request: QueuedEstimateConfirmationRequest,
  signal?: AbortSignal,
) => Promise<boolean>;

/** Injected port that rechecks the current head SHA immediately before starting mock work. */
export type CurrentHeadReader = (
  context: Readonly<{ runId: string; expectedHeadSha: string }>,
  signal?: AbortSignal,
) => Promise<string>;

export interface QuoteBeforeMockExecutionInput {
  readonly writer: CheckRunWriter;
  readonly dashboardOrigin: string;
  readonly snapshot: OfflineLargePrSnapshot;
  readonly review: Omit<ReviewInput, 'files'>;
  readonly presetDepthFactor: number;
  readonly maxChangedLinesAuto: number;
  readonly decision?: OfflineLargePrFullReviewDecision;
  readonly runId?: string;
  readonly confirmQueuedEstimate: QueuedEstimateConfirmation;
  readonly readCurrentHead: CurrentHeadReader;
  readonly executeReview?: typeof executeOfflineLargePrReview;
  readonly signal?: AbortSignal;
  readonly now?: () => Date;
}

export type QuoteBeforeMockExecutionBlockedReason =
  'confirmation_failed' | 'cancelled' | 'head_changed';

export type QuoteBeforeMockExecutionResult =
  | {
      readonly status: 'executed';
      readonly runId: string;
      readonly headSha: string;
      readonly checkRunId: number;
      readonly detailsUrl: string;
      readonly quote: ReviewUnitCalculationV1;
      readonly changedLines: number;
      readonly mode: 'summary-only' | 'full';
      readonly queuedCheck: CheckRunRecord;
      readonly execution: Awaited<ReturnType<typeof executeOfflineLargePrReview>>;
    }
  | {
      readonly status: 'blocked';
      readonly reason: QuoteBeforeMockExecutionBlockedReason;
      readonly runId: string;
      readonly headSha: string;
      readonly checkRunId: number;
      readonly detailsUrl: string;
      readonly quote: ReviewUnitCalculationV1;
      readonly changedLines: number;
      readonly mode: 'summary-only' | 'full';
      readonly queuedCheck: CheckRunRecord;
      readonly currentHeadSha?: string;
    };

function isNonNegativeSafeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);
}

function captureSnapshot(snapshot: OfflineLargePrSnapshot): OfflineLargePrSnapshot {
  if (!snapshot || typeof snapshot !== 'object' || !Array.isArray(snapshot.files)) {
    throw new TypeError('Snapshot must be an object with a files array');
  }
  const headSha = snapshot.headSha;
  if (typeof headSha !== 'string' || !HEAD_SHA.test(headSha)) {
    throw new Error('Snapshot head mismatch');
  }
  const files = snapshot.files.map((file) => {
    if (!file || typeof file !== 'object') {
      throw new TypeError('Snapshot file entry must be an object');
    }
    const { filename, additions, deletions, content } = file;
    if (typeof filename !== 'string') {
      throw new TypeError('Snapshot filename must be a string');
    }
    if (!isNonNegativeSafeInteger(additions) || !isNonNegativeSafeInteger(deletions)) {
      throw new RangeError('Invalid snapshot counts');
    }
    if (content !== null && typeof content !== 'string') {
      throw new TypeError('Snapshot content must be a string or null');
    }
    return Object.freeze({ filename, additions, deletions, content });
  });
  return Object.freeze({
    headSha,
    files: Object.freeze(files),
  });
}

function captureDecision(
  decision: OfflineLargePrFullReviewDecision | undefined,
): OfflineLargePrFullReviewDecision | undefined {
  if (decision === undefined) return undefined;
  if (!decision || typeof decision !== 'object') {
    return undefined;
  }
  return Object.freeze({
    headSha: decision.headSha,
    approved: decision.approved,
  });
}

/**
 * Offline composition of the estimate-enabled aggregate check-run lifecycle with
 * `executeOfflineLargePrReview`.
 *
 * Captures an immutable snapshot of files, review input, and optional decision before
 * any async wait; derives the quote and large-PR mode from that same captured snapshot;
 * queues the aggregate check with the formatted estimate; requires confirmation of the
 * queued estimate for this run and head; rechecks the current head SHA; transitions the
 * check to `in_progress`; and only then runs the offline large-PR review path.
 *
 * This module is offline only. It does not price units, authorize triggers, or activate
 * any production worker.
 */
export async function executeQuotedOfflineLargePrReview(
  input: QuoteBeforeMockExecutionInput,
): Promise<QuoteBeforeMockExecutionResult> {
  if (!input || typeof input !== 'object') {
    throw new TypeError('Execution input must be an object');
  }
  if (typeof input.confirmQueuedEstimate !== 'function') {
    throw new TypeError('confirmQueuedEstimate must be a function');
  }
  if (typeof input.readCurrentHead !== 'function') {
    throw new TypeError('readCurrentHead must be a function');
  }
  const executeReview = input.executeReview ?? executeOfflineLargePrReview;
  if (typeof executeReview !== 'function') {
    throw new TypeError('executeReview must be a function');
  }
  const { maxChangedLinesAuto, signal } = input;
  if (!isNonNegativeSafeInteger(maxChangedLinesAuto)) {
    throw new RangeError('maxChangedLinesAuto must be a nonnegative safe integer');
  }
  signal?.throwIfAborted();

  const capturedSnapshot = captureSnapshot(input.snapshot);
  const capturedReview = structuredClone(input.review);
  if (
    !capturedReview ||
    typeof capturedReview !== 'object' ||
    capturedReview.headSha !== capturedSnapshot.headSha
  ) {
    throw new Error('Snapshot head mismatch');
  }
  const capturedDecision = captureDecision(input.decision);
  const runId = input.runId ?? buildRunId(capturedReview);
  const headSha = capturedSnapshot.headSha;

  const rawQuote = calculateSnapshotReviewUnitsV1(capturedSnapshot.files, input.presetDepthFactor);
  const quote: ReviewUnitCalculationV1 = Object.freeze({
    formulaVersion: rawQuote.formulaVersion,
    additions: rawQuote.additions,
    deletions: rawQuote.deletions,
    presetDepthFactor: rawQuote.presetDepthFactor,
    reviewUnits: rawQuote.reviewUnits,
  });
  const changedLines = quote.additions + quote.deletions;
  if (!Number.isSafeInteger(changedLines)) {
    throw new RangeError('Snapshot counts exceed the safe integer range');
  }

  const mode = selectLargePrReviewMode({
    changedLines,
    maxChangedLinesAuto,
    explicitFullReview: capturedDecision?.headSha === headSha && capturedDecision.approved === true,
  });

  const queuedEstimate: QueuedReviewEstimate = {
    runId,
    headSha,
    quote,
    maxChangedLinesAuto,
  };
  const lifecycle = createAggregateCheckLifecycle(input.writer, {
    runId,
    headSha,
    dashboardOrigin: input.dashboardOrigin,
    queuedEstimate,
    ...(input.now === undefined ? {} : { now: input.now }),
  });

  signal?.throwIfAborted();
  const queuedCheck = await lifecycle.queue(signal);

  const baseResult = {
    runId,
    headSha,
    checkRunId: queuedCheck.id,
    detailsUrl: lifecycle.detailsUrl,
    quote,
    changedLines,
    mode,
    queuedCheck,
  };

  if (signal?.aborted) {
    return { status: 'blocked', reason: 'cancelled', ...baseResult };
  }

  const confirmationRequest: QueuedEstimateConfirmationRequest = Object.freeze({
    runId,
    headSha,
    checkRunId: queuedCheck.id,
    detailsUrl: lifecycle.detailsUrl,
    quote,
    maxChangedLinesAuto,
    reviewMode: mode,
  });

  let confirmed: boolean;
  try {
    confirmed = await input.confirmQueuedEstimate(confirmationRequest, signal);
  } catch {
    if (signal?.aborted) {
      return { status: 'blocked', reason: 'cancelled', ...baseResult };
    }
    return { status: 'blocked', reason: 'confirmation_failed', ...baseResult };
  }

  if (signal?.aborted) {
    return { status: 'blocked', reason: 'cancelled', ...baseResult };
  }
  if (confirmed !== true) {
    return { status: 'blocked', reason: 'confirmation_failed', ...baseResult };
  }

  let currentHeadSha: string;
  try {
    currentHeadSha = await input.readCurrentHead(
      Object.freeze({ runId, expectedHeadSha: headSha }),
      signal,
    );
  } catch {
    if (signal?.aborted) {
      return { status: 'blocked', reason: 'cancelled', ...baseResult };
    }
    return { status: 'blocked', reason: 'head_changed', ...baseResult };
  }

  if (signal?.aborted) {
    return { status: 'blocked', reason: 'cancelled', ...baseResult };
  }
  if (typeof currentHeadSha !== 'string' || currentHeadSha !== headSha) {
    return {
      status: 'blocked',
      reason: 'head_changed',
      ...baseResult,
      ...(typeof currentHeadSha === 'string' ? { currentHeadSha } : {}),
    };
  }

  await lifecycle.start(signal);

  if (signal?.aborted) {
    return { status: 'blocked', reason: 'cancelled', ...baseResult };
  }

  const execution = await executeReview(
    capturedSnapshot,
    capturedReview,
    maxChangedLinesAuto,
    capturedDecision,
  );

  return {
    status: 'executed',
    ...baseResult,
    execution,
  };
}
