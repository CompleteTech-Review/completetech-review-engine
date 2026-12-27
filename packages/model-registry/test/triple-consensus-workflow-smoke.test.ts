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
});
