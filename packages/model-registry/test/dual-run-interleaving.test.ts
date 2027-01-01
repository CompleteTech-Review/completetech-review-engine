import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runIndependentDualSmoke } from '../src/dual-preset.js';
import type { IndependentVoteSelection } from '../src/independence.js';

const document: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-independent-dual-v1.json', import.meta.url),
    'utf8',
  ),
);

type Tier = 'deep' | 'verifier';
type TurnResult = { finding: string; vote: 'agree' | 'disagree' | 'abstain' };
type Pr = { title: string; diff: string };

function selections(prefix: string): IndependentVoteSelection[] {
  const first = prefix.charCodeAt(0).toString(16).padStart(2, '0');
  const second = (prefix.charCodeAt(1) + 1).toString(16).padStart(2, '0');
  return [
    {
      tier: 'deep',
      modelIdentity: `${prefix}-deep`,
      providerFingerprint: `sha256:${first.repeat(32)}`,
    },
    {
      tier: 'verifier',
      modelIdentity: `${prefix}-verifier`,
      providerFingerprint: `sha256:${second.repeat(32)}`,
    },
  ];
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const prA: Pr = { title: 'PR alpha marker', diff: '+ const alphaOnly = 1;' };
const prB: Pr = { title: 'PR beta marker', diff: '+ const betaOnly = 2;' };

describe('independent dual runs interleaved across reviews', () => {
  it('isolates callback inputs and matches isolated graphs and consensus under opposite completion orders', async () => {
    const pending: Record<
      'A' | 'B',
      Record<Tier, ReturnType<typeof createDeferred<TurnResult>>>
    > = {
      A: { deep: createDeferred<TurnResult>(), verifier: createDeferred<TurnResult>() },
      B: { deep: createDeferred<TurnResult>(), verifier: createDeferred<TurnResult>() },
    };
    const seen: { review: 'A' | 'B'; tier: Tier; input: Pr }[] = [];
    const start = (review: 'A' | 'B', pr: Pr, pair: IndependentVoteSelection[]) =>
      runIndependentDualSmoke({
        document,
        pr,
        select: () => pair,
        executionMode: 'concurrent',
        turn: ({ tier, input }) => {
          seen.push({ review, tier, input: { ...input } });
          return pending[review][tier].promise;
        },
      });

    const runA = start('A', prA, selections('aa'));
    const runB = start('B', prB, selections('bb'));
    expect(seen.map(({ review, tier }) => [review, tier])).toEqual([
      ['A', 'deep'],
      ['A', 'verifier'],
      ['B', 'deep'],
      ['B', 'verifier'],
    ]);

    // A's deep and B's verifier finish first; then complete the opposite branches.
    pending.A.deep.resolve({ finding: 'alpha deep', vote: 'agree' });
    pending.B.verifier.resolve({ finding: 'beta verifier', vote: 'agree' });
    await Promise.resolve();
    pending.B.deep.resolve({ finding: 'beta deep', vote: 'disagree' });
    pending.A.verifier.resolve({ finding: 'alpha verifier', vote: 'disagree' });

    const [actualA, actualB] = await Promise.all([runA, runB]);
    expect(seen).toEqual([
      { review: 'A', tier: 'deep', input: prA },
      { review: 'A', tier: 'verifier', input: prA },
      { review: 'B', tier: 'deep', input: prB },
      { review: 'B', tier: 'verifier', input: prB },
    ]);

    const isolated = async (
      pr: Pr,
      votes: Record<Tier, TurnResult>,
      pair: IndependentVoteSelection[],
    ) =>
      runIndependentDualSmoke({
        document,
        pr,
        select: () => pair,
        executionMode: 'concurrent',
        turn: async ({ tier, input }) => {
          expect(input).toEqual(pr);
          return votes[tier];
        },
      });
    const [referenceA, referenceB] = await Promise.all([
      isolated(
        prA,
        {
          deep: { finding: 'alpha deep', vote: 'agree' },
          verifier: { finding: 'alpha verifier', vote: 'disagree' },
        },
        selections('aa'),
      ),
      isolated(
        prB,
        {
          deep: { finding: 'beta deep', vote: 'disagree' },
          verifier: { finding: 'beta verifier', vote: 'agree' },
        },
        selections('bb'),
      ),
    ]);
    expect(actualA).toEqual(referenceA);
    expect(actualB).toEqual(referenceB);
    expect(
      actualA.consensus?.votes.map(({ predecessorId, vote }) => [predecessorId, vote]),
    ).toEqual([
      ['deep', 'agree'],
      ['verifier', 'disagree'],
    ]);
    expect(
      actualB.consensus?.votes.map(({ predecessorId, vote }) => [predecessorId, vote]),
    ).toEqual([
      ['deep', 'disagree'],
      ['verifier', 'agree'],
    ]);
  });

  it('rejects selection drift in one interleaved run while its neighbor succeeds, and records a branch failure control', async () => {
    const pending = {
      A: { deep: createDeferred<TurnResult>(), verifier: createDeferred<TurnResult>() },
      B: { deep: createDeferred<TurnResult>(), verifier: createDeferred<TurnResult>() },
    };
    let driftA = false;
    const pairA = selections('cc');
    const pairB = selections('dd');
    const seen: { review: 'A' | 'B'; tier: Tier; input: Pr }[] = [];
    const run = (review: 'A' | 'B', pr: Pr) =>
      runIndependentDualSmoke({
        document,
        pr,
        select: () =>
          review === 'A' && driftA ? selections('ee') : review === 'A' ? pairA : pairB,
        executionMode: 'concurrent',
        turn: ({ tier, input }) => {
          seen.push({ review, tier, input: { ...input } });
          return pending[review][tier].promise;
        },
      });
    const runA = run('A', prA);
    const runB = run('B', prB);

    pending.A.deep.resolve({ finding: 'alpha deep', vote: 'agree' });
    pending.B.verifier.resolve({ finding: 'beta verifier', vote: 'agree' });
    await Promise.resolve();
    driftA = true;
    pending.B.deep.resolve({ finding: 'beta deep', vote: 'disagree' });
    pending.A.verifier.resolve({ finding: 'alpha verifier', vote: 'agree' });

    await expect(runA).rejects.toThrow('Selections changed during smoke run');
    const resultB = await runB;
    expect(resultB.graph.ready).toEqual(['finish']);
    expect(
      resultB.consensus?.votes.map(({ predecessorId, vote }) => [predecessorId, vote]),
    ).toEqual([
      ['deep', 'disagree'],
      ['verifier', 'agree'],
    ]);
    expect(seen).toEqual([
      { review: 'A', tier: 'deep', input: prA },
      { review: 'A', tier: 'verifier', input: prA },
      { review: 'B', tier: 'deep', input: prB },
      { review: 'B', tier: 'verifier', input: prB },
    ]);

    const failDeep = createDeferred<TurnResult>();
    const controlVerifier = createDeferred<TurnResult>();
    const failedRun = runIndependentDualSmoke({
      document,
      pr: prA,
      select: () => selections('ff'),
      executionMode: 'concurrent',
      turn: ({ tier }) => (tier === 'deep' ? failDeep.promise : controlVerifier.promise),
    });
    failDeep.reject(new Error('synthetic branch failure'));
    controlVerifier.resolve({ finding: 'control verifier', vote: 'agree' });
    const failed = await failedRun;
    expect(failed.consensus).toBeNull();
    expect(failed.graph.prevented).toEqual(['consensus', 'finish']);
  });
});
