import { createHash } from 'node:crypto';
import {
  WorkflowDocumentSchema,
  replayWorkflowGraph,
  evaluateWorkflowConsensus,
  type WorkflowCompletionLedger,
  type WorkflowConsensusVote,
} from '@ctr/core';
import { validateIndependentVotes, type IndependentVoteSelection } from './independence.js';
import { runWithTurnDeadline } from './smoke-turn-deadline.js';

const tiers = ['deep', 'verifier', 'third'] as const;
type Tier = (typeof tiers)[number];
type Vote = 'agree' | 'disagree' | 'abstain';
interface SmokeInput {
  document: unknown;
  pr: { title: string; diff: string };
  /** Trusted canonical selections, resolved by the caller, not from the document. */
  select: () => readonly IndependentVoteSelection[];
  turn: (input: {
    tier: Tier;
    input: { title: string; diff: string };
  }) => Promise<{ vote: Vote } | null>;
}

/** Synthetic offline fixture only; this is not an authorization or execution boundary. */
export async function runTripleConsensusSmoke(input: SmokeInput) {
  const doc = WorkflowDocumentSchema.parse(input.document);
  const byId = new Map(doc.nodes.map((node) => [node.id, node]));
  const start = byId.get('start');
  const parallel = byId.get('parallel');
  const join = byId.get('consensus');
  const finish = byId.get('finish');
  const deps = (actual: string[], expected: readonly string[]) =>
    actual.length === expected.length && expected.every((id) => actual.includes(id));
  if (
    doc.key !== 'fixture-triple-consensus' ||
    doc.version !== 1 ||
    doc.nodes.length !== 7 ||
    start?.type !== 'trigger' ||
    !deps(start.dependsOn, []) ||
    parallel?.type !== 'parallel_branch' ||
    parallel.config.maxConcurrency !== 3 ||
    !deps(parallel.dependsOn, ['start']) ||
    tiers.some((tier) => {
      const node = byId.get(tier);
      return (
        node?.type !== 'model_turn' ||
        node.config.context !== 'fresh' ||
        !deps(node.dependsOn, ['parallel'])
      );
    }) ||
    join?.type !== 'consensus' ||
    join.config.strategy !== 'all' ||
    !deps(join.dependsOn, tiers) ||
    finish?.type !== 'finish' ||
    !deps(finish.dependsOn, ['consensus'])
  )
    throw new Error('Invalid triple consensus fixture');
  const checkSelections = () => {
    const selected = input.select();
    if (!Array.isArray(selected) || selected.length !== tiers.length)
      throw new Error('Invalid tier selections');
    const snapshot: IndependentVoteSelection[] = [];
    for (let i = 0; i < tiers.length; i += 1) {
      const entry = selected[i];
      if (!entry || typeof entry !== 'object') throw new Error('Invalid tier selections');
      const { tier, modelIdentity, providerFingerprint } = entry;
      snapshot.push({ tier, modelIdentity, providerFingerprint });
    }
    const seenTiers = new Set<string>();
    for (const entry of snapshot) {
      if (!tiers.includes(entry.tier as Tier) || seenTiers.has(entry.tier))
        throw new Error('Invalid tier selections');
      seenTiers.add(entry.tier);
    }
    if (seenTiers.size !== tiers.length) throw new Error('Invalid tier selections');
    snapshot.sort((a, b) => a.tier.localeCompare(b.tier));
    validateIndependentVotes(snapshot, [
      { first: 'deep', second: 'verifier' },
      { first: 'deep', second: 'third' },
      { first: 'verifier', second: 'third' },
    ]);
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
  const timeouts = new Map<Tier, number>();
  for (const tier of tiers) {
    const node = byId.get(tier);
    if (node?.type === 'model_turn') {
      timeouts.set(tier, node.config.timeoutMs);
    }
  }
  const pr = { title: input.pr.title, diff: input.pr.diff };
  const results = new Map<Tier, { raw: object; vote: Vote }>();
  await Promise.all(
    tiers.map(async (tier) => {
      try {
        const result = await runWithTurnDeadline(
          () => input.turn({ tier, input: { ...pr } }),
          timeouts.get(tier)!,
          tier,
        );
        const raw = result !== null && typeof result === 'object' ? result : null;
        const vote = raw?.vote;
        if (raw && (vote === 'agree' || vote === 'disagree' || vote === 'abstain')) {
          results.set(tier, { raw, vote });
          ledger.records.push({ nodeId: tier, status: 'succeeded' });
        } else ledger.records.push({ nodeId: tier, status: 'failed' });
      } catch {
        ledger.records.push({ nodeId: tier, status: 'failed' });
      }
    }),
  );
  const current = checkSelections();
  if (JSON.stringify(initial) !== JSON.stringify(current))
    throw new Error('Selections changed during smoke run');
  const seenResults = new Set<object>();
  for (const { raw } of results.values()) {
    if (seenResults.has(raw))
      throw new Error('Shared result object is not allowed in triple consensus smoke');
    seenResults.add(raw);
  }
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
    const roster = tiers.map((tier) => ({ predecessorId: tier, agentId: `${tier}-agent` }));
    const votes: WorkflowConsensusVote[] = tiers.map((tier) => ({
      predecessorId: tier,
      agentId: `${tier}-agent`,
      findingId: finding.id,
      vote: results.get(tier)!.vote,
    }));
    consensus = evaluateWorkflowConsensus({ node: join, roster, finding, votes });
    ledger.records.push({
      nodeId: 'consensus',
      status: consensus.outcome === 'accepted' ? 'succeeded' : 'failed',
    });
    graph = replayWorkflowGraph(doc, digest, ledger);
    if (graph.ready.includes('finish')) {
      ledger.records.push({ nodeId: 'finish', status: 'succeeded' });
      graph = replayWorkflowGraph(doc, digest, ledger);
    }
  }
  return { ledger, graph, consensus };
}
