import {
  replayWorkflowGraph,
  WorkflowDocumentSchema,
  type WorkflowDocument,
  type WorkflowGraphReplay,
} from '@ctr/core';
import type { PinnedWorkflowSelection } from '@ctr/db';
import type { PinnedNodeCompletionSnapshot } from './resume-pinned-node.js';
import {
  commitWorkflowNodeCompletion,
  type WorkflowCompletionCommitPort,
} from './workflow-completion-commit.js';
import {
  dispatchWorkflowNode,
  type WorkflowFinishInput,
  type WorkflowNodeHandlers,
  type WorkflowRouter,
} from './workflow-node-dispatch.js';

export interface WorkflowSerialReplayStore extends WorkflowCompletionCommitPort {
  /** Read the authoritative completion snapshot for this pinned run. */
  readSnapshot(input: {
    tenantId: string;
    runId: string;
    versionId: string;
  }): Promise<PinnedNodeCompletionSnapshot>;
}

export interface WorkflowSerialReplayInput {
  selection: PinnedWorkflowSelection;
  runId: string;
  document: WorkflowDocument;
  contentDigest: string;
  /** An assertion from the trusted admission boundary, not proof of admission. */
  event: { type: 'pull_request'; admitted: true };
  /**
   * Return an independent deep copy or throw. Reject shared buffers and their views
   * or copy their bytes into independent storage.
   */
  copyOutput: (value: unknown) => unknown;
  store: WorkflowSerialReplayStore;
  router?: WorkflowRouter;
  handlers?: WorkflowNodeHandlers;
  finish?: WorkflowFinishInput;
  /** Optional step limit; defaults to graph.nodes.length and cannot exceed graph.nodes.length. */
  maxSteps?: number;
}

export type WorkflowSerialReplayStopReason =
  | 'complete'
  | 'paused_unavailable'
  | 'paused_step_limit'
  | 'commit_conflict'
  | 'commit_acknowledgement_unknown';

export interface WorkflowSerialReplayResult {
  reason: WorkflowSerialReplayStopReason;
  steps: number;
  dispatchedNodeIds: string[];
  unavailableNodeIds: string[];
  snapshot: PinnedNodeCompletionSnapshot;
  replay: WorkflowGraphReplay;
  reconciled?: {
    nodeId: string;
    authoritativeSnapshot: PinnedNodeCompletionSnapshot;
    replay: WorkflowGraphReplay;
  };
}

function assertSnapshotBinding(
  snapshot: PinnedNodeCompletionSnapshot,
  selection: PinnedWorkflowSelection,
  runId: string,
  document: WorkflowDocument,
  contentDigest: string,
): void {
  if (
    !snapshot?.ledger?.ledger ||
    !snapshot.outputs ||
    snapshot.outputs.values === null ||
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
  ) {
    throw new Error('Completion snapshot binding mismatch');
  }
  const ledger = snapshot.ledger.ledger;
  if (
    ledger.key !== document.key ||
    ledger.version !== document.version ||
    ledger.contentDigest !== contentDigest
  ) {
    throw new Error('Completion ledger does not match pinned workflow');
  }
}

/**
 * Drive multiple ready nodes of one pinned DAG serially and offline using
 * `replayWorkflowGraph`, `dispatchWorkflowNode` and `commitWorkflowNodeCompletion`.
 *
 * Chooses ready nodes in deterministic lexicographical order, checkpoints each
 * terminal result before advancing, pauses without spinning when remaining
 * handlers are unavailable, bounds progress by graph size, and re-reads
 * authoritative storage after a commit conflict or uncertain outcome before
 * stopping without invoking another node.
 */
