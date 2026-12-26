/** Units are integer ten-thousandths of a review unit. */
export interface LedgerMovement {
  tenantId: string;
  key: string;
  debitAccount: string;
  creditAccount: string;
  units: bigint;
}

export interface LedgerLeg {
  tenantId: string;
  key: string;
  account: string;
  units: bigint;
}

export function createLedgerPosting(movement: LedgerMovement): [LedgerLeg, LedgerLeg] {
  const { tenantId, key, debitAccount, creditAccount, units } = movement;
  if (
    !tenantId.trim() ||
    !key.trim() ||
    !debitAccount.trim() ||
    !creditAccount.trim() ||
    debitAccount === creditAccount ||
    typeof units !== 'bigint' ||
    units <= 0n
  )
    throw new Error('Invalid ledger movement');
  return [
    { tenantId, key, account: debitAccount, units: -units },
    { tenantId, key, account: creditAccount, units },
  ];
}

/** Check complete, consistently scoped snapshots, not partial pages. */
export function reconcileLedgerPostings(
  entries: readonly LedgerLeg[],
): { tenantId: string; key: string }[] {
  const groups = new Map<string, Map<string, LedgerLeg[]>>();
  for (const entry of entries) {
    let tenant = groups.get(entry.tenantId);
    if (!tenant) {
      tenant = new Map();
      groups.set(entry.tenantId, tenant);
    }
    const legs = tenant.get(entry.key) ?? [];
    legs.push(entry);
    tenant.set(entry.key, legs);
  }
  const mismatches: { tenantId: string; key: string }[] = [];
  for (const [tenantId, tenant] of groups) {
    for (const [key, legs] of tenant) {
      const [a, b] = legs;
      if (
        !tenantId.trim() ||
        !key.trim() ||
        legs.length !== 2 ||
        !a ||
        !b ||
        !a.account.trim() ||
        !b.account.trim() ||
        a.account === b.account ||
        typeof a.units !== 'bigint' ||
        typeof b.units !== 'bigint' ||
        a.units === 0n ||
        a.units + b.units !== 0n
      )
        mismatches.push({ tenantId, key });
    }
  }
  return mismatches.sort((a, b) =>
    a.tenantId < b.tenantId
      ? -1
      : a.tenantId > b.tenantId
        ? 1
        : a.key < b.key
          ? -1
          : a.key > b.key
            ? 1
            : 0,
  );
}

/** Compare a retained pair with the full requested movement; callers must serialize writes. */
export function compareLedgerReplay(
  movement: LedgerMovement,
  retained: readonly LedgerLeg[],
): boolean {
  const expected = createLedgerPosting(movement);
  if (retained.length !== 2) return false;
  return expected.every((leg) =>
    retained.some(
      (actual) =>
        actual.tenantId === leg.tenantId &&
        actual.key === leg.key &&
        actual.account === leg.account &&
        actual.units === leg.units,
    ),
  );
}
