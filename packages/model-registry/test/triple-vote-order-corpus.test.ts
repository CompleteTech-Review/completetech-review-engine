import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runTripleConsensusSmoke } from '../src/triple-consensus-workflow-smoke.js';
import type { IndependentVoteSelection } from '../src/independence.js';

const document: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-triple-consensus-v1.json', import.meta.url),
    'utf8',
  ),
);

const tiers = ['deep', 'verifier', 'third'] as const;
type Tier = (typeof tiers)[number];
type Vote = 'agree' | 'disagree' | 'abstain';
type BranchAction = { kind: 'vote'; vote: Vote } | { kind: 'reject'; error: Error };

const codepointOrder: readonly Tier[] = ['deep', 'third', 'verifier'];
const allOrders: readonly (readonly [Tier, Tier, Tier])[] = [
  ['deep', 'verifier', 'third'],
  ['deep', 'third', 'verifier'],
  ['verifier', 'deep', 'third'],
  ['verifier', 'third', 'deep'],
  ['third', 'deep', 'verifier'],
  ['third', 'verifier', 'deep'],
];

const pr = { title: 'Guard input', diff: '+ if (!input) return null;' };

const select = (): IndependentVoteSelection[] =>
  tiers.map((tier, index) => ({
    tier,
    modelIdentity: `fixed-model-${index}`,
    providerFingerprint: `sha256:${String(index + 1).repeat(64)}`,
  }));

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flushMicrotasks = () => new Promise<void>((resolve) => setImmediate(resolve));

async function runWithOrder(
  order: readonly [Tier, Tier, Tier],
  actions: Record<Tier, BranchAction>,
) {
  const started: Tier[] = [];
  const deferred = Object.fromEntries(
    tiers.map((tier) => [tier, createDeferred<{ vote: Vote } | null>()]),
  ) as Record<Tier, ReturnType<typeof createDeferred<{ vote: Vote } | null>>>;

  const pending = runTripleConsensusSmoke({
    document,
    pr,
    select,
    turn: ({ tier, input }) => {
      expect(input).toEqual(pr);
      started.push(tier);
      return deferred[tier].promise;
    },
  });

  // Confirm every independent branch started before any callback settles.
  expect(started).toEqual([...tiers]);

  for (const tier of order) {
    const action = actions[tier];
    if (action.kind === 'vote') deferred[tier].resolve({ vote: action.vote });
    else deferred[tier].reject(action.error);
    await flushMicrotasks();
  }

  return pending;
}

