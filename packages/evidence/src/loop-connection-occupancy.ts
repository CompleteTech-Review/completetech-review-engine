/** Estimates per-site loop connection demand from caller-normalized bounds. */
export const LOOP_CONNECTION_OCCUPANCY_VERSION = '1.0.0';

export interface LoopConnectionOccupancySite {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly multiplicity: 'unknown' | 'single' | 'repeated';
  readonly loopBounds: readonly (number | null)[];
  readonly callsPerIteration: 1 | 'unknown';
  /** Trusted upper bound on simultaneously active loop iterations. */
  readonly parallelism: number | null;
  /** Connections held by one active iteration at this site. */
  readonly connectionsPerActiveIteration: number | null;
}

export interface LoopConnectionOccupancySnapshot {
  readonly complete: boolean;
  /** Stable identifier for the compared pool. */
  readonly poolIdentity: string;
  /** Explicit positive pool budget; null means unavailable. */
  readonly poolLimit: number | null;
  readonly sites: readonly LoopConnectionOccupancySite[];
}

export interface LoopConnectionOccupancyInput {
  readonly before: LoopConnectionOccupancySnapshot;
  readonly after: LoopConnectionOccupancySnapshot;
}

interface Occupancy {
  readonly file: string;
  readonly line: number;
  readonly activeIterations: number;
  readonly connectionsPerActiveIteration: number;
  readonly connectionDemand: number;
  readonly poolLimit: number;
}

