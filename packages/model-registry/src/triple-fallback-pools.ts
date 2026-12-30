import {
  validateIndependentPools,
  type IndependentTierPool,
  type IndependentVoteSelection,
} from './independence.js';
import { runTripleConsensusSmoke } from './triple-consensus-workflow-smoke.js';

const tiers = ['deep', 'verifier', 'third'] as const;
type Tier = (typeof tiers)[number];
type Vote = 'agree' | 'disagree' | 'abstain';

interface TripleFallbackPoolsSmokeInput {
  document: unknown;
  pr: { title: string; diff: string };
  /** Trusted, bounded candidates resolved by the caller for each voting tier. */
  pools: readonly IndependentTierPool[];
  /** Trusted resolved selections corresponding to the actual synthetic turn choices. */
  select: () => readonly IndependentVoteSelection[];
  turn: (input: {
    tier: Tier;
    input: { title: string; diff: string };
  }) => Promise<{ vote: Vote } | null>;
}

const pairs = [
  { first: 'deep', second: 'verifier' },
  { first: 'deep', second: 'third' },
  { first: 'verifier', second: 'third' },
] as const;

/** Offline package helper; it does not authorize candidates or activate providers. */
export async function runTripleFallbackPoolsSmoke(input: TripleFallbackPoolsSmokeInput) {
  if (!Array.isArray(input.pools) || input.pools.length !== tiers.length)
    throw new TypeError('Invalid triple fallback tier pools');

  const capturedPools: IndependentTierPool[] = input.pools.map((pool: IndependentTierPool) => ({
    tier: pool.tier,
    members: pool.members.map(
      ({ modelIdentity, providerFingerprint }: IndependentTierPool['members'][number]) => ({
        modelIdentity,
        providerFingerprint,
      }),
    ),
  }));
  if (!tiers.every((tier) => capturedPools.some((pool) => pool.tier === tier)))
    throw new TypeError('Invalid triple fallback tier pools');
  validateIndependentPools(capturedPools, pairs);

  const membersByTier = new Map(
    capturedPools.map((pool) => [
      pool.tier,
      new Set(
        pool.members.map((member) => `${member.modelIdentity}\0${member.providerFingerprint}`),
      ),
    ]),
  );
  const selectFromPools = () => {
    const selected = input.select();
    if (
      !Array.isArray(selected) ||
      selected.length !== tiers.length ||
      !tiers.every((tier) => selected.some((selection) => selection?.tier === tier)) ||
      selected.some(
        (selection) =>
          !selection ||
          !membersByTier
            .get(selection.tier)
            ?.has(`${selection.modelIdentity}\0${selection.providerFingerprint}`),
      )
    )
      throw new TypeError('Selection is outside its captured tier pool');
    return selected;
  };

  return runTripleConsensusSmoke({ ...input, select: selectFromPools });
}
