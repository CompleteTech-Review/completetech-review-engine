import { describe, expect, it } from 'vitest';
import {
  compareLedgerReplay,
  createLedgerPosting,
  type LedgerLeg,
  type LedgerMovement,
} from '../src/ledger-postings.js';
import {
  collectLedgerMismatch,
  type LedgerPage,
  type LedgerPageReader,
} from '../src/ledger-snapshot-pages.js';
import type { LedgerMismatchDecision } from '../src/ledger-mismatch-hold.js';

const TENANT_ID = 'tenant-eval';
const SNAPSHOT_ID = 'snapshot-eval-1';

/**
 * Synthetic movements including equal amounts (500n) under distinct keys
 * targeting different debit accounts and the same credit account, plus a
 * reverse-direction partial refund.
 */
const SYNTHETIC_MOVEMENTS: readonly LedgerMovement[] = [
  {
    tenantId: TENANT_ID,
    key: 'mv-alpha',
    debitAccount: 'customer-a',
    creditAccount: 'reserve',
    units: 500n,
  },
  {
    tenantId: TENANT_ID,
    key: 'mv-beta',
    debitAccount: 'customer-b',
    creditAccount: 'reserve',
    units: 500n,
  },
  {
    tenantId: TENANT_ID,
    key: 'mv-gamma',
    debitAccount: 'reserve',
    creditAccount: 'customer-a',
    units: 250n,
  },
];

interface OracleOutcome {
  ledgerBalanced: boolean;
  sourceBalanced: boolean;
  exactMultisetMatch: boolean;
  decision: LedgerMismatchDecision;
}

interface CaseDescriptor {
  id: string;
  sourcePermutation: readonly number[];
  ledgerPermutation: readonly number[];
  sourcePageSizes: readonly number[];
  ledgerPageSizes: readonly number[];
  mutation: string;
}

function formatCase(descriptor: CaseDescriptor): string {
  return JSON.stringify(descriptor);
}

function legSignature(leg: LedgerLeg): string {
  return `${leg.tenantId}\0${leg.key}\0${leg.account}\0${leg.units.toString()}`;
}

function isValidLeg(value: unknown, tenantId: string): value is LedgerLeg {
  if (typeof value !== 'object' || value === null) return false;
  const row = value as Record<string, unknown>;
  return (
    row.tenantId === tenantId &&
    typeof row.key === 'string' &&
    row.key.trim().length > 0 &&
    typeof row.account === 'string' &&
    row.account.trim().length > 0 &&
    typeof row.units === 'bigint' &&
    row.units !== 0n
  );
}

/**
 * Independent accounting oracle over raw leg arrays.
 * Does not call reconcileLedgerPostings or assessLedgerMismatch.
 */
function evaluateOracle(
  tenantId: string,
  ledgerEntries: readonly unknown[] | undefined,
  sourceEntries: readonly unknown[] | undefined,
): OracleOutcome {
  const checkStream = (entries: readonly unknown[] | undefined): boolean => {
    if (!entries) return false;
    const byKey = new Map<string, LedgerLeg[]>();
    for (const entry of entries) {
      if (!isValidLeg(entry, tenantId)) return false;
      const list = byKey.get(entry.key) ?? [];
      list.push(entry);
      byKey.set(entry.key, list);
    }
    for (const legs of byKey.values()) {
      if (legs.length !== 2) return false;
      const [first, second] = legs;
      if (!first || !second) return false;
      if (first.account === second.account) return false;
      if (first.units + second.units !== 0n) return false;
    }
    return true;
  };

  const countMultiset = (entries: readonly LedgerLeg[]): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const leg of entries) {
      const sig = legSignature(leg);
      counts.set(sig, (counts.get(sig) ?? 0) + 1);
    }
    return counts;
  };

  if (!ledgerEntries) {
    return {
      ledgerBalanced: false,
      sourceBalanced: checkStream(sourceEntries),
      exactMultisetMatch: false,
      decision: { observation: 'unavailable', hold: true, alert: { code: 'ledger_unavailable' } },
    };
  }

  const ledgerAllScoped = ledgerEntries.every(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      (entry as Record<string, unknown>).tenantId === tenantId,
  );
  if (!ledgerAllScoped) {
    return {
      ledgerBalanced: false,
      sourceBalanced: checkStream(sourceEntries),
      exactMultisetMatch: false,
      decision: { observation: 'unavailable', hold: true, alert: { code: 'ledger_unavailable' } },
    };
  }

  const ledgerBalanced = checkStream(ledgerEntries);
  if (!ledgerBalanced) {
    return {
      ledgerBalanced: false,
      sourceBalanced: checkStream(sourceEntries),
      exactMultisetMatch: false,
      decision: { observation: 'mismatch', hold: true, alert: { code: 'ledger_mismatch' } },
    };
  }

  const sourceBalanced = checkStream(sourceEntries);
  if (!sourceEntries || !sourceBalanced) {
    return {
      ledgerBalanced: true,
      sourceBalanced: false,
      exactMultisetMatch: false,
      decision: { observation: 'unavailable', hold: true, alert: { code: 'ledger_unavailable' } },
    };
  }

  const ledgerCounts = countMultiset(ledgerEntries as readonly LedgerLeg[]);
  const sourceCounts = countMultiset(sourceEntries as readonly LedgerLeg[]);
  let exactMultisetMatch = ledgerCounts.size === sourceCounts.size;
  if (exactMultisetMatch) {
    for (const [sig, count] of ledgerCounts) {
      if (sourceCounts.get(sig) !== count) {
        exactMultisetMatch = false;
        break;
      }
    }
  }

  return {
    ledgerBalanced: true,
    sourceBalanced: true,
    exactMultisetMatch,
    decision: exactMultisetMatch
      ? { observation: 'clean', hold: false, alert: null }
      : { observation: 'mismatch', hold: true, alert: { code: 'ledger_mismatch' } },
  };
}