export type LoopConnectionOccupancyDiagnostic =
  | {
      readonly code: 'pool-budget-crossing' | 'above-budget-increase';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: Occupancy;
      readonly after: Occupancy;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const SITE_LIMIT = 10_000;
const LOOP_DEPTH_LIMIT = 256;

function validText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function validFile(value: unknown): value is string {
  return (
    validText(value, 1024) &&
    /^[A-Za-z0-9_@./-]+$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function siteKey(functionIdentity: string, siteIdentity: string): string {
  return `${functionIdentity.length}:${functionIdentity}${siteIdentity}`;
}

function iterationsFor(bounds: readonly (number | null)[]): number | null {
  if (bounds.some((bound) => bound === null)) return null;
  if (bounds.some((bound) => bound === 0)) return 0;
  let product = 1;
  for (const bound of bounds) {
    if (bound === null) return null;
    if (product > Number.MAX_SAFE_INTEGER / bound) return null;
    product *= bound;
  }
  return product;
}

function normalizeSnapshot(
  value: LoopConnectionOccupancySnapshot,
): Map<string, LoopConnectionOccupancySite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites) ||
    !validText(value.poolIdentity, 512) ||
    (value.poolLimit !== null && (!Number.isSafeInteger(value.poolLimit) || value.poolLimit < 1))
  )
    throw new Error('invalid loop connection occupancy snapshot');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('oversized loop connection occupancy inventory');
  const sites = new Map<string, LoopConnectionOccupancySite>();
  const functionNames = new Map<string, string>();
  for (const site of value.sites) {
    if (
      !site ||
      typeof site !== 'object' ||
      Array.isArray(site) ||
      !validText(site.functionIdentity, 512) ||
      !validText(site.siteIdentity, 512) ||
      !validText(site.functionName, 512) ||
      !validFile(site.file) ||
      !Number.isSafeInteger(site.line) ||
      site.line < 1 ||
      !['unknown', 'single', 'repeated'].includes(site.multiplicity) ||
      !Array.isArray(site.loopBounds) ||
      site.loopBounds.length > LOOP_DEPTH_LIMIT ||
      site.loopBounds.some(
        (bound: unknown) =>
          bound !== null && (!Number.isSafeInteger(bound) || (bound as number) < 0),
      ) ||
      ![1, 'unknown'].includes(site.callsPerIteration) ||
      (site.parallelism !== null &&
        (!Number.isSafeInteger(site.parallelism) || site.parallelism < 1)) ||
      (site.connectionsPerActiveIteration !== null &&
        (!Number.isSafeInteger(site.connectionsPerActiveIteration) ||
          site.connectionsPerActiveIteration < 1))
    )
      throw new Error('invalid loop connection occupancy site');
    const key = siteKey(site.functionIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop connection occupancy site');
    const priorName = functionNames.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop connection occupancy function identity');
    functionNames.set(site.functionIdentity, site.functionName);
    sites.set(key, { ...site, loopBounds: [...site.loopBounds] });
  }
  return sites;
}

/** Caller establishes stable identities, completeness, parallelism, and pool attribution. */
export function compareLoopConnectionOccupancy(input: LoopConnectionOccupancyInput): {
  readonly validatorVersion: typeof LOOP_CONNECTION_OCCUPANCY_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopConnectionOccupancyDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop connection occupancy input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const inconclusive = () => ({
    validatorVersion: LOOP_CONNECTION_OCCUPANCY_VERSION as typeof LOOP_CONNECTION_OCCUPANCY_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  });
  if (
    !input.before.complete ||
    !input.after.complete ||
    input.before.poolIdentity !== input.after.poolIdentity ||
    input.before.poolLimit === null ||
    input.after.poolLimit === null
  )
    return inconclusive();

  const diagnostics: LoopConnectionOccupancyDiagnostic[] = [];
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  for (const key of keys) {
    const previous = before.get(key);
    const current = after.get(key);
    if (
      !previous ||
      !current ||
      previous.multiplicity !== 'repeated' ||
      current.multiplicity !== 'repeated'
    )
      continue;
    if (
      previous.callsPerIteration !== 1 ||
      current.callsPerIteration !== 1 ||
      previous.parallelism === null ||
      current.parallelism === null ||
      previous.connectionsPerActiveIteration === null ||
      current.connectionsPerActiveIteration === null
    )
      return inconclusive();
    const beforeIterations = iterationsFor(previous.loopBounds);
    const afterIterations = iterationsFor(current.loopBounds);
    if (beforeIterations === null || afterIterations === null) return inconclusive();
    const beforeActive = Math.min(beforeIterations, previous.parallelism);
    const afterActive = Math.min(afterIterations, current.parallelism);
    if (
      (beforeActive !== 0 &&
        previous.connectionsPerActiveIteration > Number.MAX_SAFE_INTEGER / beforeActive) ||
      (afterActive !== 0 &&
        current.connectionsPerActiveIteration > Number.MAX_SAFE_INTEGER / afterActive)
    )
      return inconclusive();
    const beforeDemand = beforeActive * previous.connectionsPerActiveIteration;
    const afterDemand = afterActive * current.connectionsPerActiveIteration;
    const beforeOccupancy: Occupancy = {
      file: previous.file,
      line: previous.line,
      activeIterations: beforeActive,
      connectionsPerActiveIteration: previous.connectionsPerActiveIteration,
      connectionDemand: beforeDemand,
      poolLimit: input.before.poolLimit,
    };
    const afterOccupancy: Occupancy = {
      file: current.file,
      line: current.line,
      activeIterations: afterActive,
      connectionsPerActiveIteration: current.connectionsPerActiveIteration,
      connectionDemand: afterDemand,
      poolLimit: input.after.poolLimit,
    };
    const crossed = beforeDemand <= input.before.poolLimit && afterDemand > input.after.poolLimit;
    const increasedAbove =
      beforeDemand > input.before.poolLimit &&
      afterDemand > input.after.poolLimit &&
      afterDemand > beforeDemand;
    if (crossed || increasedAbove)
      diagnostics.push({
        code: crossed ? 'pool-budget-crossing' : 'above-budget-increase',
        functionIdentity: current.functionIdentity,
        siteIdentity: current.siteIdentity,
        functionName: current.functionName,
        before: beforeOccupancy,
        after: afterOccupancy,
        evidenceLevel: 'model_inferred',
      });
  }
  return {
    validatorVersion: LOOP_CONNECTION_OCCUPANCY_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
