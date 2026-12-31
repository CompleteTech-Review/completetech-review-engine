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

type Tier = 'deep' | 'verifier';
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

function makeThrowingVote(finding: string, onRead?: () => void): unknown {
  const result: { finding: string } = { finding };
  Object.defineProperty(result, 'vote', {
    enumerable: true,
    get() {
      onRead?.();
      throw new Error('vote accessor failed');
    },
  });
  return result;
}

const malformedOutputs: readonly [string, (tier: Tier) => unknown][] = [
  ['null', () => null],
  ['undefined', () => undefined],
  ['string primitive', () => 'agree'],
  ['number primitive', () => 1],
  ['array', () => ['agree']],
  ['missing vote property', (tier) => ({ finding: `${tier} private finding` })],
  ['undefined vote', (tier) => ({ finding: `${tier} private finding`, vote: undefined })],
  ['null vote', (tier) => ({ finding: `${tier} private finding`, vote: null })],
  ['empty string vote', (tier) => ({ finding: `${tier} private finding`, vote: '' })],
  ['wrong-case vote', (tier) => ({ finding: `${tier} private finding`, vote: 'AGREE' })],
  ['unknown vote string', (tier) => ({ finding: `${tier} private finding`, vote: 'maybe' })],
  ['numeric vote', (tier) => ({ finding: `${tier} private finding`, vote: 1 })],
  [
    'object vote with toString',
    (tier) => ({
      finding: `${tier} private finding`,
      vote: { toString: () => 'agree' },
    }),
  ],
  ['throwing vote accessor', (tier) => makeThrowingVote(`${tier} private finding`)],
];

