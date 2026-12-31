import { createHash } from 'node:crypto';
import {
  replayWorkflowGraph,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
  type WorkflowDocument,
} from '@ctr/core';

export interface BalancedFixture {
  readonly revision: string;
  readonly diff: string;
}
export interface BalancedHandlers {
  standard(input: { fixture: BalancedFixture; nodeId: 'standard' }): Promise<string>;
  decide(input: { fixture: BalancedFixture; standardResult: string }): Promise<boolean>;
  verification(input: {
    fixture: BalancedFixture;
    nodeId: 'verify';
    standardResult: string;
  }): Promise<string>;
}

/** Exercise only the fixed illustrative graph, using caller-owned synthetic handlers. */
export async function runBalancedWorkflowSmoke(
  input: unknown,
  fixture: BalancedFixture,
  handlers: BalancedHandlers,
) {
  const full = WorkflowDocumentSchema.parse(input);
  const expected = [
    ['start', 'trigger', ''],
    ['standard', 'model_turn', 'start'],
    ['verify', 'model_turn', 'standard'],
    ['finish', 'finish', 'verify'],
  ];
  if (
    full.nodes.length !== expected.length ||
    expected.some(([id, type, dependency]) => {
      const node = full.nodes.find((item) => item.id === id);
      return !node || node.type !== type || node.dependsOn.join(',') !== dependency;
    })
  )
    throw new Error('unsupported balanced graph');
  const standardNode = full.nodes.find((node) => node.id === 'standard');
  const verifyNode = full.nodes.find((node) => node.id === 'verify');
  if (
    standardNode?.type !== 'model_turn' ||
    standardNode.config.context !== 'fresh' ||
    verifyNode?.type !== 'model_turn' ||
    verifyNode.config.context !== 'continued'
  )
    throw new Error('unsupported balanced context');

  let graph: WorkflowDocument = full;
  let digest = hashGraph(graph);
  const ledger: WorkflowCompletionLedger = {
    key: graph.key,
    version: graph.version,
    contentDigest: digest,
    records: [],
  };
  const trace: WorkflowCompletionLedger['records'] = [];
  const replay = () => replayWorkflowGraph(graph, digest, ledger);
  const record = (nodeId: string, status: 'succeeded' | 'failed') => {
    if (!replay().ready.includes(nodeId)) throw new Error('node is not ready');
    ledger.records.push({ nodeId, status });
    trace.push({ nodeId, status });
    replay();
  };
  const result = (status: 'completed' | 'failed') => ({
    status,
    trace,
    replay: replay(),
    contentDigest: digest,
  });
  const fixtureSnapshot: BalancedFixture = { revision: fixture.revision, diff: fixture.diff };
  const copyFixture = (): BalancedFixture => ({
    revision: fixtureSnapshot.revision,
    diff: fixtureSnapshot.diff,
  });
  const standard = handlers.standard;
  const decide = handlers.decide;
  const verification = handlers.verification;

  record('start', 'succeeded');
  let standardResult: string;
  try {
    standardResult = await standard.call(handlers, { fixture: copyFixture(), nodeId: 'standard' });
    if (typeof standardResult !== 'string') throw new Error('invalid standard result');
  } catch {
    record('standard', 'failed');
    return result('failed');
  }
  record('standard', 'succeeded');
  let needsVerification: boolean;
  try {
    needsVerification = await decide.call(handlers, { fixture: copyFixture(), standardResult });
    if (typeof needsVerification !== 'boolean') throw new Error('invalid decision');
  } catch {
    return result('failed');
  }
  if (needsVerification) {
    try {
      const output = await verification.call(handlers, {
        fixture: copyFixture(),
        nodeId: 'verify',
        standardResult,
      });
      if (typeof output !== 'string') throw new Error('invalid verification result');
    } catch {
      record('verify', 'failed');
      return result('failed');
    }
    record('verify', 'succeeded');
  } else {
    graph = WorkflowDocumentSchema.parse({
      ...full,
      nodes: full.nodes
        .filter((node) => node.id !== 'verify')
        .map((node) => (node.id === 'finish' ? { ...node, dependsOn: ['standard'] } : node)),
    });
    digest = hashGraph(graph);
    ledger.contentDigest = digest;
    replay();
  }
  record('finish', 'succeeded');
  return result('completed');
}

function hashGraph(graph: WorkflowDocument): string {
  return createHash('sha256').update(JSON.stringify(graph)).digest('hex');
}
