/** Compares caller-normalized finite LRU key traces; it does not inspect or execute code. */
export const LOOP_QUERY_KEY_REVISIT_DISTANCE_VERSION = '1.0.0';

export type LoopQueryKeyOrder = 'known' | 'unknown';

export type LoopQueryKeyRevisitEvent =
  | {
      readonly kind: 'read';
      readonly iteration: number;
      /** Opaque caller-supplied key token used only for equality; never emitted in output. */
      readonly key: string;
    }
  | {
      readonly kind: 'invalidate';
      readonly iteration: number;
    };

export interface LoopQueryKeyRevisitSite {
  /** Stable identity of the enclosing loop, including nesting context. */
  readonly loopIdentity: string;
  /** Stable identity of this read site within its loop. */
  readonly siteIdentity: string;
  readonly loopName: string;
  readonly file: string;
  readonly line: number;
  /** Caller-owned identity for the values used as the read key. */
  readonly keyIdentity: string;
  /** Caller-owned query identity; it is never inferred from query text. */
  readonly queryIdentity: string;
  /** Explicit cache scope identity; null when unknown or not established. */
  readonly cacheScope: string | null;
  /** Explicit bounded LRU cache capacity; null when unknown or not established. */
  readonly capacity: number | null;
  /** Whether event order in the finite trace is established by the caller. */
  readonly order: LoopQueryKeyOrder;
  /** Finite ordered trace of reads and invalidations; null when unavailable. */
  readonly events: readonly LoopQueryKeyRevisitEvent[] | null;
}

export interface LoopQueryKeyRevisitSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryKeyRevisitSite[];
}

export interface LoopQueryKeyRevisitDistanceInput {
  readonly before: LoopQueryKeyRevisitSnapshot;
  readonly after: LoopQueryKeyRevisitSnapshot;
}

export interface LoopQueryKeyCapacityMissWitness {
  readonly previousIteration: number;
  readonly revisitIteration: number;
  readonly distinctInterveningKeys: number;
}

export interface LoopQueryKeyRevisitSummary {
  readonly file: string;
  readonly line: number;
  readonly keyIdentity: string;
  readonly queryIdentity: string;
  readonly capacity: number;
  readonly totalReads: number;
  readonly compulsoryMisses: number;
  readonly capacityMisses: number;
  readonly hits: number;
  readonly invalidations: number;
}

export type LoopQueryKeyRevisitDistanceDiagnostic =
  | {
      readonly code: 'lru-reuse-lost';
      readonly loopIdentity: string;
      readonly siteIdentity: string;
      readonly loopName: string;
      readonly cacheScope: string;
      readonly before: LoopQueryKeyRevisitSummary;
      readonly after: LoopQueryKeyRevisitSummary;
      readonly witnesses: readonly LoopQueryKeyCapacityMissWitness[];
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const SITE_LIMIT = 10_000;
const EVENT_LIMIT = 4_096;
const WITNESS_LIMIT = 64;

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

function siteKey(loopIdentity: string, siteIdentity: string): string {
  return `${loopIdentity.length}:${loopIdentity}${siteIdentity}`;
}

function normalizeEvents(
  events: readonly LoopQueryKeyRevisitEvent[],
): readonly LoopQueryKeyRevisitEvent[] {
  if (!Array.isArray(events) || events.length > EVENT_LIMIT)
    throw new Error('invalid or oversized loop query key revisit trace');
  const normalized: LoopQueryKeyRevisitEvent[] = [];
  let previousIteration = -1;
  for (const event of events) {
    if (
      !event ||
      typeof event !== 'object' ||
      Array.isArray(event) ||
      !Number.isSafeInteger(event.iteration) ||
      event.iteration < 0 ||
      event.iteration < previousIteration
    )
      throw new Error('invalid loop query key revisit event');
    previousIteration = event.iteration;

    if (event.kind === 'invalidate') {
      normalized.push({ kind: 'invalidate', iteration: event.iteration });
    } else if (event.kind === 'read' && validText(event.key, 512)) {
      normalized.push({ kind: 'read', iteration: event.iteration, key: event.key });
    } else {
      throw new Error('invalid loop query key revisit event');
    }
  }
  return normalized;
}

function normalizeSnapshot(
  value: LoopQueryKeyRevisitSnapshot,
): Map<string, LoopQueryKeyRevisitSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query key revisit inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query key revisit inventory');

  const sites = new Map<string, LoopQueryKeyRevisitSite>();
  const loopNames = new Map<string, string>();
  for (const site of value.sites) {
    if (
      !site ||
      typeof site !== 'object' ||
      Array.isArray(site) ||
      !validText(site.loopIdentity, 512) ||
      !validText(site.siteIdentity, 512) ||
      !validText(site.loopName, 512) ||
      !validFile(site.file) ||
      !Number.isSafeInteger(site.line) ||
      site.line < 1 ||
      !validText(site.keyIdentity, 512) ||
      !validText(site.queryIdentity, 512) ||
      (site.cacheScope !== null && !validText(site.cacheScope, 512)) ||
      (site.capacity !== null && (!Number.isSafeInteger(site.capacity) || site.capacity < 1)) ||
      (site.order !== 'known' && site.order !== 'unknown')
    )
      throw new Error('invalid loop query key revisit site');

    const events = site.events === null ? null : normalizeEvents(site.events);
    const key = siteKey(site.loopIdentity, site.siteIdentity);
    if (sites.has(key)) throw new Error('duplicate loop query key revisit site');
    const priorName = loopNames.get(site.loopIdentity);
    if (priorName !== undefined && priorName !== site.loopName)
      throw new Error('contradictory loop query key revisit identity');
    loopNames.set(site.loopIdentity, site.loopName);

    sites.set(key, {
      loopIdentity: site.loopIdentity,
      siteIdentity: site.siteIdentity,
      loopName: site.loopName,
      file: site.file,
      line: site.line,
      keyIdentity: site.keyIdentity,
      queryIdentity: site.queryIdentity,
      cacheScope: site.cacheScope,
      capacity: site.capacity,
      order: site.order,
      events,
    });
  }
  return sites;
}

