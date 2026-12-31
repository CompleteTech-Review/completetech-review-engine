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
  requiredSpecialists?: Array<{ agent: string; manifestVersion: string }>;
  ledger?: WorkflowCompletionLedger;
  fixture: Fixture;
  handler: (node: WorkflowNode, fixture: Fixture) => Promise<'succeeded' | 'failed'>;
}

/** Offline sequential smoke execution; all identity and approval inputs come from the caller. */
export async function runCustomWorkflowSmoke<Fixture>(input: CustomWorkflowSmokeInput<Fixture>) {
  const { tenant, approval, identity, fixture, handler } = input;
  const { key, version, contentDigest } = identity;
  if (
    !tenant ||
    tenant !== approval.tenant ||
    key !== approval.key ||
    version !== approval.version ||
    contentDigest !== approval.contentDigest ||
    !/^[0-9a-f]{64}$/.test(contentDigest)
  )
    throw new Error('Approval scope does not match requested tenant and document identity');

  const bytes = Uint8Array.from(input.documentBytes);
  if (createHash('sha256').update(bytes).digest('hex') !== contentDigest) {
    throw new Error('Workflow content digest mismatch');
  }
  const graph = WorkflowDocumentSchema.parse(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
  );
  if (graph.key !== key || graph.version !== version) {
    throw new Error('Workflow document identity mismatch');
  }
  if (graph.nodes.some((node) => node.type === 'publisher')) {
    throw new Error('Publication is outside the smoke runner');
  }
  if (input.requiredSpecialists !== undefined) {
    const required = input.requiredSpecialists;
    if (required.length === 0) throw new Error('Required specialists must not be empty');
    const pins = new Map<string, string>();
    for (const specialist of required) {
      if (
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(specialist.agent) ||
        !/^\d+\.\d+\.\d+$/.test(specialist.manifestVersion) ||
        pins.has(specialist.agent)
      ) {
        throw new Error('Invalid required specialist set');
      }
      pins.set(specialist.agent, specialist.manifestVersion);
    }
    const graphPins = new Map<string, Set<string>>();
    for (const node of graph.nodes) {
      if (node.type !== 'specialist_agent') continue;
      const versions = graphPins.get(node.config.agent) ?? new Set<string>();
      versions.add(node.config.manifestVersion);
      graphPins.set(node.config.agent, versions);
    }
    for (const [agent, manifestVersion] of pins) {
      const versions = graphPins.get(agent);
      if (!versions?.has(manifestVersion) || versions.size !== 1) {
        throw new Error(`Required specialist pin is missing or conflicting: ${agent}`);
      }
    }
  }
  const history: WorkflowCompletionLedger = input.ledger
    ? structuredClone(input.ledger)
    : { key, version, contentDigest, records: [] };
  let replay = replayWorkflowGraph(graph, contentDigest, history);
  while (replay.ready.length) {
    const id = replay.ready[0]!;
    const node = graph.nodes.find((item) => item.id === id)!;
    const status = await handler.call(input, structuredClone(node), fixture);
    if (status !== 'succeeded' && status !== 'failed') throw new Error('Invalid handler status');
    history.records.push({ nodeId: id, status });
    replay = replayWorkflowGraph(graph, contentDigest, history);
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
