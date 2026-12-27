import { createHash } from 'node:crypto';
import { WorkflowDocumentSchema, type WorkflowNode } from './workflow-document.js';
import { replayWorkflowGraph, type WorkflowCompletionLedger } from './workflow-graph.js';

export interface SmokeDocumentIdentity {
  key: string;
  version: number;
  contentDigest: string;
}

export interface CustomWorkflowSmokeInput<Fixture> {
  tenant: string;
  approval: SmokeDocumentIdentity & { tenant: string };
  identity: SmokeDocumentIdentity;
  documentBytes: Uint8Array;
  ledger?: WorkflowCompletionLedger;
  fixture: Fixture;
  handler: (node: WorkflowNode, fixture: Fixture) => Promise<'succeeded' | 'failed'>;
}

/** Offline sequential smoke execution; all identity and approval inputs come from the caller. */
export async function runCustomWorkflowSmoke<Fixture>(input: CustomWorkflowSmokeInput<Fixture>) {
  const { tenant, approval, identity } = input;
  if (
    !tenant ||
    tenant !== approval.tenant ||
    identity.key !== approval.key ||
    identity.version !== approval.version ||
    identity.contentDigest !== approval.contentDigest ||
    !/^[0-9a-f]{64}$/.test(identity.contentDigest)
  )
    throw new Error('Approval scope does not match requested tenant and document identity');

  const bytes = Uint8Array.from(input.documentBytes);
  if (createHash('sha256').update(bytes).digest('hex') !== identity.contentDigest) {
    throw new Error('Workflow content digest mismatch');
  }
  const graph = WorkflowDocumentSchema.parse(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
  );
  if (graph.key !== identity.key || graph.version !== identity.version) {
    throw new Error('Workflow document identity mismatch');
  }
  if (graph.nodes.some((node) => node.type === 'publisher')) {
    throw new Error('Publication is outside the smoke runner');
  }
  const history: WorkflowCompletionLedger = input.ledger
    ? structuredClone(input.ledger)
    : { ...identity, records: [] };
  let replay = replayWorkflowGraph(graph, identity.contentDigest, history);
  while (replay.ready.length) {
    const id = replay.ready[0]!;
    const node = graph.nodes.find((item) => item.id === id)!;
    const status = await input.handler(structuredClone(node), input.fixture);
    if (status !== 'succeeded' && status !== 'failed') throw new Error('Invalid handler status');
    history.records.push({ nodeId: id, status });
    replay = replayWorkflowGraph(graph, identity.contentDigest, history);
  }
  if (replay.waiting.length) throw new Error('Workflow did not reach a terminal state');
  return {
    outcome: history.records.some((record) => record.status === 'failed')
      ? ('failed' as const)
      : ('succeeded' as const),
    ledger: history,
    replay,
  };
}
