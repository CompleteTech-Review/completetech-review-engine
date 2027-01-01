import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { runTripleConsensusSmoke } from '../src/triple-consensus-workflow-smoke.js';
import {
  tierInventoryKey,
  validateTierReadback,
  type TierMappingReference,
  type TierReadbackInput,
  type TierReadbackStoreMapping,
  type TrustedTierModel,
} from '../src/tier-readback.js';

const document: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-triple-consensus-v1.json', import.meta.url),
    'utf8',
  ),
);
const tiers = ['deep', 'verifier', 'third'] as const;
const pairs = [
  { first: 'deep', second: 'verifier' },
  { first: 'deep', second: 'third' },
  { first: 'verifier', second: 'third' },
];
const providers = ['a', 'b', 'c', 'd', 'e', 'f'] as const;
const fingerprint = (index: number) => `sha256:${providers[index]!.repeat(64)}`;
const pr = { title: 'Guard empty input', diff: '+ if (!input) return null;' };

function setup() {
  const references: TierMappingReference[] = tiers.map((tier, index) => ({
    id: `mapping-${tier}`,
    version: index + 2,
    tier,
    poolId: `pool-${tier}`,
    poolVersion: index + 5,
  }));
  const stored: TierReadbackStoreMapping[] = tiers.map((tier, index) => ({
    id: `mapping-${tier}`,
    version: index + 2,
    tierKey: tier,
    poolId: `pool-${tier}`,
    poolVersion: index + 5,
    members: [
      { modelId: `${tier}-primary`, modelVersion: index + 1 },
      { modelId: `${tier}-selected`, modelVersion: index + 11 },
    ],
  }));
  const inventory = new Map<string, TrustedTierModel>(
    tiers.flatMap((tier, index) => [
      [
        tierInventoryKey(`${tier}-primary`, index + 1),
        { modelIdentity: `canonical-${tier}-primary`, providerFingerprint: fingerprint(index) },
      ] as const,
      [
        tierInventoryKey(`${tier}-selected`, index + 11),
        {
          modelIdentity: `canonical-${tier}-selected`,
          providerFingerprint: fingerprint(index + 3),
        },
      ] as const,
    ]),
  );
  const input: TierReadbackInput = {
    tenant: 'synthetic-tenant',
    mappings: references,
    inventory,
    vendorPairs: pairs,
  };
  const getTierMapping = vi.fn(
    async (_tenant: string, ref: { id: string; version: number }) =>
      stored.find((mapping) => mapping.id === ref.id && mapping.version === ref.version) ?? null,
  );
  return { input, inventory, stored, getTierMapping };
}

function selectedMembers(snapshot: Awaited<ReturnType<typeof validateTierReadback>>) {
  return tiers.map((tier) => {
    const member = snapshot.tiers
      .find((entry) => entry.tier === tier)
      ?.members.find((entry) => entry.modelId === `${tier}-selected`);
    if (!member) throw new Error(`Missing selected member for ${tier}`);
    return {
      tier,
      modelIdentity: member.modelIdentity,
      providerFingerprint: member.providerFingerprint,
    };
  });
}

async function readAndRun(f: ReturnType<typeof setup>) {
  const snapshot = await validateTierReadback(f.input, { getTierMapping: f.getTierMapping });
  const selections = selectedMembers(snapshot);
  const turn = vi.fn(async ({ tier }: { tier: (typeof tiers)[number] }) => ({
    vote: tier === 'verifier' ? ('disagree' as const) : ('agree' as const),
  }));
  const result = await runTripleConsensusSmoke({
    document,
    pr,
    select: () => selections,
    turn,
  });
  return { snapshot, selections, turn, result };
}

