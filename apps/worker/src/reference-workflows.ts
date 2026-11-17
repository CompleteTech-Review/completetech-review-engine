import { ApplicationFailure, proxyActivities } from '@temporalio/workflow';
import type { WorkflowHandoffInput } from '@ctr/queue';
import type { ReviewWorkflowResult } from './types.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** Workflow history receives only these bounded references, never captured source. */
function referenceInput(value: WorkflowHandoffInput): WorkflowHandoffInput {
  const keys = [
    'contractVersion',
    'tenantId',
    'repository',
    'pullRequestNumber',
    'headSha',
    'persistedRunId',
    'snapshotId',
    'contentHash',
    'agentTaskQueue',
  ];
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    Object.keys(value).some((key) => !keys.includes(key)) ||
    value.contractVersion !== 'queued-mock-v1' ||
    !UUID.test(value.tenantId) ||
    !UUID.test(value.persistedRunId) ||
    !UUID.test(value.snapshotId) ||
    !SHA.test(value.headSha) ||
    !DIGEST.test(value.contentHash) ||
    !REPOSITORY.test(value.repository) ||
    !Number.isSafeInteger(value.pullRequestNumber) ||
    value.pullRequestNumber < 1 ||
    !LABEL.test(value.agentTaskQueue)
  )
    throw ApplicationFailure.nonRetryable('Invalid review references', 'InvalidReviewReferences');
  return Object.freeze({
    contractVersion: value.contractVersion,
    tenantId: value.tenantId,
    repository: value.repository,
    pullRequestNumber: value.pullRequestNumber,
    headSha: value.headSha,
    persistedRunId: value.persistedRunId,
    snapshotId: value.snapshotId,
    contentHash: value.contentHash,
    agentTaskQueue: value.agentTaskQueue,
  });
}

/** Fixed local-reference contract, not the future general DAG interpreter. */
export async function queuedReviewWorkflowV1(
  supplied: WorkflowHandoffInput,
): Promise<ReviewWorkflowResult> {
  const input = referenceInput(supplied);
  const activities = proxyActivities<{
    completeReferenceReview(input: WorkflowHandoffInput): Promise<ReviewWorkflowResult>;
  }>({
    taskQueue: input.agentTaskQueue,
    startToCloseTimeout: '1 minute',
    heartbeatTimeout: '5 seconds',
    retry: { maximumAttempts: 3 },
  });
  return activities.completeReferenceReview(input);
}
