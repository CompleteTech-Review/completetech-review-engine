import { Context } from '@temporalio/activity';
import { ApplicationFailure, CancelledFailure } from '@temporalio/common';
import type { TenantDatabase } from '@ctr/db';
import { workflowHandoffDigest, type WorkflowHandoffInput } from '@ctr/queue';
import { prepareReview } from './activities.js';
import { createMockReviewExecutor, type MockWorkerConfiguration } from './mock-execution.js';
import type { PreparedReview, ReviewWorkflowResult } from './types.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;

class InvalidReviewReferences extends Error {}

function rejected(): never {
  throw new InvalidReviewReferences();
}

function referenceInput(value: WorkflowHandoffInput, tenantId: string): WorkflowHandoffInput {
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
    value.tenantId !== tenantId ||
    !UUID.test(value.persistedRunId) ||
    !UUID.test(value.snapshotId) ||
    !SHA.test(value.headSha) ||
    !DIGEST.test(value.contentHash) ||
    !REPOSITORY.test(value.repository) ||
    !Number.isSafeInteger(value.pullRequestNumber) ||
    value.pullRequestNumber < 1 ||
    typeof value.agentTaskQueue !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value.agentTaskQueue)
  )
    return rejected();
  return Object.freeze({
    contractVersion: value.contractVersion,
    tenantId,
    repository: value.repository,
    pullRequestNumber: value.pullRequestNumber,
    headSha: value.headSha,
    persistedRunId: value.persistedRunId,
    snapshotId: value.snapshotId,
    contentHash: value.contentHash,
    agentTaskQueue: value.agentTaskQueue,
  });
}

function safeResult(result: ReviewWorkflowResult, prepared: PreparedReview): ReviewWorkflowResult {
  if (
    !prepared.persisted ||
    result.reviewId !== prepared.reviewId ||
    result.headSha !== prepared.headSha ||
    result.persistedRunId !== prepared.persisted.runId ||
    !['completed', 'failed', 'cancelled', 'timed_out', 'incomplete'].includes(result.status) ||
    (result.status === 'incomplete' && result.reason !== 'execution_incomplete') ||
    !['blocking', 'non_blocking', 'incomplete'].includes(result.decision ?? '') ||
    typeof result.evidenceDigest !== 'string' ||
    !DIGEST.test(result.evidenceDigest) ||
    typeof result.replayed !== 'boolean' ||
    (result.status !== 'completed' && result.decision !== 'incomplete')
  )
    throw ApplicationFailure.retryable('Review evidence unavailable', 'ReviewEvidenceUnavailable');
  return {
    reviewId: result.reviewId,
    headSha: result.headSha,
    persistedRunId: result.persistedRunId,
    status: result.status,
    decision: result.decision!,
    evidenceDigest: result.evidenceDigest,
    replayed: result.replayed,
    ...(result.status === 'completed' ? {} : { reason: `execution_${result.status}` }),
  };
}

/** Sanitizes failures and returns only reference/status metadata to Temporal history. */
export function createReferenceActivities(
  configuration: MockWorkerConfiguration,
  database: TenantDatabase,
  topology: {
    readonly namespace: string;
    readonly orchestratorQueue: string;
    readonly agentQueue: string;
  },
  current: () => Pick<Context, 'heartbeat' | 'cancellationSignal'> = () => Context.current(),
) {
  const tenantId = configuration.tenantId;
  const namespace = topology.namespace;
  const orchestratorQueue = topology.orchestratorQueue;
  const agentQueue = topology.agentQueue;
  const executor = createMockReviewExecutor(configuration, database);
  return {
    async completeReferenceReview(supplied: WorkflowHandoffInput): Promise<ReviewWorkflowResult> {
      const context = current();
      const heartbeatFailed = new AbortController();
      const active = AbortSignal.any([context.cancellationSignal, heartbeatFailed.signal]);
      const heartbeat = () => {
        try {
          context.heartbeat();
        } catch {
          heartbeatFailed.abort();
        }
      };
      heartbeat();
      const timer = setInterval(heartbeat, 500);
      timer.unref();
      const check = () => {
        if (active.aborted) throw new Error('Reference activity stopped');
      };
      try {
        check();
        const input = referenceInput(supplied, tenantId);
        if (input.agentTaskQueue !== agentQueue) return rejected();
        // The queue handoff and admitted snapshot are immutable. Bind the actual
        // activity to all references before loading full text inside the executor;
        // no source bytes or capture documents enter workflow history.
        const verified = await database.transaction(
          tenantId,
          async (queries) => {
            const result = await queries.query<{ verified: boolean }>(
              `SELECT true AS verified FROM review_workflow_handoffs h
             JOIN review_runs r ON r.id=h.run_id AND r.tenant_id=h.tenant_id
             JOIN commit_snapshots s ON s.id=r.commit_snapshot_id AND s.tenant_id=r.tenant_id
             JOIN repositories repo ON repo.id=r.repository_id AND repo.tenant_id=r.tenant_id
             JOIN pull_requests p ON p.id=r.pull_request_id AND p.tenant_id=r.tenant_id
             WHERE h.tenant_id=$1 AND h.run_id=$2 AND h.snapshot_id=$3 AND h.head_sha=$4
               AND h.content_hash=$5 AND h.repository=$6 AND h.pull_number=$7
               AND h.namespace=$8 AND h.orchestrator_queue=$9 AND h.agent_queue=$10
               AND h.input_digest=$11 AND h.state IN ('starting','started') AND h.attempted_at IS NOT NULL
               AND r.commit_snapshot_id=h.snapshot_id AND r.head_sha=h.head_sha
               AND s.capture_content_hash=h.content_hash AND s.capture_document IS NOT NULL
               AND repo.full_name=h.repository AND p.github_pr_number=h.pull_number`,
              [
                tenantId,
                input.persistedRunId,
                input.snapshotId,
                input.headSha,
                input.contentHash,
                input.repository,
                input.pullRequestNumber,
                namespace,
                orchestratorQueue,
                agentQueue,
                workflowHandoffDigest(input),
              ],
            );
            return result.rows.length === 1 && result.rows[0]?.verified === true;
          },
          active,
        );
        check();
        if (!verified) return rejected();
        const prepared = await prepareReview({
          tenantId,
          persistedRunId: input.persistedRunId,
          repository: input.repository,
          pullRequestNumber: input.pullRequestNumber,
          headSha: input.headSha,
        });
        check();
        const result = await executor.execute(prepared, active);
        check();
        return safeResult(result, prepared);
      } catch (error) {
        if (context.cancellationSignal.aborted)
          throw new CancelledFailure('Reference review cancelled');
        if (error instanceof InvalidReviewReferences)
          throw ApplicationFailure.nonRetryable(
            'Invalid review references',
            'InvalidReviewReferences',
          );
        throw ApplicationFailure.retryable('Review execution unavailable', 'ReviewUnavailable');
      } finally {
        clearInterval(timer);
      }
    },
  };
}
