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
const selections = (): IndependentVoteSelection[] => [
  { tier: 'deep', modelIdentity: 'model-a', providerFingerprint: `sha256:${'a'.repeat(64)}` },
  { tier: 'verifier', modelIdentity: 'model-b', providerFingerprint: `sha256:${'b'.repeat(64)}` },
];
const pr = { title: 'Guard empty input', diff: '+ if (!input) return null;' };

type TurnResult = { finding: string; vote: 'agree' | 'disagree' | 'abstain' };

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('independent dual concurrent overlap', () => {
  it('dispatches both turns concurrently before either settles and produces identical consensus in both resolution orders', async () => {
    const runWithOrder = async (resolveFirst: 'deep' | 'verifier') => {
      const deep = createDeferred<TurnResult>();
      const verifier = createDeferred<TurnResult>();
      const started: string[] = [];
      const seen: (typeof pr)[] = [];
      const turn = vi.fn(({ tier, input }: { tier: 'deep' | 'verifier'; input: typeof pr }) => {
        started.push(tier);
        seen.push({ ...input });
        input.title = `mutated by ${tier}`;
        return tier === 'deep' ? deep.promise : verifier.promise;
      });

      const run = runIndependentDualSmoke({
        document,
        pr,
        select: selections,
        turn,
        executionMode: 'concurrent',
      });

      expect(started).toEqual(['deep', 'verifier']);
      expect(turn).toHaveBeenCalledTimes(2);
      expect(seen).toEqual([pr, pr]);

      if (resolveFirst === 'deep') {
        deep.resolve({ finding: 'deep private finding', vote: 'agree' });
        await Promise.resolve();
        verifier.resolve({ finding: 'verifier private finding', vote: 'agree' });
      } else {
        verifier.resolve({ finding: 'verifier private finding', vote: 'agree' });
        await Promise.resolve();
        deep.resolve({ finding: 'deep private finding', vote: 'agree' });
      }

      return run;
    };

    const deepFirst = await runWithOrder('deep');
    const verifierFirst = await runWithOrder('verifier');

    expect(deepFirst).toEqual(verifierFirst);
    expect(deepFirst.consensus?.outcome).toBe('accepted');
    expect(deepFirst.graph.ready).toEqual(['finish']);
  });

  it('preserves disagreement when concurrent branches return differing votes', async () => {
    const deep = createDeferred<TurnResult>();
    const verifier = createDeferred<TurnResult>();
    const run = runIndependentDualSmoke({
      document,
      pr,
      select: selections,
      executionMode: 'concurrent',
      turn: ({ tier }) => (tier === 'deep' ? deep.promise : verifier.promise),
    });

    verifier.resolve({ finding: 'verifier finding', vote: 'disagree' });
    await Promise.resolve();
    deep.resolve({ finding: 'deep finding', vote: 'agree' });

    const result = await run;
    expect(result.consensus?.outcome).toBe('unresolved');
    expect(result.consensus?.votes.map(({ predecessorId, vote }) => [predecessorId, vote])).toEqual(
      [
        ['deep', 'agree'],
        ['verifier', 'disagree'],
      ],
    );
  });

  it('prevents consensus and finish after a required concurrent turn fails', async () => {
    const deep = createDeferred<TurnResult>();
    const verifier = createDeferred<TurnResult>();
    const run = runIndependentDualSmoke({
      document,
      pr,
      select: selections,
      executionMode: 'concurrent',
      turn: ({ tier }) => (tier === 'deep' ? deep.promise : verifier.promise),
    });

    deep.reject(new Error('synthetic failure'));
    await Promise.resolve();
    verifier.resolve({ finding: 'verifier finding', vote: 'agree' });

    const result = await run;
    expect(result.consensus).toBeNull();
    expect(result.graph.prevented).toEqual(['consensus', 'finish']);
  });

  it('handles a synchronous throw from one concurrent turn without skipping the other', async () => {
    const verifier = createDeferred<TurnResult>();
    const started: string[] = [];
    const run = runIndependentDualSmoke({
      document,
      pr,
      select: selections,
      executionMode: 'concurrent',
      turn: ({ tier }) => {
        started.push(tier);
        if (tier === 'deep') throw new Error('sync failure');
        return verifier.promise;
      },
    });

    expect(started).toEqual(['deep', 'verifier']);
    verifier.resolve({ finding: 'verifier finding', vote: 'agree' });

    const result = await run;
    expect(result.consensus).toBeNull();
    expect(result.graph.prevented).toEqual(['consensus', 'finish']);
  });

  it('rejects ambiguous shared result objects returned by both concurrent turns', async () => {
    const deep = createDeferred<TurnResult>();
    const verifier = createDeferred<TurnResult>();
    const shared: TurnResult = { finding: 'shared', vote: 'disagree' };
    const run = runIndependentDualSmoke({
      document,
      pr,
      select: selections,
      executionMode: 'concurrent',
      turn: ({ tier }) => (tier === 'deep' ? deep.promise : verifier.promise),
    });

    deep.resolve(shared);
    await Promise.resolve();
    shared.vote = 'agree';
    verifier.resolve(shared);

    await expect(run).rejects.toThrow('Shared result object is not allowed in concurrent mode');
  });

  it('rechecks canonical selections after both concurrent turns settle and rejects drift while verifier is pending', async () => {
    const deep = createDeferred<TurnResult>();
    const verifier = createDeferred<TurnResult>();
    let drifted = false;
    const select = () => {
      const pair = selections();
      if (drifted) pair[1] = { ...pair[1]!, modelIdentity: 'drifted-model' };
      return pair;
    };

    const run = runIndependentDualSmoke({
      document,
      pr,
      select,
      executionMode: 'concurrent',
      turn: ({ tier }) => (tier === 'deep' ? deep.promise : verifier.promise),
    });

    deep.resolve({ finding: 'deep finding', vote: 'agree' });
    await Promise.resolve();
    drifted = true;
    verifier.resolve({ finding: 'verifier finding', vote: 'agree' });

    await expect(run).rejects.toThrow('Selections changed during smoke run');
  });

  it('rejects invalid execution mode before calling any turn', async () => {
    const turn = vi.fn();
    await expect(
      runIndependentDualSmoke({
        document,
        pr,
        select: selections,
        turn,
        executionMode: 'invalid' as 'sequential',
      }),
    ).rejects.toThrow('Invalid execution mode');
    expect(turn).not.toHaveBeenCalled();
  });

  it('rejects invalid selections before dispatching any concurrent turn', async () => {
    const [deep, verifier] = selections() as [IndependentVoteSelection, IndependentVoteSelection];
    const turn = vi.fn();
    await expect(
      runIndependentDualSmoke({
        document,
        pr,
        executionMode: 'concurrent',
        select: () => [deep, { ...verifier, providerFingerprint: deep.providerFingerprint }],
        turn,
      }),
    ).rejects.toThrow();
    expect(turn).not.toHaveBeenCalled();
  });
});
