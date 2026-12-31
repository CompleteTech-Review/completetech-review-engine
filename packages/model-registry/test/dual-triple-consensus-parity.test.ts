import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runIndependentDualSmoke } from '../src/dual-preset.js';
import { runTripleConsensusSmoke } from '../src/triple-consensus-workflow-smoke.js';
import type { IndependentVoteSelection } from '../src/independence.js';

const dualDocument: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-independent-dual-v1.json', import.meta.url),
    'utf8',
  ),
);
const tripleDocument: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-triple-consensus-v1.json', import.meta.url),
    'utf8',
  ),
);

type Vote = 'agree' | 'disagree' | 'abstain';
type DualTier = 'deep' | 'verifier';
type TripleTier = 'deep' | 'verifier' | 'third';
type DualAction = { kind: 'vote'; vote: Vote } | { kind: 'reject'; error: Error };
type TripleAction =
  { kind: 'vote'; vote: Vote } | { kind: 'null' } | { kind: 'reject'; error: Error };

interface PrSnapshot {
  title: string;
  diff: string;
}

const votes: readonly Vote[] = ['agree', 'disagree', 'abstain'];
const dualTiers: readonly DualTier[] = ['deep', 'verifier'];
const tripleTiers: readonly TripleTier[] = ['deep', 'verifier', 'third'];
const codepointTripleTiers: readonly TripleTier[] = ['deep', 'third', 'verifier'];

const dualOrders: readonly (readonly [DualTier, DualTier])[] = [
  ['deep', 'verifier'],
  ['verifier', 'deep'],
];
const allTripleOrders: readonly (readonly [TripleTier, TripleTier, TripleTier])[] = [
  ['deep', 'verifier', 'third'],
  ['deep', 'third', 'verifier'],
  ['verifier', 'deep', 'third'],
  ['verifier', 'third', 'deep'],
  ['third', 'deep', 'verifier'],
  ['third', 'verifier', 'deep'],
];

const corpus: readonly (PrSnapshot & { id: string })[] = [
  { id: 'guard-null', title: 'Guard null input', diff: '+ if (!input) return null;' },
  {
    id: 'bound-retry',
    title: 'Bound retry attempts',
    diff: '+ if (attempts >= 3) throw error;',
  },
];

const dualSelections = (): IndependentVoteSelection[] => [
  { tier: 'deep', modelIdentity: 'model-deep', providerFingerprint: `sha256:${'1'.repeat(64)}` },
  {
    tier: 'verifier',
    modelIdentity: 'model-verifier',
    providerFingerprint: `sha256:${'2'.repeat(64)}`,
  },
];

const tripleSelections = (): IndependentVoteSelection[] => [
  ...dualSelections(),
  { tier: 'third', modelIdentity: 'model-third', providerFingerprint: `sha256:${'3'.repeat(64)}` },
];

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

function countVotes(entries: readonly Vote[]) {
  return {
    agree: entries.filter((v) => v === 'agree').length,
    disagree: entries.filter((v) => v === 'disagree').length,
    abstain: entries.filter((v) => v === 'abstain').length,
    total: entries.length,
  };
}

async function runDualControlled(
  entry: PrSnapshot,
  order: readonly [DualTier, DualTier],
  actions: Record<DualTier, DualAction>,
) {
  const source: PrSnapshot = { title: entry.title, diff: entry.diff };
  const started: DualTier[] = [];
  const seenRefs = new Map<DualTier, PrSnapshot>();
  const seenSnapshots = new Map<DualTier, PrSnapshot>();
  const deferred = Object.fromEntries(
    dualTiers.map((tier) => [tier, createDeferred<{ finding: string; vote: Vote }>()]),
  ) as Record<DualTier, ReturnType<typeof createDeferred<{ finding: string; vote: Vote }>>>;

  const pending = runIndependentDualSmoke({
    document: dualDocument,
    pr: source,
    select: dualSelections,
    completionOrder: order,
    executionMode: 'concurrent',
    turn: ({ tier, input }) => {
      started.push(tier);
      seenRefs.set(tier, input);
      seenSnapshots.set(tier, { title: input.title, diff: input.diff });
      // Mutate caller and callback inputs to verify isolation between turns.
      source.diff = 'mutated-source';
      input.title = `mutated-by-${tier}`;
      return deferred[tier].promise;
    },
  });

  expect(started).toEqual([...dualTiers]);

  for (const tier of order) {
    const action = actions[tier];
    if (action.kind === 'vote')
      deferred[tier].resolve({ finding: `${tier} finding`, vote: action.vote });
    else deferred[tier].reject(action.error);
    await flushMicrotasks();
  }

  const result = await pending;
  return { result, seenRefs, seenSnapshots };
}

