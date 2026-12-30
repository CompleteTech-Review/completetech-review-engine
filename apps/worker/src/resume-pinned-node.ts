import type { WorkflowCompletionLedger } from '@ctr/core';
import { readPinnedWorkflow, type PinnedWorkflowSelection, type TenantDatabase } from '@ctr/db';
import {
  dispatchWorkflowNode,
  type WorkflowNodeDispatchInput,
  type WorkflowNodeDispatchResult,
  type WorkflowNodeHandlers,
  type WorkflowRouter,
} from './workflow-node-dispatch.js';
import {
  dispatchWorkflowNodeWithObservation,
  type ObservedWorkflowNodeDispatchResult,
} from './workflow-stage-observations.js';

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
  const prepared = await resumePinnedWorkflowNodeInternal(input);
  return dispatchWorkflowNode(prepared.dispatchInput);
}

/** Resume a pinned node and return bounded metadata when dispatch actually executes it. */
export async function resumePinnedWorkflowNodeWithObservation(
  input: ResumePinnedWorkflowNodeInput,
  clock: () => number,
): Promise<ObservedWorkflowNodeDispatchResult> {
  const prepared = await resumePinnedWorkflowNodeInternal(input);
  return dispatchWorkflowNodeWithObservation(
    prepared.dispatchInput,
    { tenantId: prepared.selection.tenantId, runId: prepared.runId },
    clock,
  );
}

async function resumePinnedWorkflowNodeInternal(input: ResumePinnedWorkflowNodeInput): Promise<{
  dispatchInput: WorkflowNodeDispatchInput;
  selection: PinnedWorkflowSelection;
  runId: string;
}> {
  const selection = {
    tenantId: input.selection.tenantId,
    versionId: input.selection.versionId,
    templateKey: input.selection.templateKey,
    expectedDigest: input.selection.expectedDigest,
  };
  const runId = input.runId;
  const snapshotInput = input.snapshot;
  const snapshot = {
    ledger: {
      tenantId: snapshotInput?.ledger?.tenantId,
      runId: snapshotInput?.ledger?.runId,
      versionId: snapshotInput?.ledger?.versionId,
      ledger: snapshotInput?.ledger?.ledger
        ? {
            key: snapshotInput.ledger.ledger.key,
            version: snapshotInput.ledger.ledger.version,
            contentDigest: snapshotInput.ledger.ledger.contentDigest,
            records: snapshotInput.ledger.ledger.records?.map((record) => ({
              nodeId: record.nodeId,
              status: record.status,
            })),
          }
        : undefined,
    },
    outputs: {
      tenantId: snapshotInput?.outputs?.tenantId,
      runId: snapshotInput?.outputs?.runId,
      versionId: snapshotInput?.outputs?.versionId,
      values: snapshotInput?.outputs?.values,
    },
  } as PinnedNodeCompletionSnapshot;
  const outputValues = snapshot.outputs.values;
  const outputEntries =
    outputValues && typeof outputValues === 'object'
      ? Object.keys(outputValues).map((key) => [key, outputValues[key]] as const)
      : [];
  const nodeId = input.nodeId;
  const event = input.event
    ? { type: input.event.type, admitted: input.event.admitted }
    : input.event;
  const copyOutput = input.copyOutput;
  const router = input.router;
  const handlers = input.handlers;
  if (typeof runId !== 'string' || runId.length === 0 || runId.trim() !== runId) {
    throw new Error('Invalid run id');
  }
  if (
    !snapshot ||
    !snapshot.ledger ||
    !snapshot.ledger.ledger ||
    !Array.isArray(snapshot.ledger.ledger.records) ||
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
  const currentValues = snapshotInput.outputs.values;
  const outputDrifted =
    currentValues !== outputValues ||
    (currentValues &&
      typeof currentValues === 'object' &&
      (Object.keys(currentValues).length !== outputEntries.length ||
        outputEntries.some(
          ([key, value]) => !Object.hasOwn(currentValues, key) || currentValues[key] !== value,
        )));
  const currentLedger = snapshotInput.ledger.ledger;
  const ledgerDrifted =
    !currentLedger ||
    currentLedger.key !== snapshot.ledger.ledger?.key ||
    currentLedger.version !== snapshot.ledger.ledger?.version ||
    currentLedger.contentDigest !== snapshot.ledger.ledger?.contentDigest ||
    currentLedger.records.length !== snapshot.ledger.ledger?.records?.length ||
    currentLedger.records.some(
      (record, index) =>
        record.nodeId !== snapshot.ledger.ledger?.records?.[index]?.nodeId ||
        record.status !== snapshot.ledger.ledger?.records?.[index]?.status,
    );
  if (
    input.selection.tenantId !== selection.tenantId ||
    input.selection.versionId !== selection.versionId ||
    input.selection.templateKey !== selection.templateKey ||
    input.selection.expectedDigest !== selection.expectedDigest ||
    input.runId !== runId ||
    input.nodeId !== nodeId ||
    input.event?.type !== event?.type ||
    input.event?.admitted !== event?.admitted ||
    snapshotInput.ledger.tenantId !== snapshot.ledger.tenantId ||
    snapshotInput.ledger.runId !== snapshot.ledger.runId ||
    snapshotInput.ledger.versionId !== snapshot.ledger.versionId ||
    snapshotInput.outputs.tenantId !== snapshot.outputs.tenantId ||
    snapshotInput.outputs.runId !== snapshot.outputs.runId ||
    snapshotInput.outputs.versionId !== snapshot.outputs.versionId ||
    outputDrifted ||
    ledgerDrifted
  ) {
    throw new Error('Resume inputs changed during pinned workflow lookup');
  }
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

  return {
    selection,
    runId,
    dispatchInput: {
      document: pinned.document,
      contentDigest: pinned.contentDigest,
      ledger,
      nodeId,
      event,
      outputs: Object.fromEntries(outputEntries),
      copyOutput,
      ...(router !== undefined ? { router } : {}),
      ...(handlers !== undefined ? { handlers } : {}),
    },
  };
}
