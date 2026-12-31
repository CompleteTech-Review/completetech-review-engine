import { createHash } from 'node:crypto';
import {
  WorkflowDocumentSchema,
  replayWorkflowGraph,
  evaluateWorkflowConsensus,
  type WorkflowCompletionLedger,
  type WorkflowConsensusVote,
} from '@ctr/core';
import { validateIndependentVotes, type IndependentVoteSelection } from './independence.js';

type Tier = 'deep' | 'verifier';
type Vote = 'agree' | 'disagree' | 'abstain';
interface SmokeInput {
  document: unknown;
  pr: { title: string; diff: string };
  /** The caller supplies trusted, canonical, resolved selections; never derive these from the document. */
  select: () => readonly IndependentVoteSelection[];
  turn: (input: {
    tier: Tier;
    input: { title: string; diff: string };
  }) => Promise<{ finding: string; vote: Vote }>;
  completionOrder?: readonly Tier[];
  executionMode?: 'sequential' | 'concurrent';
}

/** Offline fixture runner, not an authorization or production execution boundary. */
export async function runIndependentDualSmoke(input: SmokeInput) {
  const doc = WorkflowDocumentSchema.parse(input.document);
  const byId = new Map(doc.nodes.map((node) => [node.id, node]));
  const deep = byId.get('deep');
  const verifier = byId.get('verifier');
  const join = byId.get('consensus');
  const start = byId.get('start');
  const parallel = byId.get('parallel');
  const finish = byId.get('finish');
  const deps = (actual: string[], expected: string[]) =>
    actual.length === expected.length && expected.every((id) => actual.includes(id));
  if (
    doc.key !== 'fixture-independent-dual' ||
    doc.version !== 1 ||
    doc.nodes.length !== 6 ||
    start?.type !== 'trigger' ||
    parallel?.type !== 'parallel_branch' ||
    parallel.config.maxConcurrency !== 2 ||
    !deps(parallel.dependsOn, ['start']) ||
    deep?.type !== 'model_turn' ||
    verifier?.type !== 'model_turn' ||
    deep.config.context !== 'fresh' ||
    verifier.config.context !== 'fresh' ||
    !deps(deep.dependsOn, ['parallel']) ||
    !deps(verifier.dependsOn, ['parallel']) ||
    join?.type !== 'consensus' ||
    join.config.strategy !== 'all' ||
    !deps(join.dependsOn, ['deep', 'verifier']) ||
    finish?.type !== 'finish' ||
    !deps(finish.dependsOn, ['consensus'])
  )
    throw new Error('Invalid independent dual fixture');
  const order: readonly Tier[] = [...(input.completionOrder ?? ['deep', 'verifier'])];
  if (order.length !== 2 || !order.includes('deep') || !order.includes('verifier'))
    throw new Error('Invalid completion order');
  const executionMode = input.executionMode ?? 'sequential';
  if (executionMode !== 'sequential' && executionMode !== 'concurrent')
    throw new Error('Invalid execution mode');
  const checkSelections = () => {
    const selected = input.select();
    if (
      !Array.isArray(selected) ||
      selected.length !== 2 ||
      !selected.some((s) => s?.tier === 'deep') ||
      !selected.some((s) => s?.tier === 'verifier')
    )
      throw new Error('Invalid tier selections');
    const snapshot = selected
      .map(({ tier, modelIdentity, providerFingerprint }) => ({
        tier,
        modelIdentity,
        providerFingerprint,
      }))
      .sort((a, b) => a.tier.localeCompare(b.tier));
    validateIndependentVotes(snapshot, [{ first: 'deep', second: 'verifier' }]);
    return snapshot;
  };
  const initial = checkSelections();
  const digest = createHash('sha256').update(JSON.stringify(doc)).digest('hex');
  const ledger: WorkflowCompletionLedger = {
    key: doc.key,
    version: doc.version,
    contentDigest: digest,
    records: [
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'parallel', status: 'succeeded' },
    ],
  };
  const pr = { title: input.pr.title, diff: input.pr.diff };
  const readVote = (value: unknown): Vote | null => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
    const vote = (value as { vote?: unknown }).vote;
    return vote === 'agree' || vote === 'disagree' || vote === 'abstain' ? vote : null;
  };
  const results = new Map<Tier, { vote: Vote } | null>();
  if (executionMode === 'concurrent') {
    const branches = ['deep', 'verifier'] as const;
    const runTurn = (tier: Tier) => {
      try {
        return Promise.resolve(input.turn({ tier, input: { ...pr } })).then((value) => ({
          raw: value,
          vote: readVote(value),
        }));
      } catch (error) {
        return Promise.reject(error);
      }
    };
    const settled = await Promise.allSettled(branches.map((tier) => runTurn(tier)));
    const current = checkSelections();
    if (JSON.stringify(initial) !== JSON.stringify(current))
      throw new Error('Selections changed during smoke run');
    const [deepResult, verifierResult] = settled;
    if (
      deepResult?.status === 'fulfilled' &&
      verifierResult?.status === 'fulfilled' &&
      deepResult.value.raw !== null &&
      typeof deepResult.value.raw === 'object' &&
      deepResult.value.raw === verifierResult.value.raw
    )
      throw new Error('Shared result object is not allowed in concurrent mode');
    for (const [index, tier] of branches.entries()) {
      const outcome = settled[index];
      results.set(
        tier,
        outcome?.status === 'fulfilled' && outcome.value.vote !== null
          ? { vote: outcome.value.vote }
          : null,
      );
    }
  } else {
    for (const tier of ['deep', 'verifier'] as const) {
      const current = tier === 'deep' ? initial : checkSelections();
      if (JSON.stringify(initial) !== JSON.stringify(current))
        throw new Error('Selections changed during smoke run');
      try {
        const vote = readVote(await input.turn({ tier, input: { ...pr } }));
        results.set(tier, vote === null ? null : { vote });
      } catch {
        results.set(tier, null);
      }
    }
    const current = checkSelections();
    if (JSON.stringify(initial) !== JSON.stringify(current))
      throw new Error('Selections changed during smoke run');
  }
  for (const tier of order)
    ledger.records.push({ nodeId: tier, status: results.get(tier) ? 'succeeded' : 'failed' });
  let graph = replayWorkflowGraph(doc, digest, ledger);
  let consensus: ReturnType<typeof evaluateWorkflowConsensus> | null = null;
  if (graph.ready.includes('consensus')) {
    const finding = {
      id: 'synthetic-finding',
      fingerprint: 'synthetic',
      agentId: 'deep-agent',
      title: 'Synthetic finding',
      body: 'Synthetic evidence',
      severity: 'medium' as const,
      evidenceLevel: 'model_inferred' as const,
      confidence: 0.8,
      file: 'example.ts',
      status: 'open' as const,
      headSha: 'a'.repeat(40),
    };
    const roster = (['deep', 'verifier'] as const).map((tier) => ({
      predecessorId: tier,
      agentId: `${tier}-agent`,
    }));
    const votes: WorkflowConsensusVote[] = order.map((tier) => ({
      predecessorId: tier,
      agentId: `${tier}-agent`,
      findingId: finding.id,
      vote: results.get(tier)!.vote,
    }));
    consensus = evaluateWorkflowConsensus({ node: join, roster, finding, votes });
    ledger.records.push({ nodeId: 'consensus', status: 'succeeded' });
    graph = replayWorkflowGraph(doc, digest, ledger);
  }
  return { graph, consensus };
}
