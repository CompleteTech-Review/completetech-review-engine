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
  const capturedPairs: IndependentVendorPair[] = [];
  for (const pair of vendorPairs) {
    if (!pair) fail();
    const first = pair.first;
    const second = pair.second;
    if (!valid(first) || !valid(second) || first === second) fail();
    capturedPairs.push({ first, second });
  }
  const tiers = new Map<string, IndependentVoteSelection>();
  const models = new Set<string>();
  for (const vote of votes) {
    if (!vote) fail();
    const tier = vote.tier;
    const modelIdentity = vote.modelIdentity;
    const providerFingerprint = vote.providerFingerprint;
    if (
      !valid(tier) ||
      !valid(modelIdentity) ||
      !valid(providerFingerprint) ||
      providerFingerprint.length !== 71 ||
      !/^sha256:[a-f0-9]{64}$/.test(providerFingerprint) ||
      tiers.has(tier) ||
      models.has(modelIdentity)
    )
      fail();
    tiers.set(tier, { tier, modelIdentity, providerFingerprint });
    models.add(modelIdentity);
  }
  for (const pair of capturedPairs) {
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
  const capturedPairs: IndependentVendorPair[] = [];
  for (const pair of vendorPairs) {
    if (!pair) fail();
    const first = pair.first;
    const second = pair.second;
    if (!valid(first) || !valid(second) || first === second) fail();
    capturedPairs.push({ first, second });
  }
  const tiers = new Map<string, Set<string>>();
  const identities = new Map<string, string>();
  for (const pool of pools) {
    if (!pool) fail();
    const tier = pool.tier;
    const members = pool.members;
    if (
      !valid(tier) ||
      tiers.has(tier) ||
      !Array.isArray(members) ||
      members.length < 1 ||
      members.length > 128
    )
      fail();
    const providers = new Set<string>();
    for (const member of members) {
      if (!member) fail();
      const modelIdentity = member.modelIdentity;
      const providerFingerprint = member.providerFingerprint;
      validateIndependentVotes(
        [
          {
            tier,
            modelIdentity,
            providerFingerprint,
          },
        ],
        [],
      );
      const existing = identities.get(modelIdentity);
      if (existing !== undefined && existing !== tier) fail();
      identities.set(modelIdentity, tier);
      providers.add(providerFingerprint);
    }
    tiers.set(tier, providers);
  }
  for (const pair of capturedPairs) {
    const first = tiers.get(pair.first);
    const second = tiers.get(pair.second);
    if (!first || !second) fail();
    for (const provider of first!) if (second!.has(provider)) fail();
  }
}
