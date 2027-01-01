import { ApplicationFailure, proxyActivities } from '@temporalio/workflow';
import type { ReviewWorkflowResult } from './types.js';

export interface PublisherReferenceInput {
  readonly persistedRunId: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly headSha: string;
  readonly agentTaskQueue: string;
  readonly publisherTaskQueue: string;
}

export interface PublisherReferenceResult {
  readonly review: ReviewWorkflowResult;
  readonly publication: 'published' | 'skipped_review_incomplete' | 'failed';
}

/** Local rehearsal only: references and bounded receipts are the only history payloads. */
export async function publisherReferenceWorkflow(
  input: PublisherReferenceInput,
): Promise<PublisherReferenceResult> {
  const referenceKeys = [
    'persistedRunId',
    'repository',
    'pullRequestNumber',
    'headSha',
    'agentTaskQueue',
    'publisherTaskQueue',
  ];
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).length !== referenceKeys.length ||
    Object.keys(input).some((key) => !referenceKeys.includes(key)) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(input.persistedRunId) ||
    !/^[0-9a-f]{40}$/.test(input.headSha) ||
    !Number.isSafeInteger(input.pullRequestNumber) ||
    input.pullRequestNumber < 1 ||
    !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(input.repository) ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(input.agentTaskQueue) ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(input.publisherTaskQueue) ||
    input.agentTaskQueue === input.publisherTaskQueue
  )
    throw ApplicationFailure.nonRetryable(
      'Invalid publisher rehearsal references',
      'InvalidPublisherReferences',
    );

  const reviewActivities = proxyActivities<{
    completePublisherReferenceReview(input: PublisherReferenceInput): Promise<ReviewWorkflowResult>;
  }>({
    taskQueue: input.agentTaskQueue,
    startToCloseTimeout: '1 minute',
    retry: { maximumAttempts: 1 },
  });
  const review = await reviewActivities.completePublisherReferenceReview(input);
  if (review.status !== 'completed' || review.headSha !== input.headSha) {
    return { review, publication: 'skipped_review_incomplete' };
  }
  const publisherActivities = proxyActivities<{
    publishPublisherReference(
      input: PublisherReferenceInput,
    ): Promise<{ readonly published: true }>;
  }>({
    taskQueue: input.publisherTaskQueue,
    startToCloseTimeout: '1 minute',
    retry: { maximumAttempts: 1 },
  });
  try {
    await publisherActivities.publishPublisherReference(input);
    return { review, publication: 'published' };
  } catch {
    return { review, publication: 'failed' };
  }
}
