import { z } from 'zod';
import { WorkflowDocumentSchema, type WorkflowDocument } from './workflow-document.js';

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const ledgerSchema = z.strictObject({
  key: z.string(),
  version: z.number().int(),
  contentDigest: digest,
  records: z
    .array(
      z.strictObject({
        nodeId: z.string(),
        status: z.enum(['succeeded', 'failed']),
      }),
    )
    .max(128),
});

export type WorkflowCompletionLedger = z.infer<typeof ledgerSchema>;
export interface WorkflowGraphReplay {
  ready: string[];
  completed: string[];
  waiting: string[];
  prevented: string[];
}

/** Classify a pinned DAG using terminal records; this function performs no work or I/O. */
export function replayWorkflowGraph(
  document: WorkflowDocument,
  contentDigest: string,
  ledger: WorkflowCompletionLedger,
): WorkflowGraphReplay {
  const graph = WorkflowDocumentSchema.parse(document);
  const expectedDigest = digest.parse(contentDigest);
  const history = ledgerSchema.parse(ledger);
  if (
    history.key !== graph.key ||
    history.version !== graph.version ||
    history.contentDigest !== expectedDigest
  ) {
    throw new Error('Workflow pin does not match completion ledger');
  }
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const records = new Map<string, 'succeeded' | 'failed'>();
  for (const record of history.records) {
    if (!nodes.has(record.nodeId) || records.has(record.nodeId)) {
      throw new Error('Unknown or duplicate completion node');
    }
    records.set(record.nodeId, record.status);
  }
  for (const [id] of records) {
    if (!nodes.get(id)!.dependsOn.every((dependency) => records.get(dependency) === 'succeeded')) {
      throw new Error('Completion requires successful predecessors');
    }
  }
  const result: WorkflowGraphReplay = { ready: [], completed: [], waiting: [], prevented: [] };
  const prevented = new Set<string>();
  // Propagate failed ancestors independently of definition order.
  const pending = graph.nodes.filter((node) => !records.has(node.id));
  for (let pass = 0; pass < graph.nodes.length; pass += 1) {
    let changed = false;
    for (const node of pending) {
      if (
        !prevented.has(node.id) &&
        node.dependsOn.some((id) => records.get(id) === 'failed' || prevented.has(id))
      ) {
        prevented.add(node.id);
        changed = true;
      }
    }
    if (!changed) break;
  }
  for (const node of graph.nodes) {
    if (records.has(node.id)) result.completed.push(node.id);
    else if (prevented.has(node.id)) result.prevented.push(node.id);
    else if (node.dependsOn.every((id) => records.get(id) === 'succeeded'))
      result.ready.push(node.id);
    else result.waiting.push(node.id);
  }
  for (const ids of Object.values(result)) ids.sort();
  return result;
}
