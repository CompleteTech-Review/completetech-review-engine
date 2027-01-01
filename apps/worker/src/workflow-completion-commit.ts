import {
  replayWorkflowGraph,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
} from '@ctr/core';
import type { PinnedWorkflowSelection } from '@ctr/db';
import type { PinnedNodeCompletionSnapshot } from './resume-pinned-node.js';
import type { WorkflowNodeDispatchResult } from './workflow-node-dispatch.js';

export interface WorkflowCompletionCommitInput {
  selection: PinnedWorkflowSelection;
  runId: string;
  document: WorkflowDocument;
  contentDigest: string;
  snapshot: PinnedNodeCompletionSnapshot;
  result: WorkflowNodeDispatchResult;
  copyOutput: (value: unknown) => unknown;
  port: WorkflowCompletionCommitPort;
}

export interface WorkflowCompletionCommitRequest {
  tenantId: string;
  runId: string;
  versionId: string;
  /** The exact predecessor revision used by dispatch; the port must compare atomically. */
  expectedLedger: WorkflowCompletionLedger;
  ledger: WorkflowCompletionLedger;
  outputs: Readonly<Record<string, unknown>>;
}

export interface WorkflowCompletionCommitPort {
  compareAndCommit(
    request: WorkflowCompletionCommitRequest,
  ): Promise<'committed' | 'conflict' | 'acknowledgement_unknown'>;
}

export type WorkflowCompletionCommitResult =
  | {
      kind: 'committed';
      ledger: WorkflowCompletionLedger;
      outputs: Readonly<Record<string, unknown>>;
    }
  | { kind: 'conflict' }
  | { kind: 'acknowledgement_unknown' }
  | { kind: 'not_committed'; reason: 'unavailable' | 'already_completed' };

/** Atomically checkpoint one dispatch result against the snapshot revision it used. */
export async function commitWorkflowNodeCompletion(
  input: WorkflowCompletionCommitInput,
): Promise<WorkflowCompletionCommitResult> {
  const { selection, runId, snapshot, result } = input;
  if (typeof runId !== 'string' || runId.length === 0 || runId.trim() !== runId) {
    throw new Error('Invalid run id');
  }
  if (
    typeof selection.tenantId !== 'string' ||
    selection.tenantId.length === 0 ||
    selection.tenantId.trim() !== selection.tenantId ||
    typeof selection.versionId !== 'string' ||
    selection.versionId.length === 0 ||
    selection.versionId.trim() !== selection.versionId
  )
    throw new Error('Invalid pinned workflow selection');
  if (
    !snapshot?.ledger ||
    !snapshot.ledger.ledger ||
    !snapshot.outputs ||
    !snapshot.outputs.values ||
    typeof snapshot.outputs.values !== 'object' ||
    Array.isArray(snapshot.outputs.values)
  ) {
    throw new Error('Invalid completion snapshot');
  }
  if (
    snapshot.ledger.tenantId !== selection.tenantId ||
    snapshot.outputs.tenantId !== selection.tenantId ||
    snapshot.ledger.runId !== runId ||
    snapshot.outputs.runId !== runId ||
    snapshot.ledger.versionId !== selection.versionId ||
    snapshot.outputs.versionId !== selection.versionId
  )
    throw new Error('Completion snapshot binding mismatch');

  const document = WorkflowDocumentSchema.parse(input.document);
  const predecessor = snapshot.ledger.ledger;
  if (
    selection.templateKey !== document.key ||
    selection.expectedDigest !== input.contentDigest ||
    predecessor.key !== document.key ||
    predecessor.version !== document.version ||
    predecessor.contentDigest !== input.contentDigest ||
    !/^[0-9a-f]{64}$/.test(input.contentDigest)
  )
    throw new Error('Completion ledger does not match pinned workflow');

  const replay = replayWorkflowGraph(document, input.contentDigest, predecessor);
  if (result.kind === 'unavailable') return { kind: 'not_committed', reason: 'unavailable' };
  if (result.kind === 'already_completed')
    return { kind: 'not_committed', reason: 'already_completed' };
  const resultNodeId = result.record.nodeId;
  const resultOutcome = result.outcome;
  const recordStatus = result.record.status;
  if (
    (resultOutcome === 'succeeded' && recordStatus !== 'succeeded') ||
    (resultOutcome === 'handler_failed' && recordStatus !== 'failed')
  ) {
    throw new Error('Completion result record does not match its outcome');
  }
  if (!replay.ready.includes(resultNodeId))
    throw new Error('Completion result is stale or not ready');

  const ledger: WorkflowCompletionLedger = {
    key: predecessor.key,
    version: predecessor.version,
    contentDigest: predecessor.contentDigest,
    records: [
      ...predecessor.records.map((record) => ({ ...record })),
      { nodeId: resultNodeId, status: recordStatus },
    ],
  };
  replayWorkflowGraph(document, input.contentDigest, ledger);

  const outputs: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(snapshot.outputs.values)) {
    outputs[key] = input.copyOutput(snapshot.outputs.values[key]);
  }
  if (resultOutcome === 'succeeded') {
    outputs[resultNodeId] = input.copyOutput(result.output);
  } else delete outputs[resultNodeId];

  const committedLedger: WorkflowCompletionLedger = {
    key: ledger.key,
    version: ledger.version,
    contentDigest: ledger.contentDigest,
    records: ledger.records.map((record) => ({ ...record })),
  };
  const committedOutputs: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(outputs)) {
    committedOutputs[key] = input.copyOutput(outputs[key]);
  }
  const portLedger: WorkflowCompletionLedger = {
    key: ledger.key,
    version: ledger.version,
    contentDigest: ledger.contentDigest,
    records: ledger.records.map((record) => ({ ...record })),
  };
  const portOutputs: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(outputs)) {
    portOutputs[key] = input.copyOutput(outputs[key]);
  }

  let acknowledgment: 'committed' | 'conflict' | 'acknowledgement_unknown';
  try {
    acknowledgment = await input.port.compareAndCommit({
      tenantId: selection.tenantId,
      runId,
      versionId: selection.versionId,
      expectedLedger: {
        ...predecessor,
        records: predecessor.records.map((record) => ({ ...record })),
      },
      ledger: portLedger,
      outputs: portOutputs,
    });
  } catch {
    return { kind: 'acknowledgement_unknown' };
  }
  if (acknowledgment !== 'committed') return { kind: acknowledgment };
  return { kind: 'committed', ledger: committedLedger, outputs: committedOutputs };
}
