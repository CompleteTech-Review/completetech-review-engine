import {
  assessLoopQueryPoolWaves,
  type LoopQueryPoolWaveSnapshot,
} from './loop-query-pool-waves.js';

/** Compares analytical query dispatch lower bounds across explicitly sequential loop phases. */
export const LOOP_QUERY_SERIAL_WAVE_COST_VERSION = '1.0.0';

export const LOOP_QUERY_SERIAL_WAVE_COST_ENTRY_LIMIT = 10_000;
export const LOOP_QUERY_SERIAL_WAVE_COST_TEXT_LIMIT = 512;

export interface LoopQuerySerialWaveCostSnapshot {
  readonly complete: boolean;
  readonly snapshot: LoopQueryPoolWaveSnapshot;
  /** Caller-confirmed strictly sequential group identities, in execution order. */
  readonly phaseOrder: readonly string[];
}

export interface LoopQuerySerialWaveCostInput {
  readonly before: LoopQuerySerialWaveCostSnapshot;
  readonly after: LoopQuerySerialWaveCostSnapshot;
}

export interface LoopQuerySerialPhaseEstimate {
  readonly groupIdentity: string;
  readonly minimumWaves: number;
  readonly largestPerSiteWaves: number;
  readonly contentionWaves: number;
  readonly totalCalls: number;
}

export interface LoopQuerySerialRevisionEstimate {
  readonly totalMinimumWaves: number;
  readonly totalCalls: number;
  readonly phaseCount: number;
  readonly phases: readonly LoopQuerySerialPhaseEstimate[];
}

export type LoopQuerySerialWaveCostResult =
  | {
      readonly validatorVersion: typeof LOOP_QUERY_SERIAL_WAVE_COST_VERSION;
      readonly status: 'complete';
      readonly evidenceLevel: 'model_inferred';
      readonly before: LoopQuerySerialRevisionEstimate;
      readonly after: LoopQuerySerialRevisionEstimate;
      readonly minimumWavesIncreased: boolean;
      readonly serialSplitIncreasedDepth: boolean;
    }
  | {
      readonly validatorVersion: typeof LOOP_QUERY_SERIAL_WAVE_COST_VERSION;
      readonly status: 'inconclusive';
      readonly evidenceLevel: 'model_inferred';
      readonly before: null;
      readonly after: null;
      readonly minimumWavesIncreased: false;
      readonly serialSplitIncreasedDepth: false;
    };

