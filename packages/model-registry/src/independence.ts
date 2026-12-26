/** Resolved by trusted registry code, not supplied by a workflow author. */
export interface IndependentVoteSelection {
  readonly tier: string;
  /** Canonical underlying model identity, stable across aliases, revisions and routes. */
  readonly modelIdentity: string;
  readonly providerFingerprint: string;
}

export interface IndependentVendorPair {
  readonly first: string;
  readonly second: string;
}

const valid = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256 && value.trim() === value;

/** Checks a complete set of resolved vote selections; it does not authorize or resolve them. */
export function validateIndependentVotes(
  votes: readonly IndependentVoteSelection[],
  vendorPairs: readonly IndependentVendorPair[],
): void {
  const fail = (): never => {
    throw new TypeError('Invalid independent vote selections');
  };
  if (
    !Array.isArray(votes) ||
    votes.length < 1 ||
    votes.length > 128 ||
    !Array.isArray(vendorPairs) ||
    vendorPairs.length > 128
  )
    fail();
  const tiers = new Map<string, IndependentVoteSelection>();
  const models = new Set<string>();
  for (const vote of votes) {
    if (
      !vote ||
      !valid(vote.tier) ||
      !valid(vote.modelIdentity) ||
      !valid(vote.providerFingerprint) ||
      vote.providerFingerprint.length !== 71 ||
      !/^sha256:[a-f0-9]{64}$/.test(vote.providerFingerprint) ||
      tiers.has(vote.tier) ||
      models.has(vote.modelIdentity)
    )
      fail();
    tiers.set(vote.tier, vote);
    models.add(vote.modelIdentity);
  }
  for (const pair of vendorPairs) {
    if (!pair || !valid(pair.first) || !valid(pair.second) || pair.first === pair.second) fail();
    const first = tiers.get(pair.first);
    const second = tiers.get(pair.second);
    if (!first || !second || first.providerFingerprint === second.providerFingerprint) fail();
  }
}

/** Complete trusted candidates for one voting tier, including every selectable fallback. */
export interface IndependentTierPool {
  readonly tier: string;
  readonly members: readonly Omit<IndependentVoteSelection, 'tier'>[];
}

/** Checks every possible cross-tier selection, without resolving or authorizing candidates. */
export function validateIndependentPools(
  pools: readonly IndependentTierPool[],
  vendorPairs: readonly IndependentVendorPair[],
): void {
  const fail = (): never => {
    throw new TypeError('Invalid independent tier pools');
  };
  if (
    !Array.isArray(pools) ||
    pools.length < 1 ||
    pools.length > 128 ||
    !Array.isArray(vendorPairs) ||
    vendorPairs.length > 128
  )
    fail();
  const tiers = new Map<string, Set<string>>();
  const identities = new Map<string, string>();
  for (const pool of pools) {
    if (
      !pool ||
      !valid(pool.tier) ||
      tiers.has(pool.tier) ||
      !Array.isArray(pool.members) ||
      pool.members.length < 1 ||
      pool.members.length > 128
    )
      fail();
    const providers = new Set<string>();
    for (const member of pool.members) {
      if (!member) fail();
      validateIndependentVotes(
        [
          {
            tier: pool.tier,
            modelIdentity: member.modelIdentity,
            providerFingerprint: member.providerFingerprint,
          },
        ],
        [],
      );
      const existing = identities.get(member.modelIdentity);
      if (existing !== undefined && existing !== pool.tier) fail();
      identities.set(member.modelIdentity, pool.tier);
      providers.add(member.providerFingerprint);
    }
    tiers.set(pool.tier, providers);
  }
  for (const pair of vendorPairs) {
    if (!pair || !valid(pair.first) || !valid(pair.second) || pair.first === pair.second) fail();
    const first = tiers.get(pair.first);
    const second = tiers.get(pair.second);
    if (!first || !second) fail();
    for (const provider of first!) if (second!.has(provider)) fail();
  }
}