describe('triple consensus vote completion order corpus', () => {
  it('agrees in every completion order while recording settlement order separately', async () => {
    const verdicts: {
      consensus: unknown;
      graph: unknown;
    }[] = [];
    const traces = new Set<string>();

    for (const order of allOrders) {
      const result = await runWithOrder(order, {
        deep: { kind: 'vote', vote: 'agree' },
        verifier: { kind: 'vote', vote: 'agree' },
        third: { kind: 'vote', vote: 'agree' },
      });

      // Settlement-order completion trace.
      const records = result.ledger.records.map(({ nodeId, status }) => [nodeId, status]);
      expect(records).toEqual([
        ['start', 'succeeded'],
        ['parallel', 'succeeded'],
        ...order.map((tier) => [tier, 'succeeded']),
        ['consensus', 'succeeded'],
        ['finish', 'succeeded'],
      ]);
      traces.add(JSON.stringify(records));

      // Predecessor attribution and vote counts.
      expect(result.consensus?.outcome).toBe('accepted');
      expect(result.consensus?.missingPredecessors).toEqual([]);
      expect(result.consensus?.counts).toEqual({ agree: 3, disagree: 0, abstain: 0, total: 3 });
      expect(result.consensus?.votes).toEqual(
        codepointOrder.map((tier) => ({
          predecessorId: tier,
          agentId: `${tier}-agent`,
          findingId: 'synthetic-finding',
          vote: 'agree',
        })),
      );

      // Finish eligibility.
      expect(result.graph).toEqual({
        completed: ['consensus', 'deep', 'finish', 'parallel', 'start', 'third', 'verifier'],
        prevented: [],
        ready: [],
        waiting: [],
      });

      verdicts.push({ consensus: result.consensus, graph: result.graph });
    }

    expect(traces.size).toBe(allOrders.length);
    for (const verdict of verdicts) expect(verdict).toEqual(verdicts[0]);
  });

  it('keeps one dissent unresolved across all six orders and attributes each rotated branch', async () => {
    const byDissenter = new Map<Tier, unknown>();

    for (const dissenter of tiers) {
      const verdicts: { consensus: unknown; graph: unknown }[] = [];
      const traces = new Set<string>();

      for (const order of allOrders) {
        const actions = Object.fromEntries(
          tiers.map((tier) => [
            tier,
            { kind: 'vote' as const, vote: tier === dissenter ? 'disagree' : 'agree' },
          ]),
        ) as Record<Tier, BranchAction>;
        const result = await runWithOrder(order, actions);

        // Settlement-order completion trace.
        const records = result.ledger.records.map(({ nodeId, status }) => [nodeId, status]);
        expect(records).toEqual([
          ['start', 'succeeded'],
          ['parallel', 'succeeded'],
          ...order.map((tier) => [tier, 'succeeded']),
          ['consensus', 'failed'],
        ]);
        traces.add(JSON.stringify(records));

        // Predecessor attribution and vote counts.
        expect(result.consensus?.outcome).toBe('unresolved');
        expect(result.consensus?.missingPredecessors).toEqual([]);
        expect(result.consensus?.counts).toEqual({ agree: 2, disagree: 1, abstain: 0, total: 3 });
        expect(result.consensus?.votes).toEqual(
          codepointOrder.map((tier) => ({
            predecessorId: tier,
            agentId: `${tier}-agent`,
            findingId: 'synthetic-finding',
            vote: tier === dissenter ? 'disagree' : 'agree',
          })),
        );

        // Finish eligibility.
        expect(result.graph).toEqual({
          completed: ['consensus', 'deep', 'parallel', 'start', 'third', 'verifier'],
          prevented: ['finish'],
          ready: [],
          waiting: [],
        });

        verdicts.push({ consensus: result.consensus, graph: result.graph });
      }

      expect(traces.size).toBe(allOrders.length);
      for (const verdict of verdicts) expect(verdict).toEqual(verdicts[0]);
      byDissenter.set(dissenter, verdicts[0]?.consensus);
    }

    // Rotating the dissenting branch must change predecessor attribution.
    expect(byDissenter.get('deep')).not.toEqual(byDissenter.get('verifier'));
    expect(byDissenter.get('deep')).not.toEqual(byDissenter.get('third'));
    expect(byDissenter.get('verifier')).not.toEqual(byDissenter.get('third'));
  });

  it('keeps one abstention unresolved across all six orders and attributes each rotated branch', async () => {
    const byAbstainer = new Map<Tier, unknown>();

    for (const abstainer of tiers) {
      const verdicts: { consensus: unknown; graph: unknown }[] = [];
      const traces = new Set<string>();

      for (const order of allOrders) {
        const actions = Object.fromEntries(
          tiers.map((tier) => [
            tier,
            { kind: 'vote' as const, vote: tier === abstainer ? 'abstain' : 'agree' },
          ]),
        ) as Record<Tier, BranchAction>;
        const result = await runWithOrder(order, actions);

        // Settlement-order completion trace.
        const records = result.ledger.records.map(({ nodeId, status }) => [nodeId, status]);
        expect(records).toEqual([
          ['start', 'succeeded'],
          ['parallel', 'succeeded'],
          ...order.map((tier) => [tier, 'succeeded']),
          ['consensus', 'failed'],
        ]);
        traces.add(JSON.stringify(records));

        // Predecessor attribution and vote counts.
        expect(result.consensus?.outcome).toBe('unresolved');
        expect(result.consensus?.missingPredecessors).toEqual([]);
        expect(result.consensus?.counts).toEqual({ agree: 2, disagree: 0, abstain: 1, total: 3 });
        expect(result.consensus?.votes).toEqual(
          codepointOrder.map((tier) => ({
            predecessorId: tier,
            agentId: `${tier}-agent`,
            findingId: 'synthetic-finding',
            vote: tier === abstainer ? 'abstain' : 'agree',
          })),
        );

        // Finish eligibility.
        expect(result.graph).toEqual({
          completed: ['consensus', 'deep', 'parallel', 'start', 'third', 'verifier'],
          prevented: ['finish'],
          ready: [],
          waiting: [],
        });

        verdicts.push({ consensus: result.consensus, graph: result.graph });
      }

      expect(traces.size).toBe(allOrders.length);
      for (const verdict of verdicts) expect(verdict).toEqual(verdicts[0]);
      byAbstainer.set(abstainer, verdicts[0]?.consensus);
    }

    expect(byAbstainer.get('deep')).not.toEqual(byAbstainer.get('verifier'));
    expect(byAbstainer.get('deep')).not.toEqual(byAbstainer.get('third'));
    expect(byAbstainer.get('verifier')).not.toEqual(byAbstainer.get('third'));
  });

  it('prevents consensus and finish across all six orders when any branch fails', async () => {
    for (const failedBranch of tiers) {
      const verdicts: { consensus: unknown; graph: unknown }[] = [];
      const traces = new Set<string>();

      for (const order of allOrders) {
        const actions = Object.fromEntries(
          tiers.map((tier) => [
            tier,
            tier === failedBranch
              ? { kind: 'reject' as const, error: new Error(`branch failed: ${tier}`) }
              : { kind: 'vote' as const, vote: 'agree' },
          ]),
        ) as Record<Tier, BranchAction>;
        const result = await runWithOrder(order, actions);

        // Settlement-order completion trace.
        const records = result.ledger.records.map(({ nodeId, status }) => [nodeId, status]);
        expect(records).toEqual([
          ['start', 'succeeded'],
          ['parallel', 'succeeded'],
          ...order.map((tier) => [tier, tier === failedBranch ? 'failed' : 'succeeded']),
        ]);
        traces.add(JSON.stringify(records));

        // No consensus verdict is produced when a branch fails.
        expect(result.consensus).toBeNull();

        // Finish eligibility (consensus and finish are both prevented).
        expect(result.graph).toEqual({
          completed: ['deep', 'parallel', 'start', 'third', 'verifier'],
          prevented: ['consensus', 'finish'],
          ready: [],
          waiting: [],
        });

        verdicts.push({ consensus: result.consensus, graph: result.graph });
      }

      expect(traces.size).toBe(allOrders.length);
      for (const verdict of verdicts) expect(verdict).toEqual(verdicts[0]);
    }
  });
});
