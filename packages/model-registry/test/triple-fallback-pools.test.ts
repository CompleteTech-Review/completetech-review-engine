import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { runTripleFallbackPoolsSmoke } from '../src/triple-fallback-pools.js';
import type { IndependentTierPool, IndependentVoteSelection } from '../src/independence.js';

const document: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-triple-consensus-v1.json', import.meta.url),
    'utf8',
  ),
);
const provider = (digit: string) => `sha256:${digit.repeat(64)}`;
const pools: IndependentTierPool[] = [
  {
    tier: 'deep',
    members: [
      { modelIdentity: 'deep-primary', providerFingerprint: provider('1') },
      { modelIdentity: 'deep-fallback', providerFingerprint: provider('1') },
    ],
  },
  { tier: 'verifier', members: [{ modelIdentity: 'verify', providerFingerprint: provider('2') }] },
  { tier: 'third', members: [{ modelIdentity: 'third', providerFingerprint: provider('3') }] },
];
const selected: IndependentVoteSelection[] = [
  { tier: 'deep', modelIdentity: 'deep-fallback', providerFingerprint: provider('1') },
  { tier: 'verifier', modelIdentity: 'verify', providerFingerprint: provider('2') },
  { tier: 'third', modelIdentity: 'third', providerFingerprint: provider('3') },
];
const base = {
  document,
  pr: { title: 'Offline fixture', diff: '' },
  pools,
  select: () => selected,
  turn: async () => ({ vote: 'agree' as const }),
};

describe('triple fallback pool smoke', () => {
  it('accepts a safe fallback selected from its tier pool and runs three votes', async () => {
    const turn = vi.fn(base.turn);
    const result = await runTripleFallbackPoolsSmoke({ ...base, turn });
    expect(result.consensus?.outcome).toBe('accepted');
    expect(turn).toHaveBeenCalledTimes(3);
  });

  it('rejects cross-tier aliases hidden in unused pool members before turns', async () => {
    const turn = vi.fn(base.turn);
    const badPools: IndependentTierPool[] = [
      pools[0]!,
      pools[1]!,
      {
        tier: 'third',
        members: [
          ...pools[2]!.members,
          { modelIdentity: 'deep-primary', providerFingerprint: provider('3') },
        ],
      },
    ];
    await expect(runTripleFallbackPoolsSmoke({ ...base, pools: badPools, turn })).rejects.toThrow();
    expect(turn).not.toHaveBeenCalled();
  });

  it('rejects a provider shared by verifier and third before turns', async () => {
    const turn = vi.fn(base.turn);
    const badPools: IndependentTierPool[] = [
      pools[0]!,
      pools[1]!,
      {
        tier: 'third',
        members: [{ ...pools[2]!.members[0]!, providerFingerprint: provider('2') }],
      },
    ];
    await expect(runTripleFallbackPoolsSmoke({ ...base, pools: badPools, turn })).rejects.toThrow();
    expect(turn).not.toHaveBeenCalled();
  });

  it('rejects an independently valid selection outside its own pool', async () => {
    const turn = vi.fn(base.turn);
    const outside = selected.map((selection) => ({ ...selection }));
    outside[0] = { ...outside[0]!, modelIdentity: 'unlisted-independent-model' };
    await expect(
      runTripleFallbackPoolsSmoke({ ...base, select: () => outside, turn }),
    ).rejects.toThrow();
    expect(turn).not.toHaveBeenCalled();
  });

  it('requires exactly the three tier pools before turns', async () => {
    const turn = vi.fn(base.turn);
    for (const malformed of [pools.slice(0, 2), [...pools, pools[0]!]]) {
      await expect(
        runTripleFallbackPoolsSmoke({ ...base, pools: malformed, turn }),
      ).rejects.toThrow();
    }
    expect(turn).not.toHaveBeenCalled();
  });
});
