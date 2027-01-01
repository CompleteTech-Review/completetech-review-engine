import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { runIndependentDualSmoke } from '../src/dual-preset.js';
import type { IndependentVoteSelection } from '../src/independence.js';

const document: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-independent-dual-v1.json', import.meta.url),
    'utf8',
  ),
);
const corpus = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/dual-abstention-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as {
  cases: {
    id: string;
    votes: Record<'deep' | 'verifier', 'agree' | 'disagree' | 'abstain'>;
    expected: {
      outcome: 'accepted' | 'unresolved';
      counts: { agree: number; disagree: number; abstain: number; total: number };
    };
  }[];
};
const selections: IndependentVoteSelection[] = [
  {
    tier: 'deep',
    modelIdentity: 'synthetic-deep-v1',
    providerFingerprint: `sha256:${'a'.repeat(64)}`,
  },
  {
    tier: 'verifier',
    modelIdentity: 'synthetic-verifier-v1',
    providerFingerprint: `sha256:${'b'.repeat(64)}`,
  },
];
const pr = { title: 'Synthetic corpus input', diff: '+ return input ?? null;' };

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('dual abstention corpus replay', () => {
  it.each(corpus.cases)(
    '$id keeps settlement order independent of ledger order and matches all-strategy consensus',
    async ({ votes, expected }) => {
      for (const [firstToSettle, ledgerOrder] of [
        ['deep', ['verifier', 'deep']],
        ['verifier', ['deep', 'verifier']],
      ] as const) {
        const turns = {
          deep: deferred<{ finding: string; vote: (typeof votes)['deep'] }>(),
          verifier: deferred<{ finding: string; vote: (typeof votes)['verifier'] }>(),
        };
        const started: string[] = [];
        const run = runIndependentDualSmoke({
          document,
          pr,
          select: () => selections,
          executionMode: 'concurrent',
          completionOrder: ledgerOrder,
          turn: ({ tier }) => {
            started.push(tier);
            return turns[tier].promise;
          },
        });
        expect(started).toEqual(['deep', 'verifier']);
        turns[firstToSettle].resolve({
          finding: `${firstToSettle} synthetic finding`,
          vote: votes[firstToSettle],
        });
        await Promise.resolve();
        const second = firstToSettle === 'deep' ? 'verifier' : 'deep';
        turns[second].resolve({ finding: `${second} synthetic finding`, vote: votes[second] });

        const result = await run;
        expect(result.consensus).toMatchObject({
          findingId: 'synthetic-finding',
          outcome: expected.outcome,
          counts: expected.counts,
          missingPredecessors: [],
          reproducedBlocker: false,
          decision: {
            outcome: 'non_blocking',
            blocking: false,
            voteSummary: expected.counts,
            voteSummaries: [{ findingId: 'synthetic-finding', ...expected.counts }],
          },
        });
        expect(result.consensus?.votes).toEqual([
          {
            predecessorId: 'deep',
            agentId: 'deep-agent',
            findingId: 'synthetic-finding',
            vote: votes.deep,
          },
          {
            predecessorId: 'verifier',
            agentId: 'verifier-agent',
            findingId: 'synthetic-finding',
            vote: votes.verifier,
          },
        ]);
        expect(result.graph.completed).toEqual([
          'consensus',
          'deep',
          'parallel',
          'start',
          'verifier',
        ]);
        expect(result.graph.ready).toEqual(['finish']);
        expect(result.graph.prevented).toEqual([]);
      }
    },
  );

  it('rejects a shared-vendor selection before either concurrent turn starts', async () => {
    const invalid = [
      selections[0]!,
      { ...selections[1]!, providerFingerprint: selections[0]!.providerFingerprint },
    ];
    const turn = vi.fn(async () => ({ finding: 'synthetic', vote: 'agree' as const }));
    await expect(
      runIndependentDualSmoke({
        document,
        pr,
        select: () => invalid,
        executionMode: 'concurrent',
        turn,
      }),
    ).rejects.toThrow();
    expect(turn).not.toHaveBeenCalled();
  });

  it('distinguishes a failed turn from an explicit abstention', async () => {
    const createTurn = () => {
      let resolve!: (value: { finding: string; vote: 'agree' | 'disagree' | 'abstain' }) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<{ finding: string; vote: 'agree' | 'disagree' | 'abstain' }>(
        (res, rej) => {
          resolve = res;
          reject = rej;
        },
      );
      return { promise, resolve, reject };
    };
    const deep = createTurn();
    const verifier = createTurn();
    const run = runIndependentDualSmoke({
      document,
      pr,
      select: () => selections,
      executionMode: 'concurrent',
      turn: ({ tier }) => (tier === 'deep' ? deep.promise : verifier.promise),
    });
    deep.reject(new Error('synthetic failed turn'));
    verifier.resolve({ finding: 'verifier synthetic finding', vote: 'abstain' });
    const result = await run;

    expect(result.consensus).toBeNull();
    expect(result.graph.completed).toEqual(['deep', 'parallel', 'start', 'verifier']);
    expect(result.graph.ready).toEqual([]);
    expect(result.graph.prevented).toEqual(['consensus', 'finish']);
  });
});
