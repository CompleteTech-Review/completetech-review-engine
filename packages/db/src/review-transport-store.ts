import { transitionReviewRun } from '@ctr/core';
import type { WorkflowHandoff } from '@ctr/queue';
import type { TenantDatabase } from './tenant-database.js';
import { lockSnapshotPullRequest } from './snapshot-lock.js';

export type ReviewTransportStatus =
  'completed' | 'failed' | 'cancelled' | 'timed_out' | 'terminated';

/** The caller must first verify the pinned Temporal run and its original input. */
export function openReviewTransportStore(
  database: TenantDatabase,
  tenantId: string,
  topology: { namespace: string; orchestratorQueue: string; agentQueue: string },
) {
  const scope = Object.freeze({
    namespace: topology.namespace,
    orchestratorQueue: topology.orchestratorQueue,
    agentQueue: topology.agentQueue,
  });
  return {
    async candidates(after: string | undefined, signal?: AbortSignal): Promise<WorkflowHandoff[]> {
      return database.transaction(
        tenantId,
        async (q) => {
          const rows = await q.query<{
            reference_id: string;
            tenant_id: string;
            run_id: string;
            snapshot_id: string;
            head_sha: string;
            content_hash: string;
            repository: string;
            pull_number: number;
            workflow_id: string;
            namespace: string;
            orchestrator_queue: string;
            agent_queue: string;
            input_digest: string;
            attempted_at: Date;
            temporal_run_id: string;
          }>(
            `SELECT receipt.reference_id,
                  h.tenant_id,h.run_id,h.snapshot_id,h.head_sha,h.content_hash,h.repository,h.pull_number,
                  h.workflow_id,h.namespace,h.orchestrator_queue,h.agent_queue,h.input_digest,
                  h.attempted_at,h.temporal_run_id
           FROM review_workflow_handoffs h
           CROSS JOIN LATERAL (
             SELECT w.reference_id FROM webhook_workflow_receipts w
             WHERE w.tenant_id=h.tenant_id AND w.run_id=h.run_id
             ORDER BY w.reference_id LIMIT 1
           ) receipt
           WHERE h.tenant_id=$1 AND h.state='started' AND ($2::uuid IS NULL OR h.run_id > $2::uuid)
             AND h.namespace=$3 AND h.orchestrator_queue=$4 AND h.agent_queue=$5
             AND NOT EXISTS (SELECT 1 FROM review_transport_outcomes t
                             WHERE t.tenant_id=h.tenant_id AND t.review_run_id=h.run_id)
           ORDER BY h.run_id LIMIT 50`,
            [tenantId, after ?? null, scope.namespace, scope.orchestratorQueue, scope.agentQueue],
          );
          return rows.rows.map((r) => ({
            referenceId: r.reference_id,
            tenantId: r.tenant_id,
            runId: r.run_id,
            snapshotId: r.snapshot_id,
            headSha: r.head_sha,
            contentHash: r.content_hash,
            repository: r.repository,
            pullNumber: r.pull_number,
            workflowId: r.workflow_id,
            namespace: r.namespace,
            orchestratorQueue: r.orchestrator_queue,
            agentQueue: r.agent_queue,
            inputDigest: r.input_digest,
            state: 'started' as const,
            attemptedAt: r.attempted_at.toISOString(),
            temporalRunId: r.temporal_run_id,
          }));
        },
        signal,
      );
    },
    async reconcile(handoff: WorkflowHandoff, status: ReviewTransportStatus, signal?: AbortSignal) {
      if (
        !['completed', 'failed', 'cancelled', 'timed_out', 'terminated'].includes(status) ||
        handoff.tenantId !== tenantId ||
        handoff.namespace !== scope.namespace ||
        handoff.orchestratorQueue !== scope.orchestratorQueue ||
        handoff.agentQueue !== scope.agentQueue ||
        handoff.state !== 'started' ||
        !handoff.temporalRunId
      )
        throw new Error('Invalid review transport outcome');
      return database.transaction(
        tenantId,
        async (q) => {
          const coordinate = await q.query<{ repository_id: string; pull_number: number }>(
            `SELECT r.repository_id,p.github_pr_number AS pull_number FROM review_runs r
           JOIN pull_requests p ON p.id=r.pull_request_id AND p.tenant_id=r.tenant_id
           WHERE r.tenant_id=$1 AND r.id=$2`,
            [tenantId, handoff.runId],
          );
          const key = coordinate.rows[0];
          if (!key) throw new Error('Review transport binding unavailable');
          await lockSnapshotPullRequest(q, tenantId, key.repository_id, key.pull_number);
          const locked = await q.query<{ status: string; decision: string | null }>(
            `SELECT r.status,r.decision FROM review_runs r
           JOIN review_workflow_handoffs h ON h.tenant_id=r.tenant_id AND h.run_id=r.id
           WHERE r.tenant_id=$1 AND r.id=$2 AND h.state='started'
             AND h.workflow_id=$3 AND h.temporal_run_id=$4 AND h.input_digest=$5
             AND h.namespace=$6 AND h.orchestrator_queue=$7 AND h.agent_queue=$8
             AND h.snapshot_id=$9 AND h.head_sha=$10 AND h.content_hash=$11
             AND h.repository=$12 AND h.pull_number=$13
           FOR UPDATE OF r`,
            [
              tenantId,
              handoff.runId,
              handoff.workflowId,
              handoff.temporalRunId,
              handoff.inputDigest,
              handoff.namespace,
              handoff.orchestratorQueue,
              handoff.agentQueue,
              handoff.snapshotId,
              handoff.headSha,
              handoff.contentHash,
              handoff.repository,
              handoff.pullNumber,
            ],
          );
          const run = locked.rows[0];
          if (!run) throw new Error('Review transport binding unavailable');
          const existing = await q.query<{ temporal_run_id: string; transport_status: string }>(
            'SELECT temporal_run_id,transport_status FROM review_transport_outcomes WHERE tenant_id=$1 AND review_run_id=$2',
            [tenantId, handoff.runId],
          );
          if (existing.rows[0]) {
            if (
              existing.rows[0].temporal_run_id !== handoff.temporalRunId ||
              existing.rows[0].transport_status !== status
            )
              throw new Error('Review transport outcome conflict');
            return { replayed: true };
          }
          // A completed transport is not proof of a completed review. Existing terminal
          // rows, whether or not they have a receipt, are never overwritten.
          if (status !== 'completed' && ['admitted', 'queued', 'running'].includes(run.status)) {
            const receipt = await q.query(
              'SELECT 1 FROM review_execution_evidence WHERE tenant_id=$1 AND review_run_id=$2',
              [tenantId, handoff.runId],
            );
            if (receipt.rows.length || run.decision !== null)
              throw new Error('Review transport outcome conflict');
            const terminalStatus = status === 'cancelled' ? 'cancelled' : 'failed';
            const reason =
              status === 'cancelled'
                ? 'execution_cancelled'
                : status === 'timed_out'
                  ? 'execution_timed_out'
                  : 'execution_failed';
            const terminal = transitionReviewRun(
              { status: run.status, decision: null, reason: null },
              { status: terminalStatus, decision: 'incomplete', reason },
            );
            const updated = await q.query(
              `UPDATE review_runs SET status=$1,decision=$2,completed_at=clock_timestamp()
             WHERE tenant_id=$3 AND id=$4 AND status=$5 AND decision IS NULL`,
              [terminal.status, terminal.decision, tenantId, handoff.runId, run.status],
            );
            if (updated.rowCount !== 1) throw new Error('Review transport outcome conflict');
          }
          await q.query(
            `INSERT INTO review_transport_outcomes(tenant_id,review_run_id,temporal_run_id,transport_status)
          VALUES($1,$2,$3,$4)`,
            [tenantId, handoff.runId, handoff.temporalRunId, status],
          );
          return { replayed: false };
        },
        signal,
      );
    },
  };
}
