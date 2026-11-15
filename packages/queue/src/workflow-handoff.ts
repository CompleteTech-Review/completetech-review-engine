import { createHash } from 'node:crypto';

export interface WorkflowAdmissionReceipt {
  readonly tenantId: string;
  readonly runId: string;
  readonly snapshotId: string;
  readonly headSha: string;
  readonly contentHash: string;
  readonly repository: string;
  readonly pullNumber: number;
}
export interface WorkflowTopology {
  readonly namespace: string;
  readonly orchestratorQueue: string;
  readonly agentQueue: string;
}
export interface WorkflowHandoff extends WorkflowAdmissionReceipt, WorkflowTopology {
  readonly referenceId: string;
  readonly workflowId: string;
  readonly inputDigest: string;
  readonly state: 'prepared' | 'starting' | 'started' | 'cancelled';
  readonly attemptedAt?: string;
  readonly temporalRunId?: string;
  readonly cancelledAt?: string;
}
export function workflowHandoffInput(value: WorkflowAdmissionReceipt & WorkflowTopology) {
  return Object.freeze({
    contractVersion: 'queued-mock-v1' as const,
    tenantId: value.tenantId,
    repository: value.repository,
    pullRequestNumber: value.pullNumber,
    headSha: value.headSha,
    persistedRunId: value.runId,
    snapshotId: value.snapshotId,
    contentHash: value.contentHash,
    agentTaskQueue: value.agentQueue,
  });
}
export type WorkflowHandoffInput = ReturnType<typeof workflowHandoffInput>;

export function workflowHandoffDigest(value: WorkflowHandoffInput): string {
  const ordered: WorkflowHandoffInput = {
    contractVersion: value.contractVersion,
    tenantId: value.tenantId,
    repository: value.repository,
    pullRequestNumber: value.pullRequestNumber,
    headSha: value.headSha,
    persistedRunId: value.persistedRunId,
    snapshotId: value.snapshotId,
    contentHash: value.contentHash,
    agentTaskQueue: value.agentTaskQueue,
  };
  return createHash('sha256').update(JSON.stringify(ordered)).digest('hex');
}