function accountBalances(entries: readonly LedgerLeg[]): Map<string, bigint> {
  const balances = new Map<string, bigint>();
  for (const leg of entries) {
    balances.set(leg.account, (balances.get(leg.account) ?? 0n) + leg.units);
  }
  return balances;
}

function permute<T>(items: readonly T[], order: readonly number[]): T[] {
  return order.map((index) => {
    const item = items[index];
    if (item === undefined) throw new Error(`Permutation index out of bounds: ${index}`);
    return item;
  });
}

function splitBySizes<T>(items: readonly T[], sizes: readonly number[]): T[][] {
  const pages: T[][] = [];
  let offset = 0;
  for (const size of sizes) {
    if (offset >= items.length) break;
    pages.push(items.slice(offset, offset + size));
    offset += size;
  }
  if (offset < items.length) {
    pages.push(items.slice(offset));
  }
  return pages.length > 0 ? pages : [[]];
}

function makePageReader(
  pages: readonly (readonly unknown[])[],
  tenantId = TENANT_ID,
  snapshotId = SNAPSHOT_ID,
): LedgerPageReader {
  return async (cursor) => {
    const index = cursor === null ? 0 : Number(cursor);
    const entries = pages[index];
    if (!entries) return undefined;
    const nextCursor = index + 1 < pages.length ? String(index + 1) : null;
    const page: LedgerPage = { tenantId, snapshotId, entries, nextCursor };
    return page;
  };
}

/** Deterministic bounded set of 6-element permutations for 3 double-entry pairs. */
const BOUNDED_PERMUTATIONS: readonly (readonly number[])[] = [
  [0, 1, 2, 3, 4, 5], // pair order: d1, c1, d2, c2, d3, c3
  [5, 4, 3, 2, 1, 0], // full reverse
  [0, 2, 4, 1, 3, 5], // all debits first, then all credits
  [1, 3, 5, 0, 2, 4], // all credits first, then all debits
  [2, 5, 0, 3, 4, 1], // interleaved across distinct movements
  [4, 1, 2, 0, 5, 3], // rotated cross-pair shuffle
];

/** Page partitions that split debit and credit legs across page boundaries. */
const SPLIT_PAGE_SIZES: readonly (readonly number[])[] = [
  [2, 2, 2],
  [1, 2, 3],
  [3, 1, 2],
  [1, 1, 1, 1, 1, 1],
];

function applyMovementsWithRetries(deliveries: readonly LedgerMovement[]): {
  retainedByKey: Map<string, [LedgerLeg, LedgerLeg]>;
  acceptedCount: number;
  deduplicatedCount: number;
  rejectedCount: number;
} {
  const retainedByKey = new Map<string, [LedgerLeg, LedgerLeg]>();
  let acceptedCount = 0;
  let deduplicatedCount = 0;
  let rejectedCount = 0;

  for (const delivery of deliveries) {
    const mapKey = `${delivery.tenantId}\0${delivery.key}`;
    const existing = retainedByKey.get(mapKey);
    if (!existing) {
      retainedByKey.set(mapKey, createLedgerPosting(delivery));
      acceptedCount += 1;
    } else if (compareLedgerReplay(delivery, existing)) {
      deduplicatedCount += 1;
    } else {
      rejectedCount += 1;
    }
  }

  return { retainedByKey, acceptedCount, deduplicatedCount, rejectedCount };
}

