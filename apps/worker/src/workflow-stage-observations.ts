import { WorkflowDocumentSchema, type WorkflowNode } from '@ctr/core';
import {
  dispatchWorkflowNode,
  type WorkflowNodeDispatchInput,
  type WorkflowNodeDispatchResult,
} from './workflow-node-dispatch.js';

/** Caller-owned identity for one workflow run. It is returned as bounded metadata only. */
export interface WorkflowStageRunIdentity {
  tenantId: string;
  runId: string;
}

/** A single in-memory observation of an actual dispatch execution. */
export interface WorkflowStageObservation {
  run: WorkflowStageRunIdentity;
  workflow: { key: string; version: number; contentDigest: string };
  node: { id: string; type: WorkflowNode['type'] };
  startedAt: number;
  finishedAt: number;
  status: 'succeeded' | 'failed';
}

export interface ObservedWorkflowNodeDispatchResult {
  result: WorkflowNodeDispatchResult;
  observation?: WorkflowStageObservation;
}

const MAX_RUN_IDENTITY_LENGTH = 128;

function readClock(clock: () => number): number {
  const value = clock();
  if (!Number.isFinite(value)) throw new Error('Workflow stage clock must return a finite number');
  return value;
}

/**
 * Dispatch one node and return bounded execution evidence. The run identity and clock
 * are supplied by the caller; this helper does not persist or export observations.
 */
export async function dispatchWorkflowNodeWithObservation(
  input: WorkflowNodeDispatchInput,
  run: WorkflowStageRunIdentity,
  clock: () => number,
): Promise<ObservedWorkflowNodeDispatchResult> {
  if (
    !run ||
    typeof run.tenantId !== 'string' ||
    run.tenantId.length === 0 ||
    run.tenantId.length > MAX_RUN_IDENTITY_LENGTH ||
    typeof run.runId !== 'string' ||
    run.runId.length === 0 ||
    run.runId.length > MAX_RUN_IDENTITY_LENGTH
  ) {
    throw new Error('Workflow stage run identity is required');
  }

  // Pin the validated graph, node ID, digest, and ledger before the clock callback runs.
  const graph = WorkflowDocumentSchema.parse(input.document);
  const nodeId = input.nodeId;
  const contentDigest = input.contentDigest;
  const ledger =
    input.ledger && typeof input.ledger === 'object'
      ? {
          ...input.ledger,
          records: Array.isArray(input.ledger.records)
            ? input.ledger.records.map((record) =>
                record && typeof record === 'object' ? { ...record } : record,
              )
            : input.ledger.records,
        }
      : input.ledger;
  const node = graph.nodes.find((candidate) => candidate.id === nodeId);
  if (!node) throw new Error('Unknown workflow node');
  const snapshot = {
    run: { tenantId: run.tenantId, runId: run.runId },
    workflow: { key: graph.key, version: graph.version, contentDigest },
    node: { id: node.id, type: node.type },
  };

  // Validate the clock before any handler can run, so an invalid clock has no dispatch side effects.
  const startedAt = readClock(clock);
  const result = await dispatchWorkflowNode({
    ...input,
    document: graph,
    contentDigest,
    ledger,
    nodeId,
  });
  if (result.kind !== 'executed') return { result };

  const finishedAt = readClock(clock);
  if (finishedAt < startedAt) throw new Error('Workflow stage clock moved backwards');
  return {
    result,
    observation: {
      ...snapshot,
      startedAt,
      finishedAt,
      status: result.record.status,
    },
  };
}
