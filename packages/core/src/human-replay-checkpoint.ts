import { z } from 'zod';
import { snapshotObservations } from './human-observations.js';
import { RoleKeySchema } from './roles.js';
import { WorkflowDocumentSchema, type WorkflowDocument } from './workflow-document.js';
import type { WorkflowCompletionLedger } from './workflow-graph.js';
import type { HumanGateState } from './workflow-human-gate.js';
import {
  replayHumanWorkflowGate,
  type HumanGateObservation,
  type HumanWorkflowReplay,
} from './workflow-human-replay.js';

const digestSchema = z.string().regex(/^[0-9a-f]{64}$/);
const timestampSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

const gateStateSchema = z.strictObject({
  runId: z.string().min(1),
  nodeId: z.string().min(1),
  requiredRole: RoleKeySchema,
  startedAt: timestampSchema,
  deadline: timestampSchema,
  status: z.enum(['pending', 'completed', 'incomplete']),
});

const ledgerSchema = z.strictObject({
  key: z.string(),
  version: z.number().int(),
  contentDigest: digestSchema,
  records: z
    .array(
      z.strictObject({
        nodeId: z.string(),
        status: z.enum(['succeeded', 'failed']),
      }),
    )
    .max(128),
});

const workflowIdentitySchema = z.strictObject({
  key: z.string(),
  version: z.number().int(),
  contentDigest: digestSchema,
});

const checkpointSchema = z.strictObject({
  state: gateStateSchema,
  ledger: ledgerSchema,
  workflow: workflowIdentitySchema,
  lastObservedAt: timestampSchema,
});

export interface HumanReplayWorkflowIdentity {
  readonly key: string;
  readonly version: number;
  readonly contentDigest: string;
}

export interface HumanReplayCheckpoint {
  readonly state: HumanGateState;
  readonly ledger: WorkflowCompletionLedger;
  readonly workflow: HumanReplayWorkflowIdentity;
  readonly lastObservedAt: number;
}

export interface StartHumanReplayCheckpointInput {
  readonly runId: string;
  readonly document: WorkflowDocument;
  readonly contentDigest: string;
  readonly nodeId: string;
  readonly ledger: WorkflowCompletionLedger;
  readonly observations: readonly HumanGateObservation[];
  readonly checkpoint?: undefined;
}

export interface ResumeHumanReplayCheckpointInput {
  readonly runId: string;
  readonly document: WorkflowDocument;
  readonly contentDigest: string;
  readonly nodeId: string;
  readonly checkpoint: HumanReplayCheckpoint;
  readonly observations: readonly HumanGateObservation[];
  readonly ledger?: undefined;
}

export type HumanWorkflowCheckpointReplayInput =
  StartHumanReplayCheckpointInput | ResumeHumanReplayCheckpointInput;

export interface HumanWorkflowCheckpointReplay {
  readonly checkpoint: HumanReplayCheckpoint;
  readonly graph: HumanWorkflowReplay['graph'];
}

function cloneState(state: HumanGateState): HumanGateState {
  return {
    runId: state.runId,
    nodeId: state.nodeId,
    requiredRole: state.requiredRole,
    startedAt: state.startedAt,
    deadline: state.deadline,
    status: state.status,
  };
}

function cloneLedger(ledger: WorkflowCompletionLedger): WorkflowCompletionLedger {
  return {
    key: ledger.key,
    version: ledger.version,
    contentDigest: ledger.contentDigest,
    records: ledger.records.map((record) => ({
      nodeId: record.nodeId,
      status: record.status,
    })),
  };
}

/**
 * Internal wrapper around replayHumanWorkflowGate that owns a checkpoint
 * carrying the prior gate state, completion ledger, pinned workflow identity,
 * and last accepted observation timestamp to enforce cross-batch clock order.
 */
export function replayHumanWorkflowGateWithCheckpoint(
  input: HumanWorkflowCheckpointReplayInput,
): HumanWorkflowCheckpointReplay {
  const document = WorkflowDocumentSchema.parse(input.document);
  const contentDigest = digestSchema.parse(input.contentDigest);

  if (input.checkpoint !== undefined) {
    const checkpoint = checkpointSchema.parse(input.checkpoint);
    if (checkpoint.state.runId !== input.runId || checkpoint.state.nodeId !== input.nodeId) {
      throw new Error('Checkpoint does not match run and pinned node');
    }
    if (
      checkpoint.workflow.key !== document.key ||
      checkpoint.workflow.version !== document.version ||
      checkpoint.workflow.contentDigest !== contentDigest ||
      checkpoint.ledger.key !== checkpoint.workflow.key ||
      checkpoint.ledger.version !== checkpoint.workflow.version ||
      checkpoint.ledger.contentDigest !== checkpoint.workflow.contentDigest
    ) {
      throw new Error('Checkpoint does not match pinned workflow');
    }
    if (checkpoint.lastObservedAt < checkpoint.state.startedAt) {
      throw new Error('Checkpoint last observation precedes gate start');
    }
    if (
      checkpoint.state.status === 'pending' &&
      checkpoint.lastObservedAt >= checkpoint.state.deadline
    ) {
      throw new Error('Pending checkpoint cannot have reached its deadline');
    }
    if (
      checkpoint.state.status === 'incomplete' &&
      checkpoint.lastObservedAt < checkpoint.state.deadline
    ) {
      throw new Error('Timed-out checkpoint precedes its deadline');
    }

    const observations = snapshotObservations(input.observations);
    const firstObservation = observations[0];
    if (firstObservation !== undefined && firstObservation.at < checkpoint.lastObservedAt) {
      throw new Error('Observation time precedes previous observation');
    }

    const replayed = replayHumanWorkflowGate({
      runId: input.runId,
      document,
      contentDigest,
      ledger: cloneLedger(checkpoint.ledger),
      nodeId: input.nodeId,
      priorState: cloneState(checkpoint.state),
      observations,
    });

    const lastObservation = observations.at(-1);
    return {
      checkpoint: {
        state: cloneState(replayed.state),
        ledger: cloneLedger(replayed.ledger),
        workflow: {
          key: document.key,
          version: document.version,
          contentDigest,
        },
        lastObservedAt: lastObservation ? lastObservation.at : checkpoint.lastObservedAt,
      },
      graph: replayed.graph,
    };
  }

  const observations = snapshotObservations(input.observations);
  const lastObservation = observations.at(-1);
  if (lastObservation === undefined) {
    throw new Error('A start observation is required');
  }

  const replayed = replayHumanWorkflowGate({
    runId: input.runId,
    document,
    contentDigest,
    ledger: cloneLedger(input.ledger),
    nodeId: input.nodeId,
    observations,
  });

  return {
    checkpoint: {
      state: cloneState(replayed.state),
      ledger: cloneLedger(replayed.ledger),
      workflow: {
        key: document.key,
        version: document.version,
        contentDigest,
      },
      lastObservedAt: lastObservation.at,
    },
    graph: replayed.graph,
  };
}