describe('paged ledger reconciliation permutations and oracle', () => {
  const baseLegs: readonly LedgerLeg[] = SYNTHETIC_MOVEMENTS.flatMap((movement) =>
    createLedgerPosting(movement),
  );

  it('reconciles all bounded source/ledger permutations and page splits against the independent oracle', async () => {
    let checked = 0;
    for (const sourceOrder of BOUNDED_PERMUTATIONS) {
      for (const ledgerOrder of BOUNDED_PERMUTATIONS) {
        for (const pageSizes of SPLIT_PAGE_SIZES) {
          const sourceLegs = permute(baseLegs, sourceOrder);
          const ledgerLegs = permute(baseLegs, ledgerOrder);
          const sourcePages = splitBySizes(sourceLegs, pageSizes);
          const ledgerPages = splitBySizes(ledgerLegs, pageSizes);

          // Confirm at least one debit/credit pair spans page boundaries when pageSizes < 6
          if (pageSizes.length > 1 && sourceOrder === BOUNDED_PERMUTATIONS[2]) {
            expect(sourcePages[0]?.some((leg) => leg.units < 0n)).toBe(true);
            expect(sourcePages[0]?.every((leg) => leg.units < 0n)).toBe(true);
          }

          const descriptor: CaseDescriptor = {
            id: `clean-${checked}`,
            sourcePermutation: sourceOrder,
            ledgerPermutation: ledgerOrder,
            sourcePageSizes: pageSizes,
            ledgerPageSizes: pageSizes,
            mutation: 'none',
          };

          const oracle = evaluateOracle(TENANT_ID, ledgerLegs, sourceLegs);
          const actual = await collectLedgerMismatch({
            tenantId: TENANT_ID,
            snapshotId: SNAPSHOT_ID,
            ledgerReader: makePageReader(ledgerPages),
            sourceReader: makePageReader(sourcePages),
            previousHold: false,
          });

          expect(oracle.decision, formatCase(descriptor)).toEqual({
            observation: 'clean',
            hold: false,
            alert: null,
          });
          expect(actual, formatCase(descriptor)).toEqual(oracle.decision);
          checked += 1;
        }
      }
    }
    expect(checked).toBe(
      BOUNDED_PERMUTATIONS.length * BOUNDED_PERMUTATIONS.length * SPLIT_PAGE_SIZES.length,
    );
  });

  it('retains exactly one pair under exact retries and rejects conflicting replays', async () => {
    const [alpha, beta, gamma] = SYNTHETIC_MOVEMENTS;
    const deliveries: readonly LedgerMovement[] = [
      alpha!,
      beta!,
      alpha!, // exact retry
      gamma!,
      { ...alpha!, units: 501n }, // conflicting amount retry
      { ...beta!, creditAccount: 'other-account' }, // conflicting account retry
      beta!, // exact retry after conflict
    ];

    const store = applyMovementsWithRetries(deliveries);
    expect(store.acceptedCount).toBe(3);
    expect(store.deduplicatedCount).toBe(2);
    expect(store.rejectedCount).toBe(2);
    expect(store.retainedByKey.size).toBe(3);

    const retainedLegs = [...store.retainedByKey.values()].flat();
    expect(retainedLegs).toHaveLength(6);

    // Reversed retained pair still matches an exact replay
    const alphaRetained = store.retainedByKey.get(`${TENANT_ID}\0mv-alpha`)!;
    expect(compareLedgerReplay(alpha!, alphaRetained)).toBe(true);
    expect(compareLedgerReplay(alpha!, [alphaRetained[1], alphaRetained[0]])).toBe(true);
    // Missing leg never matches a replay
    expect(compareLedgerReplay(alpha!, [alphaRetained[0]])).toBe(false);

    // Equal-amount distinct keys retain distinct pairs
    const betaRetained = store.retainedByKey.get(`${TENANT_ID}\0mv-beta`)!;
    expect(alphaRetained[0].units).toBe(-500n);
    expect(betaRetained[0].units).toBe(-500n);
    expect(alphaRetained[0].key).not.toBe(betaRetained[0].key);

    // Reconcile the retained ledger across split/permuted pages
    const actual = await collectLedgerMismatch({
      tenantId: TENANT_ID,
      snapshotId: SNAPSHOT_ID,
      ledgerReader: makePageReader(
        splitBySizes(permute(retainedLegs, [0, 2, 4, 1, 3, 5]), [2, 2, 2]),
      ),
      sourceReader: makePageReader(splitBySizes(permute(baseLegs, [5, 4, 3, 2, 1, 0]), [1, 3, 2])),
      previousHold: false,
    });
    expect(actual).toEqual({ observation: 'clean', hold: false, alert: null });
  });

  it('cannot reconcile a missing leg or changed amount across paged permutations', async () => {
    const mutations: readonly { name: string; ledger: LedgerLeg[]; source: LedgerLeg[] }[] = [
      {
        name: 'missing-debit-leg-alpha',
        ledger: baseLegs.filter((leg) => !(leg.key === 'mv-alpha' && leg.units < 0n)),
        source: [...baseLegs],
      },
      {
        name: 'missing-credit-leg-beta',
        ledger: baseLegs.filter((leg) => !(leg.key === 'mv-beta' && leg.units > 0n)),
        source: [...baseLegs],
      },
      {
        name: 'changed-single-leg-amount',
        ledger: baseLegs.map((leg) =>
          leg.key === 'mv-gamma' && leg.units > 0n ? { ...leg, units: 251n } : leg,
        ),
        source: [...baseLegs],
      },
      {
        name: 'changed-balanced-pair-amount',
        ledger: baseLegs.map((leg) =>
          leg.key === 'mv-alpha' ? { ...leg, units: leg.units < 0n ? -501n : 501n } : leg,
        ),
        source: [...baseLegs],
      },
      {
        name: 'source-missing-leg',
        ledger: [...baseLegs],
        source: baseLegs.filter((leg) => !(leg.key === 'mv-gamma' && leg.units > 0n)),
      },
    ];

    for (const { name, ledger, source } of mutations) {
      const descriptor: CaseDescriptor = {
        id: `mutation-${name}`,
        sourcePermutation: source.map((_, index) => index),
        ledgerPermutation: ledger.map((_, index) => index).reverse(),
        sourcePageSizes: [2, 2, 2],
        ledgerPageSizes: [1, 2, 3],
        mutation: name,
      };
      const reversedLedger = [...ledger].reverse();
      const oracle = evaluateOracle(TENANT_ID, reversedLedger, source);
      const actual = await collectLedgerMismatch({
        tenantId: TENANT_ID,
        snapshotId: SNAPSHOT_ID,
        ledgerReader: makePageReader(splitBySizes(reversedLedger, descriptor.ledgerPageSizes)),
        sourceReader: makePageReader(splitBySizes(source, descriptor.sourcePageSizes)),
        previousHold: false,
      });

      expect(actual.observation, formatCase(descriptor)).not.toBe('clean');
      expect(actual.hold, formatCase(descriptor)).toBe(true);
      expect(actual, formatCase(descriptor)).toEqual(oracle.decision);
    }
  });

  it('detects a balanced but incorrectly paired transfer with identical account totals', async () => {
    // Swap customer-a and customer-b between equal-amount movements mv-alpha and mv-beta.
    const mispairedLedger: LedgerLeg[] = baseLegs.map((leg) => {
      if (leg.key === 'mv-alpha' && leg.account === 'customer-a') {
        return { ...leg, account: 'customer-b' };
      }
      if (leg.key === 'mv-beta' && leg.account === 'customer-b') {
        return { ...leg, account: 'customer-a' };
      }
      return leg;
    });

    // Verify per-account net balances are identical to the source (aggregate balances alone miss this).
    expect(accountBalances(mispairedLedger)).toEqual(accountBalances(baseLegs));

    const descriptor: CaseDescriptor = {
      id: 'mispaired-equal-transfer',
      sourcePermutation: BOUNDED_PERMUTATIONS[0]!,
      ledgerPermutation: BOUNDED_PERMUTATIONS[2]!,
      sourcePageSizes: [2, 2, 2],
      ledgerPageSizes: [3, 3],
      mutation: 'swap-customer-a-and-b-between-mv-alpha-and-mv-beta',
    };

    const permutedLedger = permute(mispairedLedger, descriptor.ledgerPermutation);
    const oracle = evaluateOracle(TENANT_ID, permutedLedger, baseLegs);
    expect(oracle.ledgerBalanced, formatCase(descriptor)).toBe(true);
    expect(oracle.sourceBalanced, formatCase(descriptor)).toBe(true);
    expect(oracle.exactMultisetMatch, formatCase(descriptor)).toBe(false);

    for (const previousHold of [false, true]) {
      const actual = await collectLedgerMismatch({
        tenantId: TENANT_ID,
        snapshotId: SNAPSHOT_ID,
        ledgerReader: makePageReader(splitBySizes(permutedLedger, descriptor.ledgerPageSizes)),
        sourceReader: makePageReader(splitBySizes(baseLegs, descriptor.sourcePageSizes)),
        previousHold,
      });
      expect(actual, formatCase(descriptor)).toEqual({
        observation: 'mismatch',
        hold: true,
        alert: { code: 'ledger_mismatch' },
      });
    }
  });

  it('holds on an interrupted source read and releases only after a complete matching snapshot', async () => {
    const ledgerPages = splitBySizes(permute(baseLegs, BOUNDED_PERMUTATIONS[2]!), [2, 2, 2]);
    const completeSourcePages = splitBySizes(
      permute(baseLegs, BOUNDED_PERMUTATIONS[3]!),
      [1, 2, 3],
    );

    // Step 1: clean baseline
    const baseline = await collectLedgerMismatch({
      tenantId: TENANT_ID,
      snapshotId: SNAPSHOT_ID,
      ledgerReader: makePageReader(ledgerPages),
      sourceReader: makePageReader(completeSourcePages),
      previousHold: false,
    });
    expect(baseline).toEqual({ observation: 'clean', hold: false, alert: null });

    // Step 2: interrupted source read (second page fails) with previousHold: false
    const interruptedSource: LedgerPageReader = async (cursor) => {
      if (cursor === null) {
        return {
          tenantId: TENANT_ID,
          snapshotId: SNAPSHOT_ID,
          entries: completeSourcePages[0]!,
          nextCursor: '1',
        };
      }
      throw new Error(`interrupted read for ${TENANT_ID} at ${cursor}`);
    };
    const interrupted = await collectLedgerMismatch({
      tenantId: TENANT_ID,
      snapshotId: SNAPSHOT_ID,
      ledgerReader: makePageReader(ledgerPages),
      sourceReader: interruptedSource,
      previousHold: baseline.hold,
    });
    expect(interrupted).toEqual({
      observation: 'unavailable',
      hold: true,
      alert: { code: 'ledger_unavailable' },
    });
    expect(JSON.stringify(interrupted)).not.toMatch(/tenant-eval|mv-alpha|customer-a|reserve|500/);

    // Step 3: interrupted source read keeps hold asserted when previousHold is true
    const stillInterrupted = await collectLedgerMismatch({
      tenantId: TENANT_ID,
      snapshotId: SNAPSHOT_ID,
      ledgerReader: makePageReader(ledgerPages),
      sourceReader: async (cursor) =>
        cursor === null
          ? {
              tenantId: TENANT_ID,
              snapshotId: SNAPSHOT_ID,
              entries: completeSourcePages[0]!,
              nextCursor: '1',
            }
          : undefined,
      previousHold: interrupted.hold,
    });
    expect(stillInterrupted).toEqual({
      observation: 'unavailable',
      hold: true,
      alert: { code: 'ledger_unavailable' },
    });

    // Step 4: complete matching source snapshot releases the hold
    const recovered = await collectLedgerMismatch({
      tenantId: TENANT_ID,
      snapshotId: SNAPSHOT_ID,
      ledgerReader: makePageReader(ledgerPages),
      sourceReader: makePageReader(completeSourcePages),
      previousHold: stillInterrupted.hold,
    });
    expect(recovered).toEqual({ observation: 'clean', hold: false, alert: null });
  });

  it('produces a deterministic reproducible failing-case descriptor', async () => {
    const failingCase: CaseDescriptor = {
      id: 'repro-changed-amount-001',
      sourcePermutation: BOUNDED_PERMUTATIONS[0]!,
      ledgerPermutation: BOUNDED_PERMUTATIONS[4]!,
      sourcePageSizes: [2, 2, 2],
      ledgerPageSizes: [1, 2, 3],
      mutation: 'mv-beta-credit-units-500-to-501',
    };
    const mutated = baseLegs.map((leg) =>
      leg.key === 'mv-beta' && leg.units === 500n ? { ...leg, units: 501n } : leg,
    );
    const ledger = permute(mutated, failingCase.ledgerPermutation);
    const source = permute(baseLegs, failingCase.sourcePermutation);

    const run = async () =>
      collectLedgerMismatch({
        tenantId: TENANT_ID,
        snapshotId: SNAPSHOT_ID,
        ledgerReader: makePageReader(splitBySizes(ledger, failingCase.ledgerPageSizes)),
        sourceReader: makePageReader(splitBySizes(source, failingCase.sourcePageSizes)),
        previousHold: false,
      });

    const first = await run();
    const second = await run();
    expect(first).toEqual(second);
    expect(first).toEqual({
      observation: 'mismatch',
      hold: true,
      alert: { code: 'ledger_mismatch' },
    });
    expect(JSON.parse(formatCase(failingCase))).toEqual(failingCase);
  });
});
