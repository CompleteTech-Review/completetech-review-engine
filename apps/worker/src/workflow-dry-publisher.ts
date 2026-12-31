import { parsePublicationOutputs, type DryRunPayload, type MockPublishedReview } from '@ctr/review';
import type { WorkflowNodeHandlers } from './workflow-node-dispatch.js';

const SHA_PATTERN = /^[0-9a-f]{40}$/;
const REVIEW_KEYS = ['event', 'commit_id', 'body', 'comments'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const actualKeys = Object.keys(record);
  return actualKeys.length === keys.length && keys.every((key) => Object.hasOwn(record, key));
}

function matchesComment(
  actual: unknown,
  expected: DryRunPayload['review']['comments'][number],
): boolean {
  if (!isRecord(actual)) return false;
  const expectedRecord = expected as unknown as Record<string, unknown>;
  const expectedKeys = Object.keys(expectedRecord);
  if (!hasExactKeys(actual, expectedKeys)) return false;
  return expectedKeys.every((key) => Object.is(actual[key], expectedRecord[key]));
}

function matchesReview(actual: unknown, expected: DryRunPayload['review']): boolean {
  if (!isRecord(actual) || !hasExactKeys(actual, REVIEW_KEYS)) return false;
  if (
    actual.event !== expected.event ||
    actual.commit_id !== expected.commit_id ||
    typeof actual.body !== 'string' ||
    actual.body !== expected.body ||
    !Array.isArray(actual.comments) ||
    actual.comments.length !== expected.comments.length
  ) {
    return false;
  }
  const actualComments = actual.comments as unknown[];
  return expected.comments.every((comment, index) => {
    if (!Object.hasOwn(actualComments, index)) return false;
    return matchesComment(actualComments[index], comment);
  });
}

/** Minimal local-only publisher interface satisfied by MockReviewPublisher. */
export interface LocalReviewPublisher {
  publish(payload: DryRunPayload): MockPublishedReview;
}

export interface WorkflowDryPublisherOptions {
  /** Exact direct predecessor node ID whose output supplies the dry-run payload. */
  readonly sourceNodeId: string;
  /** Independently supplied expected repository name (owner/repo). */
  readonly repository: string;
  /** Independently supplied expected pull request number. */
  readonly pullRequestNumber: number;
  /** Independently supplied expected 40-character lowercase hex commit SHA. */
  readonly reviewedSha: string;
  /** Local MockReviewPublisher or an injected equivalent. */
  readonly publisher: LocalReviewPublisher;
}

/** Bounded receipt metadata recorded in the workflow ledger without review text. */
export interface WorkflowDryPublisherReceipt {
  readonly kind: 'mock_dry_run_published';
  readonly channel: 'github';
  readonly mode: 'dry_run';
  readonly runId: string;
  readonly reviewKey: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly reviewedSha: string;
  readonly reviewEvent: 'COMMENT';
  readonly reviewEventPolicy: 'comment_only';
  readonly checkName: string;
  readonly checkConclusion: string;
  readonly commentCount: number;
  readonly dryRun: true;
}

/**
 * Create a WorkflowNodeHandlers['publisher'] implementation for dry_run mode only.
 * Rejects live mode, missing/undesignated predecessors, malformed payloads,
 * non-COMMENT policies, and identity mismatches before writing to the local adapter.
 */
export function createWorkflowDryPublisherHandler(
  options: WorkflowDryPublisherOptions,
): NonNullable<WorkflowNodeHandlers['publisher']> {
  return ({ node, dependencies }): WorkflowDryPublisherReceipt => {
    if (node.type !== 'publisher' || node.config.channel !== 'github') {
      throw new Error('Expected a GitHub publisher node');
    }
    if (node.config.mode !== 'dry_run') {
      throw new Error('Live publisher mode is not supported');
    }
    if (
      typeof options.sourceNodeId !== 'string' ||
      options.sourceNodeId.trim().length === 0 ||
      typeof options.repository !== 'string' ||
      options.repository.trim().length === 0 ||
      !Number.isSafeInteger(options.pullRequestNumber) ||
      options.pullRequestNumber <= 0 ||
      typeof options.reviewedSha !== 'string' ||
      !SHA_PATTERN.test(options.reviewedSha) ||
      typeof options.publisher !== 'object' ||
      options.publisher === null ||
      typeof options.publisher.publish !== 'function'
    ) {
      throw new Error('Invalid dry-run publisher options');
    }
    if (!node.dependsOn.includes(options.sourceNodeId)) {
      throw new Error('Source node is not a direct predecessor');
    }
    if (!Object.hasOwn(dependencies, options.sourceNodeId)) {
      throw new Error('Missing designated predecessor output');
    }

    const parsed = parsePublicationOutputs(dependencies[options.sourceNodeId]);
    if (parsed.review.event !== 'COMMENT' || parsed.reviewEventPolicy !== 'comment_only') {
      throw new Error('Dry-run publication requires COMMENT under the comment-only policy');
    }
    // Check review commit and aggregate check head together against the reviewed SHA.
    if (
      parsed.headSha !== options.reviewedSha ||
      parsed.summary.headSha !== options.reviewedSha ||
      parsed.review.commit_id !== options.reviewedSha ||
      parsed.check.head_sha !== options.reviewedSha
    ) {
      throw new Error('Publication commit SHA does not match reviewed SHA');
    }
    // Match the repository normalization used by buildRunId and MockReviewPublisher.
    if (parsed.repository.toLowerCase() !== options.repository.toLowerCase()) {
      throw new Error('Publication repository does not match expected repository');
    }
    if (parsed.pullRequestNumber !== options.pullRequestNumber) {
      throw new Error('Publication pull request number does not match expected pull request');
    }

    const expectedReview = JSON.parse(JSON.stringify(parsed.review)) as DryRunPayload['review'];
    const expectedReviewKey = parsed.summary.reviewKey;
    const expectedRunId = parsed.runId;
    const expectedRepository = parsed.repository;
    const expectedPullRequestNumber = parsed.pullRequestNumber;
    const expectedCheckName = parsed.check.name;
    const expectedCheckConclusion = parsed.check.conclusion;
    const sanitized = JSON.parse(JSON.stringify(parsed)) as DryRunPayload;
    const published = options.publisher.publish(sanitized);
    if (
      !isRecord(published) ||
      published.reviewKey !== expectedReviewKey ||
      typeof published.repository !== 'string' ||
      published.repository.toLowerCase() !== options.repository.toLowerCase() ||
      published.pullRequestNumber !== options.pullRequestNumber
    ) {
      throw new Error('Published mock receipt does not match expected identity');
    }
    if (!matchesReview(published.review, expectedReview)) {
      throw new Error('Published mock receipt does not match submitted review content');
    }

    return {
      kind: 'mock_dry_run_published',
      channel: 'github',
      mode: 'dry_run',
      runId: expectedRunId,
      reviewKey: expectedReviewKey,
      repository: expectedRepository,
      pullRequestNumber: expectedPullRequestNumber,
      reviewedSha: options.reviewedSha,
      reviewEvent: 'COMMENT',
      reviewEventPolicy: 'comment_only',
      checkName: expectedCheckName,
      checkConclusion: expectedCheckConclusion,
      commentCount: expectedReview.comments.length,
      dryRun: true,
    };
  };
}
