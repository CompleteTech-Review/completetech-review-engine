import {
  assessLoopQueryPoolWaves,
  type LoopQueryPoolWaveGroup,
  type LoopQueryPoolWaveSite,
  type LoopQueryPoolWaveSnapshot,
} from './loop-query-pool-waves.js';

/** Compares nominal and usable query dispatch waves after accounting for reserved connections. */
export const LOOP_QUERY_RESERVED_POOL_WAVES_VERSION = '1.0.0';

export interface LoopQueryReservedPoolWaveReservation {
  readonly poolIdentity: string;
  /** Connections explicitly reserved and unavailable to the dispatch group, or null when unknown. */
  readonly reservedConnections: number | null;
}

export interface LoopQueryReservedPoolWaveSnapshot extends LoopQueryPoolWaveSnapshot {
  /** Explicit per-pool reserved connection counts for pools referenced in this snapshot. */
  readonly reservations: readonly LoopQueryReservedPoolWaveReservation[];
}

export interface LoopQueryReservedPoolWavesInput {
  readonly before: LoopQueryReservedPoolWaveSnapshot;
  readonly after: LoopQueryReservedPoolWaveSnapshot;
}

export type ReservedPoolUsableState =
  | {
      readonly status: 'finite';
      /** Analytical lower bound on dispatch waves using usable (unreserved) capacity. */
      readonly minimumWaves: number;
      /** Pool identities achieving minimumWaves (empty when minimumWaves is 0). */
      readonly limitingPoolIdentities: readonly string[];
      /** Largest per-site wave lower bound using usable capacity without competing sites. */
      readonly largestPerSiteWaves: number;
      /** Additional waves caused by simultaneous sites sharing usable pool capacity. */
      readonly contentionWaves: number;
    }
  | {
      readonly status: 'blocked';
      /** Pool identities with pending calls and zero usable capacity. */
      readonly blockedPoolIdentities: readonly string[];
    };

export interface ReservedPoolWavePoolBreakdown {
  readonly poolIdentity: string;
  readonly callCount: number;
  readonly nominalCapacity: number;
  readonly reservedConnections: number;
  readonly usableCapacity: number;
  readonly nominalWaves: number;
  readonly usableStatus: 'finite' | 'blocked';
  /** Finite wave lower bound when usableStatus is 'finite', otherwise null. */
  readonly usableWaves: number | null;
}

export interface ReservedPoolWaveEstimate {
  readonly nominalMinimumWaves: number;
  readonly nominalLimitingPoolIdentities: readonly string[];
  readonly nominalLargestPerSiteWaves: number;
  readonly nominalContentionWaves: number;
  readonly usable: ReservedPoolUsableState;
  readonly pools: readonly ReservedPoolWavePoolBreakdown[];
}

export interface LoopQueryReservedPoolWaveGroupResult {
  readonly groupIdentity: string;
  readonly before: ReservedPoolWaveEstimate;
  readonly after: ReservedPoolWaveEstimate;
  /** Change in nominal minimum dispatch waves (after - before). */
  readonly nominalWavesDelta: number;
  /** Change in finite usable minimum waves (after - before), or null when either revision is blocked. */
  readonly usableWavesDelta: number | null;
  /** True when usable capacity regressed (increased finite waves or finite -> blocked). */
  readonly usableRegression: boolean;
  /** True when nominal minimum waves did not increase, yet usable capacity regressed. */
  readonly hiddenRegression: boolean;
  /** Pool identities limiting the after revision's usable waves (blocked pools take precedence). */
  readonly limitingPoolIdentities: readonly string[];
}

export type LoopQueryReservedPoolWavesResult =
  | {
      readonly validatorVersion: typeof LOOP_QUERY_RESERVED_POOL_WAVES_VERSION;
      readonly status: 'complete';
      readonly evidenceLevel: 'model_inferred';
      readonly groups: readonly LoopQueryReservedPoolWaveGroupResult[];
    }
  | {
      readonly validatorVersion: typeof LOOP_QUERY_RESERVED_POOL_WAVES_VERSION;
      readonly status: 'inconclusive';
      readonly evidenceLevel: 'model_inferred';
      readonly groups: readonly [];
    };

const ENTRY_LIMIT = 10_000;

function validText(value: unknown, limit = 512): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}

function siteKey(functionIdentity: string, siteIdentity: string): string {
  return `${functionIdentity.length}:${functionIdentity}${siteIdentity}`;
}

function ceilDiv(count: number, capacity: number): number {
  if (count === 0) return 0;
  return Math.floor(count / capacity) + (count % capacity === 0 ? 0 : 1);
}