interface TraceSimulation {
  readonly summary: LoopQueryKeyRevisitSummary;
  readonly witnesses: readonly LoopQueryKeyCapacityMissWitness[];
}

function simulateLruTrace(
  site: LoopQueryKeyRevisitSite,
  capacity: number,
  events: readonly LoopQueryKeyRevisitEvent[],
): TraceSimulation {
  const lruOrder: string[] = [];
  const lastIteration = new Map<string, number>();
  const witnesses: LoopQueryKeyCapacityMissWitness[] = [];
  let totalReads = 0;
  let compulsoryMisses = 0;
  let capacityMisses = 0;
  let hits = 0;
  let invalidations = 0;

  for (const event of events) {
    if (event.kind === 'invalidate') {
      lruOrder.length = 0;
      lastIteration.clear();
      invalidations += 1;
      continue;
    }

    totalReads += 1;
    const previousIteration = lastIteration.get(event.key);
    if (previousIteration === undefined) {
      compulsoryMisses += 1;
      lruOrder.push(event.key);
      lastIteration.set(event.key, event.iteration);
      continue;
    }

    const index = lruOrder.indexOf(event.key);
    const distinctInterveningKeys = lruOrder.length - 1 - index;
    lruOrder.splice(index, 1);
    lruOrder.push(event.key);
    lastIteration.set(event.key, event.iteration);

    if (distinctInterveningKeys < capacity) {
      hits += 1;
    } else {
      capacityMisses += 1;
      if (witnesses.length < WITNESS_LIMIT) {
        witnesses.push({
          previousIteration,
          revisitIteration: event.iteration,
          distinctInterveningKeys,
        });
      }
    }
  }

  return {
    summary: {
      file: site.file,
      line: site.line,
      keyIdentity: site.keyIdentity,
      queryIdentity: site.queryIdentity,
      capacity,
      totalReads,
      compulsoryMisses,
      capacityMisses,
      hits,
      invalidations,
    },
    witnesses,
  };
}

/**
 * Caller establishes identity stability, cache scope, capacity, trace ordering, and completeness.
 * This module does not assume caching exists, inspect code, or infer wall-clock performance.
 */
export function compareLoopQueryKeyRevisitDistance(input: LoopQueryKeyRevisitDistanceInput): {
  readonly validatorVersion: typeof LOOP_QUERY_KEY_REVISIT_DISTANCE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryKeyRevisitDistanceDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query key revisit distance input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const inconclusive = () => ({
    validatorVersion:
      LOOP_QUERY_KEY_REVISIT_DISTANCE_VERSION as typeof LOOP_QUERY_KEY_REVISIT_DISTANCE_VERSION,
    status: 'inconclusive' as const,
    evidenceLevel: 'model_inferred' as const,
    diagnostics: [{ code: 'inconclusive' as const }],
  });

  if (!input.before.complete || !input.after.complete) return inconclusive();

  const diagnostics: LoopQueryKeyRevisitDistanceDiagnostic[] = [];
  const retained = [...before.entries()]
    .filter(([key]) => after.has(key))
    .sort(
      ([, left], [, right]) =>
        left.loopIdentity.localeCompare(right.loopIdentity) ||
        left.siteIdentity.localeCompare(right.siteIdentity),
    );

  for (const [key, previous] of retained) {
    const current = after.get(key)!;
    if (
      previous.keyIdentity !== current.keyIdentity ||
      previous.queryIdentity !== current.queryIdentity
    )
      continue;

    if (
      previous.cacheScope === null ||
      current.cacheScope === null ||
      previous.capacity === null ||
      current.capacity === null ||
      previous.order === 'unknown' ||
      current.order === 'unknown' ||
      previous.events === null ||
      current.events === null
    )
      return inconclusive();

    if (previous.cacheScope !== current.cacheScope) continue;

    const beforeStats = simulateLruTrace(previous, previous.capacity, previous.events);
    const afterStats = simulateLruTrace(current, current.capacity, current.events);
    if (afterStats.summary.capacityMisses <= beforeStats.summary.capacityMisses) continue;

    diagnostics.push({
      code: 'lru-reuse-lost',
      loopIdentity: current.loopIdentity,
      siteIdentity: current.siteIdentity,
      loopName: current.loopName,
      cacheScope: current.cacheScope,
      before: beforeStats.summary,
      after: afterStats.summary,
      witnesses: afterStats.witnesses,
      evidenceLevel: 'model_inferred',
    });
  }

  return {
    validatorVersion: LOOP_QUERY_KEY_REVISIT_DISTANCE_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