describe('triple pinned pool replay', () => {
  it('reads versioned multi-candidate pools, selects exact members, and runs three votes', async () => {
    const f = setup();
    const { snapshot, selections, turn, result } = await readAndRun(f);

    expect(f.getTierMapping).toHaveBeenCalledTimes(3);
    expect(
      snapshot.tiers.map(({ tier, mappingVersion, poolId, poolVersion }) => [
        tier,
        mappingVersion,
        poolId,
        poolVersion,
      ]),
    ).toEqual([
      ['deep', 2, 'pool-deep', 5],
      ['verifier', 3, 'pool-verifier', 6],
      ['third', 4, 'pool-third', 7],
    ]);
    expect(selections.map(({ tier, modelIdentity }) => [tier, modelIdentity])).toEqual(
      tiers.map((tier) => [tier, `canonical-${tier}-selected`]),
    );
    expect(turn.mock.calls.map(([call]) => call.tier).sort()).toEqual([...tiers].sort());
    expect(result.consensus?.outcome).toBe('unresolved');
    expect(
      result.consensus?.votes
        .map(({ predecessorId, vote }) => [predecessorId, vote])
        .sort(([a], [b]) => String(a).localeCompare(String(b))),
    ).toEqual([
      ['deep', 'agree'],
      ['third', 'agree'],
      ['verifier', 'disagree'],
    ]);
  });

  it.each([
    [
      'an unselected candidate shares a provider',
      (f: ReturnType<typeof setup>) => {
        f.inventory.set(tierInventoryKey('deep-primary', 1), {
          modelIdentity: 'canonical-deep-primary',
          providerFingerprint: fingerprint(4),
        });
      },
    ],
    [
      'two aliases share a canonical model',
      (f: ReturnType<typeof setup>) => {
        f.inventory.set(tierInventoryKey('third-primary', 3), {
          modelIdentity: 'canonical-deep-selected',
          providerFingerprint: fingerprint(2),
        });
      },
    ],
    [
      'unselected candidates share a provider fingerprint',
      (f: ReturnType<typeof setup>) => {
        f.inventory.set(tierInventoryKey('deep-primary', 1), {
          modelIdentity: 'canonical-deep-primary',
          providerFingerprint: fingerprint(0),
        });
        f.inventory.set(tierInventoryKey('verifier-primary', 2), {
          modelIdentity: 'canonical-verifier-primary',
          providerFingerprint: fingerprint(0),
        });
      },
    ],
  ])('rejects when %s before any turn call', async (_label, alter) => {
    const f = setup();
    alter(f);
    const turn = vi.fn();
    await expect(
      validateTierReadback(f.input, { getTierMapping: f.getTierMapping }).then((snapshot) =>
        runTripleConsensusSmoke({
          document,
          pr,
          select: () => selectedMembers(snapshot),
          turn,
        }),
      ),
    ).rejects.toThrow();
    expect(turn).not.toHaveBeenCalled();
  });

  it('rejects selected identity drift after all votes and before reusing the result', async () => {
    const f = setup();
    const snapshot = await validateTierReadback(f.input, { getTierMapping: f.getTierMapping });
    let reads = 0;
    const select = () => {
      const result = selectedMembers(snapshot);
      if (++reads > 1) result[2] = { ...result[2]!, modelIdentity: 'replacement-canonical-model' };
      return result;
    };
    const turn = vi.fn(async () => ({ vote: 'agree' as const }));
    await expect(runTripleConsensusSmoke({ document, pr, select, turn })).rejects.toThrow(
      'Selections changed during smoke run',
    );
    expect(turn).toHaveBeenCalledTimes(3);
    expect(reads).toBe(2);
  });

  it('keeps the snapshot and smoke result stable when inventory order changes', async () => {
    const first = setup();
    const second = setup();
    const reversed = [...second.inventory.entries()].reverse();
    second.inventory.clear();
    for (const [key, value] of reversed) second.inventory.set(key, value);
    const a = await readAndRun(first);
    const b = await readAndRun(second);
    expect(b.snapshot).toEqual(a.snapshot);
    expect(b.selections).toEqual(a.selections);
    expect(b.result.consensus).toEqual(a.result.consensus);
    expect(b.result.graph).toEqual(a.result.graph);
  });
});