function validText(
  value: unknown,
  limit = LOOP_QUERY_SERIAL_WAVE_COST_TEXT_LIMIT,
): value is string {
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

function inconclusive(): LoopQuerySerialWaveCostResult {
  return {
    validatorVersion: LOOP_QUERY_SERIAL_WAVE_COST_VERSION,
    status: 'inconclusive',
    evidenceLevel: 'model_inferred',
    before: null,
    after: null,
    minimumWavesIncreased: false,
    serialSplitIncreasedDepth: false,
  };
}

function safeAdd(a: number, b: number): number | null {
  if (a > Number.MAX_SAFE_INTEGER - b) return null;
  return a + b;
}

function evaluateRevision(
  revision: LoopQuerySerialWaveCostSnapshot,
): LoopQuerySerialRevisionEstimate | null {
  if (
    !revision ||
    typeof revision !== 'object' ||
    Array.isArray(revision) ||
    typeof revision.complete !== 'boolean' ||
    !Array.isArray(revision.phaseOrder) ||
    revision.phaseOrder.length > LOOP_QUERY_SERIAL_WAVE_COST_ENTRY_LIMIT
  )
    throw new Error('invalid loop query serial wave cost snapshot');

  const poolResult = assessLoopQueryPoolWaves({
    before: revision.snapshot,
    after: revision.snapshot,
  });

  const groupIds = new Set<string>();
  const siteMembership = new Map<string, string>();
  const groupCallTotals = new Map<string, number | null>();
  const siteCalls = new Map<string, number | null>();

  for (const site of revision.snapshot.sites) {
    siteCalls.set(siteKey(site.functionIdentity, site.siteIdentity), site.callCount);
  }

  for (const group of revision.snapshot.groups) {
    groupIds.add(group.groupIdentity);
    let groupTotal: number | null = 0;
    for (const member of group.sites) {
      const key = siteKey(member.functionIdentity, member.siteIdentity);
      const priorGroup = siteMembership.get(key);
      if (priorGroup !== undefined && priorGroup !== group.groupIdentity)
        throw new Error('ambiguous loop query serial phase site membership');
      siteMembership.set(key, group.groupIdentity);

      const calls = siteCalls.get(key) ?? null;
      if (calls === null) {
        groupTotal = null;
      } else if (groupTotal !== null) {
        groupTotal = safeAdd(groupTotal, calls);
      }
    }
    groupCallTotals.set(group.groupIdentity, groupTotal);
  }

  const seenPhases = new Set<string>();
  for (const groupIdentity of revision.phaseOrder) {
    if (!validText(groupIdentity)) throw new Error('invalid loop query serial phase identity');
    if (seenPhases.has(groupIdentity))
      throw new Error('duplicate loop query serial phase identity');
    if (!groupIds.has(groupIdentity)) throw new Error('unknown loop query serial phase identity');
    seenPhases.add(groupIdentity);
  }

  if (
    !revision.complete ||
    !revision.snapshot.complete ||
    poolResult.status !== 'complete' ||
    seenPhases.size !== groupIds.size
  ) {
    return null;
  }

  const groupEstimates = new Map(poolResult.groups.map((entry) => [entry.groupIdentity, entry]));
  const phases: LoopQuerySerialPhaseEstimate[] = [];
  let totalMinimumWaves = 0;
  let totalCalls = 0;

  for (const groupIdentity of revision.phaseOrder) {
    const estimate = groupEstimates.get(groupIdentity);
    const phaseCalls = groupCallTotals.get(groupIdentity);
    if (!estimate || phaseCalls === undefined || phaseCalls === null) return null;

    const nextWaves = safeAdd(totalMinimumWaves, estimate.after.minimumWaves);
    const nextCalls = safeAdd(totalCalls, phaseCalls);
    if (nextWaves === null || nextCalls === null) return null;

    totalMinimumWaves = nextWaves;
    totalCalls = nextCalls;
    phases.push({
      groupIdentity,
      minimumWaves: estimate.after.minimumWaves,
      largestPerSiteWaves: estimate.after.largestPerSiteWaves,
      contentionWaves: estimate.after.contentionWaves,
      totalCalls: phaseCalls,
    });
  }

  return {
    totalMinimumWaves,
    totalCalls,
    phaseCount: phases.length,
    phases,
  };
}

/**
 * Compares analytical minimum dispatch wave totals across caller-confirmed
 * sequential phase sequences within a loop iteration.
 *
 * Does not infer milliseconds, traffic, pool correctness, or real execution order.
 * Evidence is capped at `model_inferred`.
 */
export function assessLoopQuerySerialWaveCost(
  input: LoopQuerySerialWaveCostInput,
): LoopQuerySerialWaveCostResult {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query serial wave cost input');

  const before = evaluateRevision(input.before);
  const after = evaluateRevision(input.after);
  if (!before || !after) return inconclusive();

  const minimumWavesIncreased = after.totalMinimumWaves > before.totalMinimumWaves;
  const serialSplitIncreasedDepth =
    minimumWavesIncreased &&
    after.totalCalls === before.totalCalls &&
    after.phaseCount > before.phaseCount;

  return {
    validatorVersion: LOOP_QUERY_SERIAL_WAVE_COST_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    before,
    after,
    minimumWavesIncreased,
    serialSplitIncreasedDepth,
  };
}
