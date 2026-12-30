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
const select = (): IndependentVoteSelection[] =>
  tiers.map((tier, i) => ({
    tier,
    modelIdentity: `model-${i}`,
    providerFingerprint: `sha256:${String(i + 1).repeat(64)}`,
  }));
const clean = { title: 'No changes', diff: '' };
const changed = { title: 'Guard input', diff: '+ if (!input) return null;' };

type Vote = 'agree' | 'disagree' | 'abstain';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('triple consensus offline smoke', () => {
  it.each([clean, changed])(
    'runs three fresh concurrent turns on the pinned fixture',
    async (pr) => {
      const started: string[] = [];
      const releases: (() => void)[] = [];
      const turn = vi.fn(
        async ({ tier, input }: { tier: (typeof tiers)[number]; input: typeof pr }) => {
          expect(input).toEqual(pr);
          started.push(tier);
          await new Promise<void>((resolve) => releases.push(resolve));
          return { vote: 'agree' as const };
        },
      );
      const pending = runTripleConsensusSmoke({ document, pr, select, turn });
      expect(started).toEqual([...tiers]);
      releases.reverse().forEach((release) => release());
      const result = await pending;
      expect(result.consensus?.outcome).toBe('accepted');
      expect(result.graph.completed).toEqual([
        'consensus',
        'deep',
        'finish',
        'parallel',
        'start',
        'third',
        'verifier',
      ]);
      expect(result.graph.ready).toEqual([]);
      expect(result.ledger.records.map(({ nodeId }) => nodeId)).toEqual([
        'start',
        'parallel',
        'third',
        'verifier',
        'deep',
        'consensus',
        'finish',
      ]);
    },
  );
  it('keeps dissent unresolved and prevents finish', async () => {
    const result = await runTripleConsensusSmoke({
      document,
      pr: changed,
      select,
      turn: async ({ tier }) => ({ vote: tier === 'third' ? 'disagree' : 'agree' }),
    });
    expect(result.consensus?.outcome).toBe('unresolved');
    expect(result.graph.prevented).toEqual(['finish']);
    expect(result.ledger.records).toContainEqual({ nodeId: 'consensus', status: 'failed' });
  });
  it('prevents the gate when a turn fails or supplies no vote', async () => {
    for (const missing of ['failure', 'missing']) {
      const result = await runTripleConsensusSmoke({
        document,
        pr: clean,
        select,
        turn: async ({ tier }) => {
          if (tier === 'third') {
            if (missing === 'failure') throw new Error('failure');
            return null;
          }
          return { vote: 'agree' };
        },
      });
      expect(result.consensus).toBeNull();
      expect(result.graph.prevented).toEqual(['consensus', 'finish']);
      expect(result.ledger.records).toContainEqual({ nodeId: 'third', status: 'failed' });
    }
  });
  it('rejects every repeated provider and model alias before calling turns', async () => {
    for (const field of ['providerFingerprint', 'modelIdentity'] as const)
      for (const [a, b] of [
        [0, 1],
        [0, 2],
        [1, 2],
      ]) {
        const selections = select();
        selections[b!] = { ...selections[b!]!, [field]: selections[a!]![field] };
        const turn = vi.fn();
        await expect(
          runTripleConsensusSmoke({ document, pr: clean, select: () => selections, turn }),
        ).rejects.toThrow();
        expect(turn).not.toHaveBeenCalled();
      }
  });
  it('rejects invalid and changed selections after calls before counting votes', async () => {
    for (const invalid of [true, false]) {
      let calls = 0;
      const turn = vi.fn(async () => ({ vote: 'agree' as const }));
      const substitute = () => {
        const values = select();
        if (++calls > 1)
          values[2] = {
            ...values[2]!,
            ...(invalid
              ? { providerFingerprint: values[1]!.providerFingerprint }
              : { modelIdentity: 'replacement' }),
          };
        return values;
      };
      await expect(
        runTripleConsensusSmoke({ document, pr: clean, select: substitute, turn }),
      ).rejects.toThrow();
      expect(turn).toHaveBeenCalledTimes(3);
    }
  });
  it('rejects altered graph and malformed tier sets before calls', async () => {
    const bad = structuredClone(document) as { nodes: { id: string; dependsOn: string[] }[] };
    bad.nodes.find((n) => n.id === 'third')!.dependsOn = ['deep'];
    const turn = vi.fn();
    await expect(
      runTripleConsensusSmoke({ document: bad, pr: clean, select, turn }),
    ).rejects.toThrow();
    for (const values of [
      select().slice(0, 2),
      [...select(), select()[0]!],
      [select()[0]!, select()[0]!, select()[2]!],
    ]) {
      await expect(
        runTripleConsensusSmoke({ document, pr: clean, select: () => values, turn }),
      ).rejects.toThrow();
    }
    expect(turn).not.toHaveBeenCalled();
  });
  it.each([
    ['deep', 'verifier'],
    ['deep', 'third'],
    ['verifier', 'third'],
  ] as const)('rejects a shared result object returned by %s and %s', async (first, second) => {
    const deferred = Object.fromEntries(
      tiers.map((tier) => [tier, createDeferred<{ vote: Vote } | null>()]),
    ) as Record<(typeof tiers)[number], ReturnType<typeof createDeferred<{ vote: Vote } | null>>>;
    const shared: { vote: Vote } = { vote: 'disagree' };
    const run = runTripleConsensusSmoke({
      document,
      pr: clean,
      select,
      turn: ({ tier }) => deferred[tier].promise,
    });

    const other = tiers.find((tier) => tier !== first && tier !== second)!;
    deferred[first].resolve(shared);
    await Promise.resolve();
    shared.vote = 'agree';
    deferred[second].resolve(shared);
    await Promise.resolve();
    deferred[other].resolve({ vote: 'agree' });

    await expect(run).rejects.toThrow('Shared result object is not allowed');
  });
  it('rejects a shared result pair even when the third branch has no vote', async () => {
    const shared: { vote: Vote } = { vote: 'agree' };
    await expect(
      runTripleConsensusSmoke({
        document,
        pr: clean,
        select,
        turn: async ({ tier }) => (tier === 'third' ? null : shared),
      }),
    ).rejects.toThrow('Shared result object is not allowed');
  });
  it('rejects a single shared result object returned by all three turns', async () => {
    const shared: { vote: Vote } = { vote: 'agree' };
    await expect(
      runTripleConsensusSmoke({
        document,
        pr: clean,
        select,
        turn: async () => shared,
      }),
    ).rejects.toThrow('Shared result object is not allowed');
  });
  it('accepts distinct result objects carrying identical valid votes in completion order', async () => {
    const deferred = Object.fromEntries(
      tiers.map((tier) => [tier, createDeferred<{ vote: Vote }>()]),
    ) as Record<(typeof tiers)[number], ReturnType<typeof createDeferred<{ vote: Vote }>>>;
    const run = runTripleConsensusSmoke({
      document,
      pr: changed,
      select,
      turn: ({ tier }) => deferred[tier].promise,
    });

    deferred.verifier.resolve({ vote: 'agree' });
    await Promise.resolve();
    deferred.third.resolve({ vote: 'agree' });
    await Promise.resolve();
    deferred.deep.resolve({ vote: 'agree' });

    const result = await run;
    expect(result.consensus?.outcome).toBe('accepted');
    expect(result.graph.ready).toEqual([]);
    expect(result.ledger.records.map(({ nodeId, status }) => [nodeId, status])).toEqual([
      ['start', 'succeeded'],
      ['parallel', 'succeeded'],
      ['verifier', 'succeeded'],
      ['third', 'succeeded'],
      ['deep', 'succeeded'],
      ['consensus', 'succeeded'],
      ['finish', 'succeeded'],
    ]);
  });
  it('captures each branch vote once at settlement', async () => {
    const reads = new Map<string, number>();
    const deferred = Object.fromEntries(
      tiers.map((tier) => [tier, createDeferred<{ vote: Vote }>()]),
    ) as Record<(typeof tiers)[number], ReturnType<typeof createDeferred<{ vote: Vote }>>>;
    const makeResult = (tier: (typeof tiers)[number], initial: Vote) => {
      reads.set(tier, 0);
      return {
        get vote(): Vote {
          const count = (reads.get(tier) ?? 0) + 1;
          reads.set(tier, count);
          return count === 1 ? initial : 'disagree';
        },
      };
    };
    const run = runTripleConsensusSmoke({
      document,
      pr: clean,
      select,
      turn: ({ tier }) => deferred[tier].promise,
    });

    deferred.third.resolve(makeResult('third', 'agree'));
    await Promise.resolve();
    deferred.deep.resolve(makeResult('deep', 'agree'));
    await Promise.resolve();
    deferred.verifier.resolve(makeResult('verifier', 'agree'));

    const result = await run;
    expect(result.consensus?.outcome).toBe('accepted');
    expect(Object.fromEntries(reads)).toEqual({ deep: 1, verifier: 1, third: 1 });
  });
  it('preserves out-of-order completion and prevents finish when a vote is missing', async () => {
    const deferred = Object.fromEntries(
      tiers.map((tier) => [tier, createDeferred<{ vote: Vote } | null>()]),
    ) as Record<(typeof tiers)[number], ReturnType<typeof createDeferred<{ vote: Vote } | null>>>;
    const run = runTripleConsensusSmoke({
      document,
      pr: changed,
      select,
      turn: ({ tier }) => deferred[tier].promise,
    });

    deferred.third.resolve({ vote: 'agree' });
    await Promise.resolve();
    deferred.deep.resolve(null);
    await Promise.resolve();
    deferred.verifier.resolve({ vote: 'agree' });

    const result = await run;
    expect(result.consensus).toBeNull();
    expect(result.graph.prevented).toEqual(['consensus', 'finish']);
    expect(result.ledger.records.map(({ nodeId, status }) => [nodeId, status])).toEqual([
      ['start', 'succeeded'],
      ['parallel', 'succeeded'],
      ['third', 'succeeded'],
      ['deep', 'failed'],
      ['verifier', 'succeeded'],
    ]);
  });
});