function inconclusive(): LoopQueryReservedPoolWavesResult {
  return {
    validatorVersion: LOOP_QUERY_RESERVED_POOL_WAVES_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    groups: [],
  };
}

function normalizeReservations(
  snapshot: LoopQueryReservedPoolWaveSnapshot,
): Map<string, number | null> {
  if (!Array.isArray(snapshot.reservations) || snapshot.reservations.length > ENTRY_LIMIT) {
    throw new Error('invalid loop query pool reservations');
  }

  const capacities = new Map<string, number>();
  for (const site of snapshot.sites) {
    if (site.pool !== null) {
      capacities.set(site.pool.poolIdentity, site.pool.capacity);
    }
  }

  const reservations = new Map<string, number | null>();
  for (const entry of snapshot.reservations) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      Array.isArray(entry) ||
      !validText(entry.poolIdentity) ||
      (entry.reservedConnections !== null &&
        (!Number.isSafeInteger(entry.reservedConnections) || entry.reservedConnections < 0))
    ) {
      throw new Error('invalid loop query pool reservation');
    }
    if (reservations.has(entry.poolIdentity)) {
      throw new Error('duplicate loop query pool reservation');
    }
    const capacity = capacities.get(entry.poolIdentity);
    if (capacity === undefined) {
      throw new Error('unknown loop query pool reservation identity');
    }
    if (entry.reservedConnections !== null && entry.reservedConnections > capacity) {
      throw new Error('loop query pool reservation exceeds capacity');
    }
    reservations.set(entry.poolIdentity, entry.reservedConnections);
  }
  return reservations;
}

function indexSites(sites: readonly LoopQueryPoolWaveSite[]): Map<string, LoopQueryPoolWaveSite> {
  const map = new Map<string, LoopQueryPoolWaveSite>();
  for (const site of sites) {
    map.set(siteKey(site.functionIdentity, site.siteIdentity), site);
  }
  return map;
}

function estimateGroup(
  group: LoopQueryPoolWaveGroup,
  sites: Map<string, LoopQueryPoolWaveSite>,
  reservations: Map<string, number | null>,
  nominal: {
    readonly minimumWaves: number;
    readonly largestPerSiteWaves: number;
    readonly contentionWaves: number;
  },
): ReservedPoolWaveEstimate | null {
  const poolTotals = new Map<string, { capacity: number; count: number; reserved: number }>();
  let usableLargestPerSiteWaves = 0;

  for (const member of group.sites) {
    const site = sites.get(siteKey(member.functionIdentity, member.siteIdentity));
    if (!site || site.callCount === null || site.pool === null) return null;

    const reserved = reservations.get(site.pool.poolIdentity);
    if (reserved === undefined || reserved === null) return null;

    const usableCapacity = site.pool.capacity - reserved;
    if (site.callCount > 0 && usableCapacity > 0) {
      usableLargestPerSiteWaves = Math.max(
        usableLargestPerSiteWaves,
        ceilDiv(site.callCount, usableCapacity),
      );
    }

    const pool = poolTotals.get(site.pool.poolIdentity) ?? {
      capacity: site.pool.capacity,
      count: 0,
      reserved,
    };
    if (site.callCount > Number.MAX_SAFE_INTEGER - pool.count) return null;
    pool.count += site.callCount;
    poolTotals.set(site.pool.poolIdentity, pool);
  }

  const pools: ReservedPoolWavePoolBreakdown[] = [];
  const nominalLimiting: string[] = [];
  const usableLimiting: string[] = [];
  const blockedPools: string[] = [];
  let usableMinimumWaves = 0;

  for (const [poolIdentity, pool] of [...poolTotals.entries()].sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const usableCapacity = pool.capacity - pool.reserved;
    const nominalWaves = ceilDiv(pool.count, pool.capacity);
    if (nominal.minimumWaves > 0 && nominalWaves === nominal.minimumWaves) {
      nominalLimiting.push(poolIdentity);
    }

    if (pool.count === 0) {
      pools.push({
        poolIdentity,
        callCount: 0,
        nominalCapacity: pool.capacity,
        reservedConnections: pool.reserved,
        usableCapacity,
        nominalWaves,
        usableStatus: 'finite',
        usableWaves: 0,
      });
      continue;
    }

    if (usableCapacity === 0) {
      blockedPools.push(poolIdentity);
      pools.push({
        poolIdentity,
        callCount: pool.count,
        nominalCapacity: pool.capacity,
        reservedConnections: pool.reserved,
        usableCapacity,
        nominalWaves,
        usableStatus: 'blocked',
        usableWaves: null,
      });
      continue;
    }

    const usableWaves = ceilDiv(pool.count, usableCapacity);
    if (usableWaves > usableMinimumWaves) {
      usableMinimumWaves = usableWaves;
      usableLimiting.length = 0;
      usableLimiting.push(poolIdentity);
    } else if (usableWaves === usableMinimumWaves) {
      usableLimiting.push(poolIdentity);
    }

    pools.push({
      poolIdentity,
      callCount: pool.count,
      nominalCapacity: pool.capacity,
      reservedConnections: pool.reserved,
      usableCapacity,
      nominalWaves,
      usableStatus: 'finite',
      usableWaves,
    });
  }

  const usable: ReservedPoolUsableState =
    blockedPools.length > 0
      ? { status: 'blocked', blockedPoolIdentities: blockedPools }
      : {
          status: 'finite',
          minimumWaves: usableMinimumWaves,
          limitingPoolIdentities: usableMinimumWaves === 0 ? [] : usableLimiting,
          largestPerSiteWaves: usableLargestPerSiteWaves,
          contentionWaves: usableMinimumWaves - usableLargestPerSiteWaves,
        };

  return {
    nominalMinimumWaves: nominal.minimumWaves,
    nominalLimitingPoolIdentities: nominalLimiting,
    nominalLargestPerSiteWaves: nominal.largestPerSiteWaves,
    nominalContentionWaves: nominal.contentionWaves,
    usable,
    pools,
  };
}

