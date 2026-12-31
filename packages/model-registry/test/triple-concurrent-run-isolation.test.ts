import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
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
type TurnResult = { vote: Vote } | null;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function selections(run: string): IndependentVoteSelection[] {
  return tiers.map((tier) => ({
    tier,
    modelIdentity: `${run}-model-${tier}`,
    providerFingerprint: `sha256:${run === 'left' ? '1' : '2'}${String(tiers.indexOf(tier) + 1).repeat(63)}`,
  }));
}

const pr = (marker: string) => ({ title: `PR ${marker}`, diff: `+ marker: ${marker}` });

describe('triple consensus overlapping run isolation', () => {
  it.each([
    { label: 'unanimous votes', failure: undefined, abstain: false, reverse: false },
    { label: 'a failed branch', failure: 'deep' as Tier, abstain: false, reverse: true },
    { label: 'an abstention', failure: undefined, abstain: true, reverse: false },
    { label: 'a rejected turn', failure: 'verifier' as Tier, abstain: false, reverse: true },
  ])('isolates votes, selections and finish state with $label', async (scenario) => {
    const leftPR = pr(`left-${scenario.label}`);
    const rightPR = pr(`right-${scenario.label}`);
    const leftSelections = selections('left');
    const rightSelections = selections('right');
    let leftReads = 0;
    let rightReads = 0;
    const leftSelect = vi.fn(() => {
      leftReads += 1;
      return leftSelections;
    });
    const rightSelect = vi.fn(() => {
      rightReads += 1;
      return rightSelections;
    });
    const gates = Object.fromEntries(
      (['left', 'right'] as const).flatMap((run) =>
        tiers.map((tier) => [`${run}:${tier}`, deferred<TurnResult>()]),
      ),
    ) as Record<`${'left' | 'right'}:${Tier}`, ReturnType<typeof deferred<TurnResult>>>;
    const seen: string[] = [];
    const turn = vi.fn(
      ({ tier, input }: { tier: Tier; input: { title: string; diff: string } }) => {
        const run = input.title.startsWith('PR left-') ? 'left' : 'right';
        expect(input).toEqual(run === 'left' ? leftPR : rightPR);
        seen.push(`${run}:${tier}`);
        return gates[`${run}:${tier}`].promise;
      },
    );

    const left = runTripleConsensusSmoke({
      document,
      pr: leftPR,
      select: leftSelect,
      turn,
    });
    const right = runTripleConsensusSmoke({
      document,
      pr: rightPR,
      select: rightSelect,
      turn,
    });
    expect(seen).toHaveLength(6);
    expect(new Set(seen)).toEqual(
      new Set((['left', 'right'] as const).flatMap((run) => tiers.map((tier) => `${run}:${tier}`))),
    );
    expect(leftReads).toBe(1);
    expect(rightReads).toBe(1);

    // Change the left run's canonical choices after dispatch and before its final read.
    leftSelections[2] = {
      ...leftSelections[2]!,
      modelIdentity: 'left-replacement-model',
    };

    const order = scenario.reverse ? [...tiers].reverse() : [...tiers];
    for (const tier of order) {
      if (tier === scenario.failure) {
        if (scenario.label === 'a rejected turn')
          gates[`right:${tier}`]!.reject(new Error('synthetic rejection'));
        else gates[`right:${tier}`]!.resolve(null);
      } else {
        gates[`right:${tier}`]!.resolve({
          vote: scenario.abstain && tier === 'third' ? 'abstain' : 'agree',
        });
      }
      gates[`left:${tier}`]!.resolve({ vote: 'agree' });
      await Promise.resolve();
    }

    await expect(left).rejects.toThrow('Selections changed during smoke run');
    const rightResult = await right;
    expect(leftReads).toBe(2);
    expect(rightReads).toBe(2);
    expect(rightResult.consensus?.outcome).toBe(
      scenario.failure ? undefined : scenario.abstain ? 'unresolved' : 'accepted',
    );
    expect(rightResult.graph.completed.includes('finish')).toBe(
      !scenario.failure && !scenario.abstain,
    );
    expect(rightResult.graph.prevented).toEqual(
      scenario.failure ? ['consensus', 'finish'] : scenario.abstain ? ['finish'] : [],
    );

    const isolatedGates = Object.fromEntries(
      tiers.map((tier) => [tier, deferred<TurnResult>()]),
    ) as Record<Tier, ReturnType<typeof deferred<TurnResult>>>;
    const isolatedPending = runTripleConsensusSmoke({
      document,
      pr: rightPR,
      select: () => selections('right'),
      turn: ({ tier }) => isolatedGates[tier].promise,
    });
    for (const tier of order) {
      if (tier === scenario.failure) {
        if (scenario.label === 'a rejected turn')
          isolatedGates[tier]!.reject(new Error('isolated rejection'));
        else isolatedGates[tier]!.resolve(null);
      } else {
        isolatedGates[tier]!.resolve({
          vote: scenario.abstain && tier === 'third' ? 'abstain' : 'agree',
        });
      }
      await Promise.resolve();
    }
    const isolated = await isolatedPending;
    expect(rightResult.ledger).toEqual(isolated.ledger);
    expect(rightResult.consensus).toEqual(isolated.consensus);
    expect(rightResult.graph).toEqual(isolated.graph);

    const clean = await runTripleConsensusSmoke({
      document,
      pr: pr('subsequent-clean'),
      select: () => selections('clean'),
      turn: async () => ({ vote: 'agree' }),
    });
    expect(clean.consensus?.outcome).toBe('accepted');
    expect(clean.graph.completed).toContain('finish');
    expect(clean.graph.prevented).toEqual([]);
  });
});