describe('independent dual invalid vote replay', () => {
  it('prevents consensus and finish for malformed deep or verifier outputs in sequential mode', async () => {
    for (const badTier of ['deep', 'verifier'] as const) {
      for (const [label, makeBad] of malformedOutputs) {
        const turn = vi.fn(async ({ tier, input }: { tier: Tier; input: typeof pr }) => {
          expect(input).toEqual(pr);
          expect(JSON.stringify(input)).not.toContain('private finding');
          if (tier === badTier) return makeBad(tier) as TurnResult;
          return { finding: `${tier} private finding`, vote: 'agree' as const };
        });

        const result = await runIndependentDualSmoke({
          document,
          pr,
          select: selections,
          turn,
          executionMode: 'sequential',
        });

        expect(turn, `${badTier}:${label}`).toHaveBeenCalledTimes(2);
        expect(result.consensus, `${badTier}:${label}`).toBeNull();
        expect(result.graph.prevented, `${badTier}:${label}`).toEqual(['consensus', 'finish']);
        expect(result.graph.ready, `${badTier}:${label}`).toEqual([]);
      }
    }
  });

  it('prevents consensus and finish when both sequential branches return malformed outputs', async () => {
    const turn = vi.fn(async ({ tier, input }: { tier: Tier; input: typeof pr }) => {
      expect(input).toEqual(pr);
      expect(JSON.stringify(input)).not.toContain('private finding');
      if (tier === 'deep') return { finding: 'deep private finding' } as unknown as TurnResult;
      return makeThrowingVote('verifier private finding') as TurnResult;
    });

    const result = await runIndependentDualSmoke({
      document,
      pr,
      select: selections,
      turn,
      executionMode: 'sequential',
    });

    expect(turn).toHaveBeenCalledTimes(2);
    expect(result.consensus).toBeNull();
    expect(result.graph.prevented).toEqual(['consensus', 'finish']);
    expect(result.graph.ready).toEqual([]);
  });

  it('prevents consensus and finish for malformed deep or verifier outputs in concurrent mode across both resolution orders', async () => {
    for (const badTier of ['deep', 'verifier'] as const) {
      for (const resolveFirst of ['deep', 'verifier'] as const) {
        for (const [label, makeBad] of malformedOutputs) {
          const deep = createDeferred<unknown>();
          const verifier = createDeferred<unknown>();
          const started: Tier[] = [];
          const turn = vi.fn(({ tier, input }: { tier: Tier; input: typeof pr }) => {
            started.push(tier);
            expect(input).toEqual(pr);
            expect(JSON.stringify(input)).not.toContain('private finding');
            return (tier === 'deep' ? deep.promise : verifier.promise) as Promise<TurnResult>;
          });

          const run = runIndependentDualSmoke({
            document,
            pr,
            select: selections,
            turn,
            executionMode: 'concurrent',
          });

          expect(started, `${badTier}:${resolveFirst}:${label}`).toEqual(['deep', 'verifier']);

          const deepValue =
            badTier === 'deep'
              ? makeBad('deep')
              : { finding: 'deep private finding', vote: 'agree' as const };
          const verifierValue =
            badTier === 'verifier'
              ? makeBad('verifier')
              : { finding: 'verifier private finding', vote: 'agree' as const };

          if (resolveFirst === 'deep') {
            deep.resolve(deepValue);
            await Promise.resolve();
            verifier.resolve(verifierValue);
          } else {
            verifier.resolve(verifierValue);
            await Promise.resolve();
            deep.resolve(deepValue);
          }

          const result = await run;
          expect(result.consensus, `${badTier}:${resolveFirst}:${label}`).toBeNull();
          expect(result.graph.prevented, `${badTier}:${resolveFirst}:${label}`).toEqual([
            'consensus',
            'finish',
          ]);
          expect(result.graph.ready, `${badTier}:${resolveFirst}:${label}`).toEqual([]);
        }
      }
    }
  });

  it('prevents consensus and finish when both concurrent branches return malformed outputs in either resolution order', async () => {
    for (const resolveFirst of ['deep', 'verifier'] as const) {
      const deep = createDeferred<unknown>();
      const verifier = createDeferred<unknown>();
      const run = runIndependentDualSmoke({
        document,
        pr,
        select: selections,
        executionMode: 'concurrent',
        turn: ({ tier, input }) => {
          expect(input).toEqual(pr);
          expect(JSON.stringify(input)).not.toContain('private finding');
          return (tier === 'deep' ? deep.promise : verifier.promise) as Promise<TurnResult>;
        },
      });

      const deepValue = makeThrowingVote('deep private finding');
      const verifierValue = { finding: 'verifier private finding', vote: 'invalid' };
      if (resolveFirst === 'deep') {
        deep.resolve(deepValue);
        await Promise.resolve();
        verifier.resolve(verifierValue);
      } else {
        verifier.resolve(verifierValue);
        await Promise.resolve();
        deep.resolve(deepValue);
      }

      const result = await run;
      expect(result.consensus).toBeNull();
      expect(result.graph.prevented).toEqual(['consensus', 'finish']);
      expect(result.graph.ready).toEqual([]);
    }
  });

  it('reads a vote accessor once per branch in sequential and concurrent mode', async () => {
    for (const executionMode of ['sequential', 'concurrent'] as const) {
      let reads = 0;
      const result = await runIndependentDualSmoke({
        document,
        pr,
        select: selections,
        executionMode,
        turn: async ({ tier }) => {
          if (tier === 'deep')
            return makeThrowingVote('deep private finding', () => reads++) as TurnResult;
          return { finding: 'verifier private finding', vote: 'agree' };
        },
      });
      expect(reads, executionMode).toBe(1);
      expect(result.consensus, executionMode).toBeNull();
      expect(result.graph.prevented, executionMode).toEqual(['consensus', 'finish']);
    }
  });

  it('keeps abstention valid in sequential and concurrent mode while keeping findings isolated', async () => {
    for (const executionMode of ['sequential', 'concurrent'] as const) {
      const result = await runIndependentDualSmoke({
        document,
        pr,
        select: selections,
        executionMode,
        turn: async ({ tier, input }) => {
          expect(input).toEqual(pr);
          expect(JSON.stringify(input)).not.toContain('private finding');
          return {
            finding: `${tier} private finding`,
            vote: tier === 'deep' ? 'abstain' : 'agree',
          };
        },
      });
      expect(result.consensus, executionMode).not.toBeNull();
      expect(result.consensus?.counts.abstain, executionMode).toBe(1);
      expect(result.consensus?.counts.agree, executionMode).toBe(1);
      expect(
        result.consensus?.votes.map(({ predecessorId, vote }) => [predecessorId, vote]),
      ).toEqual([
        ['deep', 'abstain'],
        ['verifier', 'agree'],
      ]);
      expect(result.graph.ready, executionMode).toEqual(['finish']);
    }

    const bothAbstain = await runIndependentDualSmoke({
      document,
      pr,
      select: selections,
      executionMode: 'concurrent',
      turn: async ({ tier }) => ({ finding: `${tier} private finding`, vote: 'abstain' }),
    });
    expect(bothAbstain.consensus).not.toBeNull();
    expect(bothAbstain.consensus?.counts.abstain).toBe(2);
    expect(bothAbstain.graph.ready).toEqual(['finish']);
  });

  it('still rejects selection drift even when branches return invalid votes', async () => {
    for (const executionMode of ['sequential', 'concurrent'] as const) {
      let drifted = false;
      const select = () => {
        const pair = selections();
        if (drifted) {
          pair[1] = {
            ...pair[1]!,
            modelIdentity: 'model-c',
            providerFingerprint: `sha256:${'c'.repeat(64)}`,
          };
        }
        return pair;
      };

      const run = runIndependentDualSmoke({
        document,
        pr,
        select,
        executionMode,
        turn: async ({ tier }) => {
          drifted = true;
          return { finding: `${tier} private finding`, vote: 'invalid' } as unknown as TurnResult;
        },
      });

      await expect(run, executionMode).rejects.toThrow('Selections changed during smoke run');
    }
  });

  it('still rejects a shared result object with an invalid vote in concurrent mode', async () => {
    const deep = createDeferred<unknown>();
    const verifier = createDeferred<unknown>();
    const shared = { finding: 'shared private finding', vote: 'invalid' };
    const run = runIndependentDualSmoke({
      document,
      pr,
      select: selections,
      executionMode: 'concurrent',
      turn: ({ tier }) =>
        (tier === 'deep' ? deep.promise : verifier.promise) as Promise<TurnResult>,
    });

    deep.resolve(shared);
    await Promise.resolve();
    verifier.resolve(shared);

    await expect(run).rejects.toThrow('Shared result object is not allowed in concurrent mode');
  });
});
