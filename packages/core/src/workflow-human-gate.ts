import { WorkflowNodeSchema, type WorkflowNode } from './workflow-document.js';
import type { RoleKey } from './roles.js';

type HumanNode = Extract<WorkflowNode, { type: 'human' }>;

export interface HumanGateState {
  readonly runId: string;
  readonly nodeId: string;
  readonly requiredRole: RoleKey;
  readonly startedAt: number;
  readonly deadline: number;
  readonly status: 'pending' | 'completed' | 'incomplete';
}

export interface HumanGateSignal {
  readonly runId: string;
  readonly nodeId: string;
  /** A trusted authorization result for this signal and role, supplied by the caller. */
  readonly roleCheck: { readonly role: RoleKey; readonly allowed: boolean };
}

function checkTime(time: number): void {
  if (!Number.isSafeInteger(time) || time < 0) throw new Error('Invalid gate time');
}

/** Pin a validated human node and its deadline, in integer milliseconds. */
export function startHumanGate(runId: string, node: HumanNode, now: number): HumanGateState {
  if (typeof runId !== 'string' || runId.length === 0) throw new Error('Invalid run id');
  checkTime(now);
  const parsed = WorkflowNodeSchema.parse(node);
  if (parsed.type !== 'human') throw new Error('Expected human node');
  const deadline = now + parsed.config.timeoutMs;
  checkTime(deadline);
  return {
    runId,
    nodeId: parsed.id,
    requiredRole: parsed.config.requiredRole,
    startedAt: now,
    deadline,
    status: 'pending',
  };
}

/** Apply an observation in serialized time order; no clock, authorization or I/O is read here. */
export function transitionHumanGate(
  state: HumanGateState,
  now: number,
  signal?: HumanGateSignal,
): HumanGateState {
  checkTime(now);
  if (now < state.startedAt) throw new Error('Time precedes gate start');
  if (state.status !== 'pending') return state;
  if (now >= state.deadline) return { ...state, status: 'incomplete' };
  if (
    signal?.runId === state.runId &&
    signal.nodeId === state.nodeId &&
    signal.roleCheck?.role === state.requiredRole &&
    signal.roleCheck.allowed === true
  ) {
    return { ...state, status: 'completed' };
  }
  return state;
}
