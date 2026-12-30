import { z } from 'zod';
import { replayWorkflowGraph, type WorkflowCompletionLedger } from './workflow-graph.js';
import { WorkflowDocumentSchema, type WorkflowDocument } from './workflow-document.js';
import { RoleKeySchema } from './roles.js';
import {
  startHumanGate,
  transitionHumanGate,
  type HumanGateSignal,
  type HumanGateState,
} from './workflow-human-gate.js';

const gateStateSchema = z.strictObject({
  runId: z.string().min(1),
  nodeId: z.string().min(1),
  requiredRole: RoleKeySchema,
  startedAt: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  deadline: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  status: z.enum(['pending', 'completed', 'incomplete']),
});

export interface HumanGateObservation {
  /** Serialized integer milliseconds from the caller's trusted clock. */
  readonly at: number;
  readonly signal?: HumanGateSignal;
}

export interface HumanWorkflowReplayInput {
  readonly runId: string;
  readonly document: WorkflowDocument;
  readonly contentDigest: string;
  readonly ledger: WorkflowCompletionLedger;
  readonly nodeId: string;
  readonly priorState?: HumanGateState;
  readonly observations: readonly HumanGateObservation[];
}

export interface HumanWorkflowReplay {
  readonly state: HumanGateState;
  readonly ledger: WorkflowCompletionLedger;
  readonly graph: ReturnType<typeof replayWorkflowGraph>;
}

/** Replay serialized observations for one pinned human node without I/O or clock access. */
export function replayHumanWorkflowGate(input: HumanWorkflowReplayInput): HumanWorkflowReplay {
  const document = WorkflowDocumentSchema.parse(input.document);
  if (typeof input.runId !== 'string' || input.runId.length === 0)
    throw new Error('Invalid run id');
  const node = document.nodes.find((candidate) => candidate.id === input.nodeId);
  if (node?.type !== 'human') throw new Error('Expected pinned human node');
  const initialGraph = replayWorkflowGraph(document, input.contentDigest, input.ledger);
  const existingRecord = input.ledger.records.find((record) => record.nodeId === input.nodeId);

  let state: HumanGateState;
  if (input.priorState) {
    state = gateStateSchema.parse(input.priorState);
    if (
      state.runId !== input.runId ||
      state.nodeId !== node.id ||
      state.requiredRole !== node.config.requiredRole ||
      state.deadline - state.startedAt !== node.config.timeoutMs
    ) {
      throw new Error('Restored human gate does not match run and pinned node');
    }
    if (state.status === 'pending' && existingRecord) {
      throw new Error('Pending human gate already has a completion record');
    }
    if (state.status === 'pending' && !initialGraph.ready.includes(node.id)) {
      throw new Error('Human node is not ready');
    }
    if (
      (state.status === 'completed' && existingRecord?.status !== 'succeeded') ||
      (state.status === 'incomplete' && existingRecord?.status !== 'failed')
    ) {
      throw new Error('Terminal human gate does not match completion ledger');
    }
  } else {
    if (existingRecord) throw new Error('Recorded human node requires its restored gate state');
    if (!initialGraph.ready.includes(node.id)) throw new Error('Human node is not ready');
    const firstObservation = input.observations[0];
    if (!firstObservation) throw new Error('A start observation is required');
    state = startHumanGate(input.runId, node, firstObservation.at);
  }

  let nextState = state;
  let lastObservedAt: number | undefined;
  for (const observation of input.observations) {
    if (lastObservedAt !== undefined && observation.at < lastObservedAt) {
      throw new Error('Observation time precedes previous observation');
    }
    nextState = transitionHumanGate(nextState, observation.at, observation.signal);
    lastObservedAt = observation.at;
  }

  let ledger = input.ledger;
  if (state.status === 'pending' && nextState.status !== 'pending') {
    ledger = {
      ...input.ledger,
      records: [
        ...input.ledger.records,
        { nodeId: node.id, status: nextState.status === 'completed' ? 'succeeded' : 'failed' },
      ],
    };
  }
  return {
    state: nextState,
    ledger,
    graph: replayWorkflowGraph(document, input.contentDigest, ledger),
  };
}
