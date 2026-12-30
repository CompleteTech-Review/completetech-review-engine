import { replayWorkflowGraph, WorkflowDocumentSchema } from '@ctr/core';
import { dispatchWorkflowNode, type WorkflowNodeDispatchInput } from './workflow-node-dispatch.js';
import {
  dispatchWorkflowNodeWithObservation,
  type WorkflowStageObservation,
  type WorkflowStageRunIdentity,
} from './workflow-stage-observations.js';

export interface WorkflowBranchDispatchInput extends WorkflowNodeDispatchInput {
  signal?: AbortSignal;
  observation?: { run: WorkflowStageRunIdentity; clock: () => number };
}

const detachOutput = (copyOutput: (value: unknown) => unknown, value: unknown) =>
  value !== null && (typeof value === 'object' || typeof value === 'function')
    ? copyOutput(value)
    : value;

/** Dispatch a branch and its direct dependents against a single caller-owned snapshot. */
export async function dispatchWorkflowBranch(input: WorkflowBranchDispatchInput) {
  const document = WorkflowDocumentSchema.parse(input.document);
  const branch = document.nodes.find((node) => node.id === input.nodeId);
  if (!branch || branch.type !== 'parallel_branch') throw new Error('Expected parallel branch');
  const contentDigest = input.contentDigest;
  const signal = input.signal;
  const observationOptions = input.observation
    ? {
        run: { tenantId: input.observation.run.tenantId, runId: input.observation.run.runId },
        clock: input.observation.clock,
      }
    : undefined;
  const copyOutput = input.copyOutput;
  const router = input.router;
  const handlers = input.handlers ? { ...input.handlers } : undefined;
  const finish =
    input.finish === undefined
      ? undefined
      : {
          ...input.finish,
          requiredSpecialists: [...input.finish.requiredSpecialists],
          specialistOutputs: input.finish.specialistOutputs.map((mapping) => ({ ...mapping })),
        };
  let ledger = { ...input.ledger, records: input.ledger.records.map((record) => ({ ...record })) };
  let replay = replayWorkflowGraph(document, contentDigest, ledger);
  if (input.event?.type !== 'pull_request' || input.event.admitted !== true)
    throw new Error('Admitted pull request event required');
  const event = { type: input.event.type, admitted: input.event.admitted };
  if (!replay.ready.includes(branch.id) && !replay.completed.includes(branch.id))
    throw new Error('Workflow branch is not ready');
  const outputs: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const id of Object.keys(input.outputs)) {
    try {
      outputs[id] = detachOutput(copyOutput, input.outputs[id]);
    } catch {
      // A child that needs this value will fail its own dependency-copy boundary.
    }
  }
  const dispatchInput = (nodeId: string, nodeLedger: typeof ledger): WorkflowNodeDispatchInput => ({
    document,
    contentDigest,
    ledger: nodeLedger,
    nodeId,
    event,
    outputs,
    copyOutput,
    ...(router !== undefined ? { router } : {}),
    ...(handlers !== undefined ? { handlers } : {}),
    ...(finish !== undefined ? { finish } : {}),
  });
  const pending = new Set(
    document.nodes.filter((node) => node.dependsOn.includes(branch.id)).map((node) => node.id),
  );
  const unavailable: string[] = [];
  const errors: string[] = [];
  const observations: WorkflowStageObservation[] = [];
  const dispatchNode = async (nodeInput: WorkflowNodeDispatchInput) => {
    if (!observationOptions) return { result: await dispatchWorkflowNode(nodeInput) };
    const observed = await dispatchWorkflowNodeWithObservation(
      nodeInput,
      observationOptions.run,
      observationOptions.clock,
    );
    return {
      result: observed.result,
      ...(observed.observation ? { observation: observed.observation } : {}),
    };
  };
  const recordResult = (result: Awaited<ReturnType<typeof dispatchWorkflowNode>>) => {
    if (result.kind === 'executed') {
      if (result.outcome === 'succeeded') {
        try {
          const output = detachOutput(copyOutput, result.output);
          ledger.records.push(result.record);
          outputs[result.record.nodeId] = output;
        } catch {
          errors.push(result.record.nodeId);
          return;
        }
      } else {
        ledger.records.push(result.record);
      }
      replay = replayWorkflowGraph(document, contentDigest, ledger);
    } else if (result.kind === 'unavailable') unavailable.push(result.nodeId);
  };
  if (!signal?.aborted && replay.ready.includes(branch.id)) {
    const dispatched = await dispatchNode(dispatchInput(branch.id, ledger));
    if (dispatched.observation) observations.push(dispatched.observation);
    recordResult(dispatched.result);
  }
  const running = new Map<
    string,
    Promise<{
      id: string;
      result?: Awaited<ReturnType<typeof dispatchWorkflowNode>>;
      observation?: WorkflowStageObservation;
    }>
  >();
  while (true) {
    for (const id of [...pending].sort()) {
      if (running.size >= branch.config.maxConcurrency || signal?.aborted) break;
      if (!replay.ready.includes(id)) continue;
      pending.delete(id);
      const promise = dispatchNode(
        dispatchInput(id, { ...ledger, records: [...ledger.records] }),
      ).then(
        (dispatched) => ({ id, ...dispatched }),
        () => ({ id }),
      );
      running.set(id, promise);
    }
    if (!running.size) break;
    const settled = await Promise.race(running.values());
    running.delete(settled.id);
    if (settled.observation) observations.push(settled.observation);
    if (settled.result) recordResult(settled.result);
    else errors.push(settled.id);
  }
  ledger = {
    ...ledger,
    records: [...ledger.records].sort((a, b) =>
      a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0,
    ),
  };
  return {
    ledger,
    outputs,
    unavailable: unavailable.sort(),
    errors: errors.sort(),
    cancelled: signal?.aborted === true,
    replay,
    ...(observationOptions
      ? {
          observations: observations.sort((a, b) =>
            a.node.id < b.node.id ? -1 : a.node.id > b.node.id ? 1 : 0,
          ),
        }
      : {}),
  };
}
