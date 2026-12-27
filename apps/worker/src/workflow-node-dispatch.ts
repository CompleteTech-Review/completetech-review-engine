import {
  replayWorkflowGraph,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
  type WorkflowNode,
} from '@ctr/core';

type OtherNode = Exclude<WorkflowNode, { type: 'trigger' | 'routing' }>;
type Dependencies = Readonly<Record<string, unknown>>;
export type WorkflowNodeHandlers = {
  [K in OtherNode['type']]?: (input: {
    node: Extract<OtherNode, { type: K }>;
    dependencies: Dependencies;
  }) => unknown | Promise<unknown>;
};
export type WorkflowRouter = (input: {
  preset: string;
  dependencies: Dependencies;
}) => unknown | Promise<unknown>;
export interface WorkflowNodeDispatchInput {
  document: WorkflowDocument;
  contentDigest: string;
  ledger: WorkflowCompletionLedger;
  nodeId: string;
  /** An assertion from the trusted admission boundary, not proof of admission. */
  event: { type: 'pull_request'; admitted: true };
  /** Trusted outputs stored with successful records for this same pinned run. */
  outputs: Readonly<Record<string, unknown>>;
  router?: WorkflowRouter;
  handlers?: WorkflowNodeHandlers;
}
type RecordEntry = WorkflowCompletionLedger['records'][number];
export type WorkflowNodeDispatchResult =
  | { kind: 'already_completed'; nodeId: string }
  | { kind: 'unavailable'; nodeId: string; nodeType: WorkflowNode['type'] }
  | { kind: 'executed'; record: RecordEntry; outcome: 'succeeded'; output: unknown }
  | { kind: 'executed'; record: RecordEntry; outcome: 'handler_failed' };

/** Execute one ready node. Callers must serialize dispatch and persist records and outputs atomically. */
export async function dispatchWorkflowNode(
  input: WorkflowNodeDispatchInput,
): Promise<WorkflowNodeDispatchResult> {
  const graph = WorkflowDocumentSchema.parse(input.document);
  const replay = replayWorkflowGraph(graph, input.contentDigest, input.ledger);
  const node = graph.nodes.find((item) => item.id === input.nodeId);
  if (!node) throw new Error('Unknown workflow node');
  if (replay.completed.includes(node.id)) return { kind: 'already_completed', nodeId: node.id };
  if (!replay.ready.includes(node.id)) throw new Error('Workflow node is not ready');
  if (input.event?.type !== 'pull_request' || input.event.admitted !== true) {
    throw new Error('Admitted pull request event required');
  }
  const dependencies: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const id of node.dependsOn) {
    if (!Object.hasOwn(input.outputs, id)) throw new Error('Missing dependency output');
    dependencies[id] = input.outputs[id];
  }
  let run: () => unknown | Promise<unknown>;
  if (node.type === 'trigger') {
    run = () => ({ type: input.event.type, admitted: input.event.admitted });
  } else if (node.type === 'routing') {
    const router = input.router;
    if (!router) return { kind: 'unavailable', nodeId: node.id, nodeType: node.type };
    run = () => router({ preset: node.config.preset, dependencies });
  } else {
    // The discriminant selects the matching handler; the public mapped type enforces each pairing.
    const handler = input.handlers?.[node.type] as
      | ((args: { node: OtherNode; dependencies: Dependencies }) => unknown | Promise<unknown>)
      | undefined;
    if (!handler) return { kind: 'unavailable', nodeId: node.id, nodeType: node.type };
    run = () => handler({ node, dependencies });
  }
  try {
    const output = await run();
    return {
      kind: 'executed',
      record: { nodeId: node.id, status: 'succeeded' },
      outcome: 'succeeded',
      output,
    };
  } catch {
    return {
      kind: 'executed',
      record: { nodeId: node.id, status: 'failed' },
      outcome: 'handler_failed',
    };
  }
}