export async function runWorkflowSerialReplay(
  input: WorkflowSerialReplayInput,
): Promise<WorkflowSerialReplayResult> {
  const { selection, runId, contentDigest, event, copyOutput, store, router, handlers, finish } =
    input;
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
  ) {
    throw new Error('Invalid pinned workflow selection');
  }
  if (!/^[0-9a-f]{64}$/.test(contentDigest)) {
    throw new Error('Invalid content digest');
  }
  const graph = WorkflowDocumentSchema.parse(input.document);
  if (selection.templateKey !== graph.key || selection.expectedDigest !== contentDigest) {
    throw new Error('Pinned workflow selection mismatch');
  }
  if (event?.type !== 'pull_request' || event.admitted !== true) {
    throw new Error('Admitted pull request event required');
  }
  const stepLimit = input.maxSteps ?? graph.nodes.length;
  if (!Number.isInteger(stepLimit) || stepLimit < 0 || stepLimit > graph.nodes.length) {
    throw new Error('maxSteps must be an integer between 0 and the graph node count');
  }

  let snapshot = await store.readSnapshot({
    tenantId: selection.tenantId,
    runId,
    versionId: selection.versionId,
  });
  assertSnapshotBinding(snapshot, selection, runId, graph, contentDigest);
  let replay = replayWorkflowGraph(graph, contentDigest, snapshot.ledger.ledger);

  const dispatchedNodeIds: string[] = [];
  const unavailableNodeIds: string[] = [];
  const unavailable = new Set<string>();
  let steps = 0;

  while (steps < stepLimit) {
    if (replay.ready.length === 0) {
      return { reason: 'complete', steps, dispatchedNodeIds, unavailableNodeIds, snapshot, replay };
    }
    const nodeId = replay.ready.find((candidate) => !unavailable.has(candidate));
    if (!nodeId) {
      return {
        reason: 'paused_unavailable',
        steps,
        dispatchedNodeIds,
        unavailableNodeIds,
        snapshot,
        replay,
      };
    }

    const dispatchResult = await dispatchWorkflowNode({
      document: graph,
      contentDigest,
      ledger: snapshot.ledger.ledger,
      nodeId,
      event,
      outputs: snapshot.outputs.values,
      copyOutput,
      ...(router !== undefined ? { router } : {}),
      ...(handlers !== undefined ? { handlers } : {}),
      ...(finish !== undefined ? { finish } : {}),
    });

    if (dispatchResult.kind === 'unavailable') {
      unavailable.add(nodeId);
      unavailableNodeIds.push(nodeId);
      continue;
    }

    if (dispatchResult.kind === 'already_completed') {
      const authoritativeSnapshot = await store.readSnapshot({
        tenantId: selection.tenantId,
        runId,
        versionId: selection.versionId,
      });
      assertSnapshotBinding(authoritativeSnapshot, selection, runId, graph, contentDigest);
      const authoritativeReplay = replayWorkflowGraph(
        graph,
        contentDigest,
        authoritativeSnapshot.ledger.ledger,
      );
      return {
        reason: 'commit_conflict',
        steps,
        dispatchedNodeIds,
        unavailableNodeIds,
        snapshot: authoritativeSnapshot,
        replay: authoritativeReplay,
        reconciled: {
          nodeId,
          authoritativeSnapshot,
          replay: authoritativeReplay,
        },
      };
    }

    const commitResult = await commitWorkflowNodeCompletion({
      selection,
      runId,
      document: graph,
      contentDigest,
      snapshot,
      result: dispatchResult,
      copyOutput,
      port: store,
    });
    steps += 1;
    dispatchedNodeIds.push(nodeId);

    if (commitResult.kind === 'committed') {
      snapshot = {
        ledger: {
          tenantId: selection.tenantId,
          runId,
          versionId: selection.versionId,
          ledger: commitResult.ledger,
        },
        outputs: {
          tenantId: selection.tenantId,
          runId,
          versionId: selection.versionId,
          values: commitResult.outputs,
        },
      };
      replay = replayWorkflowGraph(graph, contentDigest, snapshot.ledger.ledger);
      continue;
    }

    if (commitResult.kind === 'conflict' || commitResult.kind === 'acknowledgement_unknown') {
      const authoritativeSnapshot = await store.readSnapshot({
        tenantId: selection.tenantId,
        runId,
        versionId: selection.versionId,
      });
      assertSnapshotBinding(authoritativeSnapshot, selection, runId, graph, contentDigest);
      const authoritativeReplay = replayWorkflowGraph(
        graph,
        contentDigest,
        authoritativeSnapshot.ledger.ledger,
      );
      return {
        reason:
          commitResult.kind === 'conflict' ? 'commit_conflict' : 'commit_acknowledgement_unknown',
        steps,
        dispatchedNodeIds,
        unavailableNodeIds,
        snapshot: authoritativeSnapshot,
        replay: authoritativeReplay,
        reconciled: {
          nodeId,
          authoritativeSnapshot,
          replay: authoritativeReplay,
        },
      };
    }
  }

  if (replay.ready.length === 0) {
    return { reason: 'complete', steps, dispatchedNodeIds, unavailableNodeIds, snapshot, replay };
  }
  const hasAvailableCandidate = replay.ready.some((candidate) => !unavailable.has(candidate));
  return {
    reason: hasAvailableCandidate ? 'paused_step_limit' : 'paused_unavailable',
    steps,
    dispatchedNodeIds,
    unavailableNodeIds,
    snapshot,
    replay,
  };
}