async function runTripleControlled(
  entry: PrSnapshot,
  order: readonly [TripleTier, TripleTier, TripleTier],
  actions: Record<TripleTier, TripleAction>,
) {
  const source: PrSnapshot = { title: entry.title, diff: entry.diff };
  const started: TripleTier[] = [];
  const seenRefs = new Map<TripleTier, PrSnapshot>();
  const seenSnapshots = new Map<TripleTier, PrSnapshot>();
  const deferred = Object.fromEntries(
    tripleTiers.map((tier) => [tier, createDeferred<{ vote: Vote } | null>()]),
  ) as Record<TripleTier, ReturnType<typeof createDeferred<{ vote: Vote } | null>>>;

  const pending = runTripleConsensusSmoke({
    document: tripleDocument,
    pr: source,
    select: tripleSelections,
    turn: ({ tier, input }) => {
      started.push(tier);
      seenRefs.set(tier, input);
      seenSnapshots.set(tier, { title: input.title, diff: input.diff });
      source.diff = 'mutated-source';
      input.title = `mutated-by-${tier}`;
      return deferred[tier].promise;
    },
  });

  expect(started).toEqual([...tripleTiers]);

  for (const tier of order) {
    const action = actions[tier];
    if (action.kind === 'vote') deferred[tier].resolve({ vote: action.vote });
    else if (action.kind === 'null') deferred[tier].resolve(null);
    else deferred[tier].reject(action.error);
    await flushMicrotasks();
  }

  const result = await pending;
  return { result, seenRefs, seenSnapshots };
}

function assertSharedTurnsIsolated(
  dualSeenRefs: Map<DualTier, PrSnapshot>,
  dualSeenSnapshots: Map<DualTier, PrSnapshot>,
  tripleSeenRefs: Map<TripleTier, PrSnapshot>,
  tripleSeenSnapshots: Map<TripleTier, PrSnapshot>,
  expected: PrSnapshot,
) {
  expect(dualSeenRefs.get('deep')).not.toBe(dualSeenRefs.get('verifier'));
  expect(tripleSeenRefs.get('deep')).not.toBe(tripleSeenRefs.get('verifier'));
  expect(tripleSeenRefs.get('deep')).not.toBe(tripleSeenRefs.get('third'));
  expect(tripleSeenRefs.get('verifier')).not.toBe(tripleSeenRefs.get('third'));

  expect(dualSeenSnapshots.get('deep')).toEqual(expected);
  expect(dualSeenSnapshots.get('verifier')).toEqual(expected);
  expect(tripleSeenSnapshots.get('deep')).toEqual(expected);
  expect(tripleSeenSnapshots.get('verifier')).toEqual(expected);
  expect(tripleSeenSnapshots.get('third')).toEqual(expected);

  // Shared turns see equivalent isolated PR content across both runners.
  expect(tripleSeenSnapshots.get('deep')).toEqual(dualSeenSnapshots.get('deep'));
  expect(tripleSeenSnapshots.get('verifier')).toEqual(dualSeenSnapshots.get('verifier'));
}