/**
 * Compares nominal and usable dispatch wave lower bounds across two revisions,
 * using caller-supplied reserved connection counts per shared pool identity.
 */
export function assessLoopQueryReservedPoolWaves(
  input: LoopQueryReservedPoolWavesInput,
): LoopQueryReservedPoolWavesResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('invalid loop query reserved pool waves input');
  }

  const nominalResult = assessLoopQueryPoolWaves({
    before: input.before,
    after: input.after,
  });

  const beforeReservations = normalizeReservations(input.before);
  const afterReservations = normalizeReservations(input.after);

  if (nominalResult.status === 'inconclusive') {
    return inconclusive();
  }

  const beforeSites = indexSites(input.before.sites);
  const afterSites = indexSites(input.after.sites);
  const beforeGroups = new Map(input.before.groups.map((group) => [group.groupIdentity, group]));
  const afterGroups = new Map(input.after.groups.map((group) => [group.groupIdentity, group]));

  const groups: LoopQueryReservedPoolWaveGroupResult[] = [];
  for (const nominalGroup of nominalResult.groups) {
    const beforeGroup = beforeGroups.get(nominalGroup.groupIdentity);
    const afterGroup = afterGroups.get(nominalGroup.groupIdentity);
    if (!beforeGroup || !afterGroup) return inconclusive();

    const beforeEstimate = estimateGroup(
      beforeGroup,
      beforeSites,
      beforeReservations,
      nominalGroup.before,
    );
    const afterEstimate = estimateGroup(
      afterGroup,
      afterSites,
      afterReservations,
      nominalGroup.after,
    );
    if (!beforeEstimate || !afterEstimate) return inconclusive();

    const nominalWavesDelta =
      afterEstimate.nominalMinimumWaves - beforeEstimate.nominalMinimumWaves;
    const usableWavesDelta =
      beforeEstimate.usable.status === 'finite' && afterEstimate.usable.status === 'finite'
        ? afterEstimate.usable.minimumWaves - beforeEstimate.usable.minimumWaves
        : null;
    const usableRegression =
      (beforeEstimate.usable.status === 'finite' && afterEstimate.usable.status === 'blocked') ||
      (usableWavesDelta !== null && usableWavesDelta > 0);
    const hiddenRegression = nominalWavesDelta <= 0 && usableRegression;
    const limitingPoolIdentities =
      afterEstimate.usable.status === 'blocked'
        ? afterEstimate.usable.blockedPoolIdentities
        : afterEstimate.usable.limitingPoolIdentities;

    groups.push({
      groupIdentity: nominalGroup.groupIdentity,
      before: beforeEstimate,
      after: afterEstimate,
      nominalWavesDelta,
      usableWavesDelta,
      usableRegression,
      hiddenRegression,
      limitingPoolIdentities,
    });
  }

  return {
    validatorVersion: LOOP_QUERY_RESERVED_POOL_WAVES_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    groups,
  };
}
