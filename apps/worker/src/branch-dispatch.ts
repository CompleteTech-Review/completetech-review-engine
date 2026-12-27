import { replayWorkflowGraph, WorkflowDocumentSchema } from '@ctr/core';
import { dispatchWorkflowNode, type WorkflowNodeDispatchInput } from './workflow-node-dispatch.js';

export interface WorkflowBranchDispatchInput extends WorkflowNodeDispatchInput {
  signal?: AbortSignal;
}

/** Dispatch a branch and its direct dependents against a single caller-owned snapshot. */
export async function dispatchWorkflowBranch(input: WorkflowBranchDispatchInput) {
  const document = WorkflowDocumentSchema.parse(input.document);
  const branch = document.nodes.find((node) => node.id === input.nodeId);
  if (!branch || branch.type !== 'parallel_branch') throw new Error('Expected parallel branch');
  let ledger = { ...input.ledger, records: input.ledger.records.map((record) => ({ ...record })) };
  const outputs: Record<string, unknown> = Object.assign(
    Object.create(null) as Record<string, unknown>,
    input.outputs,
  );
  let replay = replayWorkflowGraph(document, input.contentDigest, ledger);
  if (input.event?.type !== 'pull_request' || input.event.admitted !== true)
    throw new Error('Admitted pull request event required');
  if (!replay.ready.includes(branch.id) && !replay.completed.includes(branch.id))
    throw new Error('Workflow branch is not ready');
  const pending = new Set(
    document.nodes.filter((node) => node.dependsOn.includes(branch.id)).map((node) => node.id),
  );
  const unavailable: string[] = [];
  const errors: string[] = [];
  const recordResult = (result: Awaited<ReturnType<typeof dispatchWorkflowNode>>) => {
    if (result.kind === 'executed') {
      ledger.records.push(result.record);
      if (result.outcome === 'succeeded') outputs[result.record.nodeId] = result.output;
      replay = replayWorkflowGraph(document, input.contentDigest, ledger);
    } else if (result.kind === 'unavailable') unavailable.push(result.nodeId);
  };
  if (!input.signal?.aborted && replay.ready.includes(branch.id)) {
    recordResult(await dispatchWorkflowNode({ ...input, document, ledger, outputs }));
  }
  const running = new Map<
    string,
    Promise<{ id: string; result?: Awaited<ReturnType<typeof dispatchWorkflowNode>> }>
  >();
  while (true) {
    for (const id of [...pending].sort()) {
      if (running.size >= branch.config.maxConcurrency || input.signal?.aborted) break;
      if (!replay.ready.includes(id)) continue;
      pending.delete(id);
      const promise = dispatchWorkflowNode({
        ...input,
        document,
        ledger: { ...ledger, records: [...ledger.records] },
        outputs,
        nodeId: id,
      }).then(
        (result) => ({ id, result }),
        () => ({ id }),
      );
      running.set(id, promise);
    }
    if (!running.size) break;
    const settled = await Promise.race(running.values());
    running.delete(settled.id);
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
    cancelled: input.signal?.aborted === true,
    replay,
  };
}