describe('dual and triple consensus parity', () => {
  it('matches every (deep, verifier) vote pair when the third independent vote agrees and keeps graph outcomes separate', async () => {
    for (const [entryIndex, entry] of corpus.entries()) {
      const expectedPr: PrSnapshot = { title: entry.title, diff: entry.diff };
      for (const deepVote of votes) {
        for (const verifierVote of votes) {
          const dualOrder = dualOrders[(entryIndex + votes.indexOf(deepVote)) % dualOrders.length]!;
          const tripleOrder =
            allTripleOrders[
              (entryIndex + votes.indexOf(deepVote) * 3 + votes.indexOf(verifierVote)) %
                allTripleOrders.length
            ]!;

          const dual = await runDualControlled(entry, dualOrder, {
            deep: { kind: 'vote', vote: deepVote },
            verifier: { kind: 'vote', vote: verifierVote },
          });
          const triple = await runTripleControlled(entry, tripleOrder, {
            deep: { kind: 'vote', vote: deepVote },
            verifier: { kind: 'vote', vote: verifierVote },
            third: { kind: 'vote', vote: 'agree' },
          });

          assertSharedTurnsIsolated(
            dual.seenRefs,
            dual.seenSnapshots,
            triple.seenRefs,
            triple.seenSnapshots,
            expectedPr,
          );

          const expectedOutcome =
            deepVote === 'agree' && verifierVote === 'agree' ? 'accepted' : 'unresolved';

          // Consensus parity under the `all` strategy.
          expect(dual.result.consensus?.outcome).toBe(expectedOutcome);
          expect(triple.result.consensus?.outcome).toBe(expectedOutcome);
          expect(dual.result.consensus?.missingPredecessors).toEqual([]);
          expect(triple.result.consensus?.missingPredecessors).toEqual([]);

          const dualCounts = countVotes([deepVote, verifierVote]);
          const tripleCounts = countVotes([deepVote, verifierVote, 'agree']);
          expect(dual.result.consensus?.counts).toEqual(dualCounts);
          expect(triple.result.consensus?.counts).toEqual(tripleCounts);
          expect(triple.result.consensus?.counts).toEqual({
            agree: dualCounts.agree + 1,
            disagree: dualCounts.disagree,
            abstain: dualCounts.abstain,
            total: dualCounts.total + 1,
          });

          expect(dual.result.consensus?.votes).toEqual(
            dualTiers.map((tier) => ({
              predecessorId: tier,
              agentId: `${tier}-agent`,
              findingId: 'synthetic-finding',
              vote: tier === 'deep' ? deepVote : verifierVote,
            })),
          );
          expect(triple.result.consensus?.votes).toEqual(
            codepointTripleTiers.map((tier) => ({
              predecessorId: tier,
              agentId: `${tier}-agent`,
              findingId: 'synthetic-finding',
              vote: tier === 'deep' ? deepVote : tier === 'verifier' ? verifierVote : 'agree',
            })),
          );

          // Fixture-specific graph outcomes stay separate:
          // Dual records the consensus evaluation as succeeded and leaves finish ready
          // even when the consensus outcome is unresolved (not an affirmative vote).
          expect(dual.result.graph).toEqual({
            completed: ['consensus', 'deep', 'parallel', 'start', 'verifier'],
            prevented: [],
            ready: ['finish'],
            waiting: [],
          });

          // Triple ties consensus ledger status to acceptance and executes finish only when accepted.
          if (expectedOutcome === 'accepted') {
            expect(
              triple.result.ledger.records.map(({ nodeId, status }) => [nodeId, status]),
            ).toEqual([
              ['start', 'succeeded'],
              ['parallel', 'succeeded'],
              ...tripleOrder.map((tier) => [tier, 'succeeded']),
              ['consensus', 'succeeded'],
              ['finish', 'succeeded'],
            ]);
            expect(triple.result.graph).toEqual({
              completed: ['consensus', 'deep', 'finish', 'parallel', 'start', 'third', 'verifier'],
              prevented: [],
              ready: [],
              waiting: [],
            });
          } else {
            expect(
              triple.result.ledger.records.map(({ nodeId, status }) => [nodeId, status]),
            ).toEqual([
              ['start', 'succeeded'],
              ['parallel', 'succeeded'],
              ...tripleOrder.map((tier) => [tier, 'succeeded']),
              ['consensus', 'failed'],
            ]);
            expect(triple.result.graph).toEqual({
              completed: ['consensus', 'deep', 'parallel', 'start', 'third', 'verifier'],
              prevented: ['finish'],
              ready: [],
              waiting: [],
            });
          }
        }
      }
    }
  });

  it('prevents accepted consensus when the third vote dissents or abstains', async () => {
    const entry = corpus[0]!;
    const expectedPr: PrSnapshot = { title: entry.title, diff: entry.diff };

    for (const thirdVote of ['disagree', 'abstain'] as const) {
      for (const deepVote of votes) {
        for (const verifierVote of votes) {
          const dualOrder: readonly [DualTier, DualTier] =
            deepVote === 'agree' ? ['verifier', 'deep'] : ['deep', 'verifier'];
          const tripleOrder: readonly [TripleTier, TripleTier, TripleTier] =
            thirdVote === 'disagree'
              ? ['third', 'deep', 'verifier']
              : ['verifier', 'third', 'deep'];

          const dual = await runDualControlled(entry, dualOrder, {
            deep: { kind: 'vote', vote: deepVote },
            verifier: { kind: 'vote', vote: verifierVote },
          });
          const triple = await runTripleControlled(entry, tripleOrder, {
            deep: { kind: 'vote', vote: deepVote },
            verifier: { kind: 'vote', vote: verifierVote },
            third: { kind: 'vote', vote: thirdVote },
          });

          assertSharedTurnsIsolated(
            dual.seenRefs,
            dual.seenSnapshots,
            triple.seenRefs,
            triple.seenSnapshots,
            expectedPr,
          );

          const dualExpected =
            deepVote === 'agree' && verifierVote === 'agree' ? 'accepted' : 'unresolved';
          expect(dual.result.consensus?.outcome).toBe(dualExpected);

          // A dissenting or abstaining third vote always yields unresolved under `all`.
          expect(triple.result.consensus?.outcome).toBe('unresolved');
          expect(triple.result.consensus?.counts).toEqual(
            countVotes([deepVote, verifierVote, thirdVote]),
          );
          expect(
            triple.result.ledger.records.map(({ nodeId, status }) => [nodeId, status]),
          ).toEqual([
            ['start', 'succeeded'],
            ['parallel', 'succeeded'],
            ...tripleOrder.map((tier) => [tier, 'succeeded']),
            ['consensus', 'failed'],
          ]);
          expect(triple.result.graph).toEqual({
            completed: ['consensus', 'deep', 'parallel', 'start', 'third', 'verifier'],
            prevented: ['finish'],
            ready: [],
            waiting: [],
          });
        }
      }
    }
  });

  it('prevents the join when the third result is missing (null) or rejected', async () => {
    const entry = corpus[1]!;
    const expectedPr: PrSnapshot = { title: entry.title, diff: entry.diff };
    const thirdFailures: readonly TripleAction[] = [
      { kind: 'null' },
      { kind: 'reject', error: new Error('synthetic third failure') },
    ];
    const orders: readonly (readonly [TripleTier, TripleTier, TripleTier])[] = [
      ['deep', 'verifier', 'third'],
      ['third', 'deep', 'verifier'],
      ['verifier', 'third', 'deep'],
    ];

    for (const thirdAction of thirdFailures) {
      for (const order of orders) {
        const triple = await runTripleControlled(entry, order, {
          deep: { kind: 'vote', vote: 'agree' },
          verifier: { kind: 'vote', vote: 'agree' },
          third: thirdAction,
        });

        expect(triple.seenRefs.get('deep')).not.toBe(triple.seenRefs.get('verifier'));
        expect(triple.seenSnapshots.get('deep')).toEqual(expectedPr);
        expect(triple.seenSnapshots.get('verifier')).toEqual(expectedPr);
        expect(triple.seenSnapshots.get('third')).toEqual(expectedPr);

        expect(triple.result.consensus).toBeNull();
        expect(triple.result.ledger.records.map(({ nodeId, status }) => [nodeId, status])).toEqual([
          ['start', 'succeeded'],
          ['parallel', 'succeeded'],
          ...order.map((tier) => [tier, tier === 'third' ? 'failed' : 'succeeded']),
        ]);
        expect(triple.result.graph).toEqual({
          completed: ['deep', 'parallel', 'start', 'third', 'verifier'],
          prevented: ['consensus', 'finish'],
          ready: [],
          waiting: [],
        });
      }
    }
  });

  it('prevents the join when a shared branch callback fails in either runner', async () => {
    const entry = corpus[0]!;
    const expectedPr: PrSnapshot = { title: entry.title, diff: entry.diff };

    for (const failedTier of dualTiers) {
      for (const dualOrder of dualOrders) {
        const dual = await runDualControlled(entry, dualOrder, {
          deep:
            failedTier === 'deep'
              ? { kind: 'reject', error: new Error('deep failed') }
              : { kind: 'vote', vote: 'agree' },
          verifier:
            failedTier === 'verifier'
              ? { kind: 'reject', error: new Error('verifier failed') }
              : { kind: 'vote', vote: 'agree' },
        });
        const tripleOrder: readonly [TripleTier, TripleTier, TripleTier] =
          failedTier === 'deep' ? ['deep', 'third', 'verifier'] : ['third', 'verifier', 'deep'];
        const triple = await runTripleControlled(entry, tripleOrder, {
          deep:
            failedTier === 'deep'
              ? { kind: 'reject', error: new Error('deep failed') }
              : { kind: 'vote', vote: 'agree' },
          verifier:
            failedTier === 'verifier'
              ? { kind: 'reject', error: new Error('verifier failed') }
              : { kind: 'vote', vote: 'agree' },
          third: { kind: 'vote', vote: 'agree' },
        });

        assertSharedTurnsIsolated(
          dual.seenRefs,
          dual.seenSnapshots,
          triple.seenRefs,
          triple.seenSnapshots,
          expectedPr,
        );

        expect(dual.result.consensus).toBeNull();
        expect(dual.result.graph.prevented).toEqual(['consensus', 'finish']);
        expect(dual.result.graph.ready).toEqual([]);
        expect(dual.result.graph.waiting).toEqual([]);

        expect(triple.result.consensus).toBeNull();
        expect(triple.result.graph.prevented).toEqual(['consensus', 'finish']);
        expect(triple.result.graph.ready).toEqual([]);
        expect(triple.result.graph.waiting).toEqual([]);
        expect(triple.result.ledger.records.map(({ nodeId, status }) => [nodeId, status])).toEqual([
          ['start', 'succeeded'],
          ['parallel', 'succeeded'],
          ...tripleOrder.map((tier) => [tier, tier === failedTier ? 'failed' : 'succeeded']),
        ]);
      }
    }
  });

  it('keeps verdict and graph outcomes invariant across all settlement orders while recording distinct triple traces', async () => {
    const entry = corpus[1]!;
    const cases: readonly {
      name: string;
      actions: Record<TripleTier, TripleAction>;
    }[] = [
      {
        name: 'all-agree',
        actions: {
          deep: { kind: 'vote', vote: 'agree' },
          verifier: { kind: 'vote', vote: 'agree' },
          third: { kind: 'vote', vote: 'agree' },
        },
      },
      {
        name: 'third-disagree',
        actions: {
          deep: { kind: 'vote', vote: 'agree' },
          verifier: { kind: 'vote', vote: 'agree' },
          third: { kind: 'vote', vote: 'disagree' },
        },
      },
      {
        name: 'third-reject',
        actions: {
          deep: { kind: 'vote', vote: 'agree' },
          verifier: { kind: 'vote', vote: 'agree' },
          third: { kind: 'reject', error: new Error('third unavailable') },
        },
      },
    ];

    for (const testCase of cases) {
      const outcomes: { consensus: unknown; graph: unknown }[] = [];
      const traces = new Set<string>();

      for (const order of allTripleOrders) {
        const { result } = await runTripleControlled(entry, order, testCase.actions);
        const trace = result.ledger.records.map(({ nodeId, status }) => [nodeId, status]);
        traces.add(JSON.stringify(trace));
        outcomes.push({ consensus: result.consensus, graph: result.graph });
      }

      expect(traces.size).toBe(allTripleOrders.length);
      for (const outcome of outcomes) expect(outcome).toEqual(outcomes[0]);
    }
  });
});
