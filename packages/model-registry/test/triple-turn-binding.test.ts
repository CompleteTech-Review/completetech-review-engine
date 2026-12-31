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
const selections = (): IndependentVoteSelection[] =>
  tiers.map((tier, index) => ({
    tier,
    modelIdentity: `synthetic-model-${index}`,
    providerFingerprint: `sha256:${String(index + 1).repeat(64)}`,
  }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

describe('triple consensus callback binding', () => {
  it('rejects a changed registry selection after a deferred turn swaps the reader', async () => {
    const originalRegistry = selections();
    const otherReader = vi.fn(() => selections());
    const release = deferred<{ vote: 'agree' }>();
    const callbacks: {
      document: unknown;
      pr: { title: string; diff: string };
      select: () => IndependentVoteSelection[];
      turn: (args: { tier: string; input: { title: string; diff: string } }) => Promise<{
        vote: 'agree' | 'disagree';
      }>;
    } = {
      document,
      pr: { title: 'Original title', diff: '+ original' },
      select() {
        expect(this).toBe(callbacks);
        return originalRegistry;
      },
      turn: vi.fn(async () => {
        callbacks.select = otherReader;
        originalRegistry[2] = {
          ...originalRegistry[2]!,
          providerFingerprint: originalRegistry[1]!.providerFingerprint,
        };
        return release.promise;
      }),
    };

    const run = runTripleConsensusSmoke(callbacks);
    release.resolve({ vote: 'agree' });

    await expect(run).rejects.toThrow('Invalid independent vote selections');
    expect(callbacks.turn).toHaveBeenCalledTimes(3);
    expect(otherReader).not.toHaveBeenCalled();
  });

  it('uses the entry turn and PR snapshot for all branches during initial dispatch', async () => {
    const pr = { title: 'Original title', diff: '+ original' };
    const seen: { tier: string; title: string; diff: string }[] = [];
    const replacement = vi.fn(async () => ({ vote: 'disagree' as const }));
    const callbacks: {
      document: unknown;
      pr: { title: string; diff: string };
      select: () => IndependentVoteSelection[];
      turn: (args: { tier: string; input: { title: string; diff: string } }) => Promise<{
        vote: 'agree' | 'disagree';
      }>;
    } = {
      document,
      pr,
      select() {
        pr.title = 'Changed title';
        pr.diff = '+ changed';
        return selections();
      },
      turn: vi.fn(async ({ tier, input }: { tier: string; input: typeof pr }) => {
        callbacks.turn = replacement;
        seen.push({ tier, ...input });
        return { vote: 'agree' as const };
      }),
    };

    const result = await runTripleConsensusSmoke(callbacks);

    expect(seen).toEqual(
      tiers.map((tier) => ({ tier, title: 'Original title', diff: '+ original' })),
    );
    expect(callbacks.turn).toBe(replacement);
    expect(replacement).not.toHaveBeenCalled();
    expect(result.consensus?.outcome).toBe('accepted');
    expect(result.graph.completed).toContain('finish');
  });

  it('accepts valid reordered selections from both independent reads', async () => {
    let reads = 0;
    const select = () => {
      reads += 1;
      return reads % 2 === 1 ? selections() : selections().reverse();
    };
    const result = await runTripleConsensusSmoke({
      document,
      pr: { title: 'Synthetic', diff: '' },
      select,
      turn: async () => ({ vote: 'agree' }),
    });

    expect(reads).toBe(2);
    expect(result.consensus?.outcome).toBe('accepted');
    expect(result.graph.completed).toContain('finish');
  });
});
