import type { WorkflowCompletionLedger } from '@ctr/core';
import { readPinnedWorkflow, type PinnedWorkflowSelection, type TenantDatabase } from '@ctr/db';
import {
  dispatchWorkflowNode,
  type WorkflowNodeDispatchInput,
  type WorkflowNodeDispatchResult,
  type WorkflowNodeHandlers,
  type WorkflowRouter,
} from './workflow-node-dispatch.js';

export interface PinnedNodeLedgerSnapshot {
  /** Authorized tenant that owns the saved completion ledger. */
  tenantId: string;
  /** Run identifier that owns the saved completion ledger. */
  runId: string;
  /** Pinned workflow version ID that owns the saved completion ledger. */
  versionId: string;
  ledger: WorkflowCompletionLedger;
}

export interface PinnedNodeOutputSnapshot {
  /** Authorized tenant that owns the saved node outputs. */
  tenantId: string;
  /** Run identifier that owns the saved node outputs. */
  runId: string;
  /** Pinned workflow version ID that owns the saved node outputs. */
  versionId: string;
  values: Readonly<Record<string, unknown>>;
}

export interface PinnedNodeCompletionSnapshot {
  ledger: PinnedNodeLedgerSnapshot;
  outputs: PinnedNodeOutputSnapshot;
}

export interface ResumePinnedWorkflowNodeInput {
  database: TenantDatabase;
  /** Authorized pinned workflow selection established when the run started. */
  selection: PinnedWorkflowSelection;
  /** Run identifier bound to the supplied ledger and output snapshots. */
  runId: string;
  snapshot: PinnedNodeCompletionSnapshot;
  nodeId: string;
  /** An assertion from the trusted admission boundary, not proof of admission. */
  event: WorkflowNodeDispatchInput['event'];
  /**
   * Return an independent deep copy or throw. Reject shared buffers and their views
   * or copy their bytes into independent storage. structuredClone alone shares those bytes.
   */
  copyOutput: WorkflowNodeDispatchInput['copyOutput'];
  router?: WorkflowRouter;
  handlers?: WorkflowNodeHandlers;
}

/**
 * Resume one workflow node from an authorized pinned selection and a completion snapshot.
 *
 * Callers must authorize the tenant and event, serialize dispatch per run/node,
 * and atomically persist the returned terminal record and output together with
 * the same tenant, run and version bindings.
 */
export async function resumePinnedWorkflowNode(
  input: ResumePinnedWorkflowNodeInput,
): Promise<WorkflowNodeDispatchResult> {
  const { selection, runId, snapshot } = input;
  if (typeof runId !== 'string' || runId.length === 0 || runId.trim() !== runId) {
    throw new Error('Invalid run id');
  }
  if (
    !snapshot ||
    !snapshot.ledger ||
    !snapshot.outputs ||
    snapshot.outputs.values === null ||
    typeof snapshot.outputs.values !== 'object'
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
  ) {
    throw new Error('Completion snapshot binding mismatch');
  }

  const pinned = await readPinnedWorkflow(input.database, selection);
  if (
    pinned.versionId !== selection.versionId ||
    pinned.contentDigest !== selection.expectedDigest ||
    pinned.document.key !== selection.templateKey
  ) {
    throw new Error('Pinned workflow selection mismatch');
  }
  const ledger = snapshot.ledger.ledger;
  if (
    ledger.key !== pinned.document.key ||
    ledger.version !== pinned.document.version ||
    ledger.contentDigest !== pinned.contentDigest
  ) {
    throw new Error('Completion ledger does not match pinned workflow');
  }

  return dispatchWorkflowNode({
    document: pinned.document,
    contentDigest: pinned.contentDigest,
    ledger,
    nodeId: input.nodeId,
    event: input.event,
    outputs: snapshot.outputs.values,
    copyOutput: input.copyOutput,
    ...(input.router !== undefined ? { router: input.router } : {}),
    ...(input.handlers !== undefined ? { handlers: input.handlers } : {}),
  });
}
