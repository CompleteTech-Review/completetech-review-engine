import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { WorkflowDocumentSchema, replayWorkflowGraph } from '@ctr/core';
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

describe('independent dual synthetic smoke', () => {
  it('validates the fixture, isolates fresh turns, and produces deterministic replay and consensus in either completion order', async () => {
    const turn = vi.fn(async ({ tier, input }: { tier: string; input: typeof pr }) => {
      expect(input).toEqual(pr);
      expect(JSON.stringify(input)).not.toContain('private finding');
      return { finding: `${tier} private finding`, vote: 'agree' as const };
    });
    const a = await runIndependentDualSmoke({
      document,
      pr,
      select: selections,
      turn,
      completionOrder: ['deep', 'verifier'],
    });
    const b = await runIndependentDualSmoke({
      document,
      pr,
      select: selections,
      turn,
      completionOrder: ['verifier', 'deep'],
    });
    expect(a).toEqual(b);
    expect(a.consensus?.outcome).toBe('accepted');
    expect(a.graph.ready).toEqual(['finish']);
    expect(turn).toHaveBeenCalledTimes(4);
  });
  it('uses the original PR snapshot even when the caller changes it during a turn', async () => {
    const source = { ...pr };
    const seen: (typeof pr)[] = [];
    await runIndependentDualSmoke({
      document,
      pr: source,
      select: selections,
      turn: async ({ tier, input }) => {
        seen.push({ ...input });
        if (tier === 'deep') {
          source.diff = 'changed revision';
          input.title = 'changed by callback';
          await Promise.resolve();
        }
        return { finding: tier, vote: 'agree' };
      },
    });
    expect(seen).toEqual([pr, pr]);
  });
  it('keeps the original completion order when the caller shortens it during a turn', async () => {
    const completionOrder: ('deep' | 'verifier')[] = ['deep', 'verifier'];
    const result = await runIndependentDualSmoke({
      document,
      pr,
      select: selections,
      completionOrder,
      turn: async ({ tier }) => {
        if (tier === 'deep') completionOrder.pop();
        return { finding: tier, vote: 'agree' };
      },
    });
    expect(result.consensus?.votes.map(({ predecessorId }) => predecessorId)).toEqual([
      'deep',
      'verifier',
    ]);
    expect(result.consensus?.outcome).toBe('accepted');
    expect(result.graph.ready).toEqual(['finish']);
  });
  it('captures each vote when a callback reuses its result object', async () => {
    const shared: { finding: string; vote: 'agree' | 'disagree' } = {
      finding: 'synthetic',
      vote: 'disagree',
    };
    const result = await runIndependentDualSmoke({
      document,
      pr,
      select: selections,
      turn: async ({ tier }) => {
        shared.vote = tier === 'deep' ? 'disagree' : 'agree';
        return shared;
      },
    });
    expect(result.consensus?.votes.map(({ predecessorId, vote }) => [predecessorId, vote])).toEqual(
      [
        ['deep', 'disagree'],
        ['verifier', 'agree'],
      ],
    );
    expect(result.consensus?.outcome).toBe('unresolved');
  });
  it('waits for both branch completions in either order', () => {
    const graph = WorkflowDocumentSchema.parse(document);
    const contentDigest = 'a'.repeat(64);
    for (const first of ['deep', 'verifier']) {
      const ledger = {
        key: graph.key,
        version: graph.version,
        contentDigest,
        records: [
          { nodeId: 'start', status: 'succeeded' as const },
          { nodeId: 'parallel', status: 'succeeded' as const },
          { nodeId: first, status: 'succeeded' as const },
        ],
      };
      const replay = replayWorkflowGraph(graph, contentDigest, ledger);
      expect(replay.waiting).toContain('consensus');
      expect(replay.ready).toEqual([first === 'deep' ? 'verifier' : 'deep']);
    }
  });
  it('preserves disagreement and prevents consensus and finish after required work fails', async () => {
    const disagree = await runIndependentDualSmoke({
      document,
      pr,
      select: selections,
      turn: async ({ tier }) => ({ finding: tier, vote: tier === 'deep' ? 'agree' : 'disagree' }),
    });
    expect(disagree.consensus?.outcome).toBe('unresolved');
    const failed = await runIndependentDualSmoke({
      document,
      pr,
      select: selections,
      turn: async ({ tier }) => {
        if (tier === 'deep') throw new Error('synthetic failure');
        return { finding: tier, vote: 'agree' };
      },
    });
    expect(failed.consensus).toBeNull();
    expect(failed.graph.prevented).toEqual(['consensus', 'finish']);
  });
  it('rejects aliases, same vendor, missing, extra and duplicate tiers before any turn', async () => {
    const [deep, verifier] = selections() as [IndependentVoteSelection, IndependentVoteSelection];
    const invalid = [
      [deep, { ...verifier, modelIdentity: deep.modelIdentity }],
      [deep, { ...verifier, providerFingerprint: deep.providerFingerprint }],
      [deep],
      [deep, verifier, { ...verifier, tier: 'other' }],
      [deep, deep],
    ];
    for (const selected of invalid) {
      const turn = vi.fn();
      await expect(
        runIndependentDualSmoke({ document, pr, select: () => selected, turn }),
      ).rejects.toThrow();
      expect(turn).not.toHaveBeenCalled();
    }
  });
  it('revalidates changed selections before the second turn and rejects a changed valid pair', async () => {
    const turn = vi.fn(async () => ({ finding: 'finding', vote: 'agree' as const }));
    let count = 0;
    const select = () => {
      count++;
      const pair = selections();
      if (count > 1) pair[1] = { ...pair[1]!, providerFingerprint: pair[0]!.providerFingerprint };
      return pair;
    };
    await expect(runIndependentDualSmoke({ document, pr, select, turn })).rejects.toThrow();
    expect(turn).toHaveBeenCalledTimes(1);
    count = 0;
    const changed = () => {
      count++;
      const pair = selections();
      if (count > 1) pair[1] = { ...pair[1]!, modelIdentity: 'another' };
      return pair;
    };
    await expect(
      runIndependentDualSmoke({ document, pr, select: changed, turn }),
    ).rejects.toThrow();
  });
  it('checks the trusted pair after the verifier settles and treats only pair reordering as unchanged', async () => {
    const [deep, verifier] = selections() as [IndependentVoteSelection, IndependentVoteSelection];
    const changedPairs: readonly IndependentVoteSelection[][] = [
      [
        deep,
        { ...verifier, modelIdentity: 'model-c', providerFingerprint: `sha256:${'c'.repeat(64)}` },
      ],
      [deep, { ...verifier, providerFingerprint: deep.providerFingerprint }],
      [deep, { ...verifier, modelIdentity: deep.modelIdentity }],
      [verifier, deep],
    ];
    for (const [index, changedPair] of changedPairs.entries()) {
      let selected = selections();
      let verifierStarted!: () => void;
      let releaseVerifier!: () => void;
      const started = new Promise<void>((resolve) => (verifierStarted = resolve));
      const gate = new Promise<void>((resolve) => (releaseVerifier = resolve));
      const turn = vi.fn(async ({ tier }: { tier: string }) => {
        if (tier === 'verifier') {
          verifierStarted();
          await gate;
        }
        return { finding: tier, vote: 'agree' as const };
      });
      const run = runIndependentDualSmoke({
        document,
        pr,
        select: () => selected,
        turn,
      });
      await started;
      selected = [...changedPair];
      releaseVerifier();
      if (index === changedPairs.length - 1) {
        const result = await run;
        expect(result.consensus?.outcome).toBe('accepted');
      } else {
        await expect(run).rejects.toThrow();
      }
      expect(turn).toHaveBeenCalledTimes(2);
    }
  });
  it('rejects tampered graph before turns', async () => {
    const bad = structuredClone(document) as { nodes: { id: string; dependsOn: string[] }[] };
    bad.nodes.find((n) => n.id === 'verifier')!.dependsOn = ['deep'];
    const turn = vi.fn();
    await expect(
      runIndependentDualSmoke({ document: bad, pr, select: selections, turn }),
    ).rejects.toThrow();
    expect(turn).not.toHaveBeenCalled();
  });
});
