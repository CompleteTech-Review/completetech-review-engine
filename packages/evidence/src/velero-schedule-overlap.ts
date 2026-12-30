/** Offline comparison of caller-projected Velero schedule coverage occurrences. */
export const VELERO_SCHEDULE_OVERLAP_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const REF_LIMIT = 10000;

export interface VeleroOverlapSchedule {
  readonly namespace: string;
  readonly name: string;
  readonly destination: string;
  readonly paused: boolean | 'unknown';
  readonly namespaceDiscoveryComplete: boolean;
  /** Exact resolved namespace set when discovery is complete; known members otherwise. */
  readonly namespaces: readonly string[];
  /** Caller-projected UTC instants inside the shared observation window. */
  readonly occurrences: readonly string[];
}

export interface VeleroOverlapSnapshot {
  readonly schedules: readonly VeleroOverlapSchedule[];
}

export interface VeleroScheduleOverlapInput {
  readonly window: { readonly start: string; readonly end: string };
  readonly baseline: VeleroOverlapSnapshot;
  readonly current: VeleroOverlapSnapshot;
}

export interface VeleroOverlapScheduleRef {
  readonly namespace: string;
  readonly name: string;
}

export interface VeleroScheduleOverlap {
  readonly destination: string;
  readonly occurrence: string;
  readonly namespace: string;
  readonly schedules: readonly VeleroOverlapScheduleRef[];
  readonly evidenceLevel: 'model_inferred';
}

export interface VeleroScheduleOverlapReport {
  readonly checkerVersion: typeof VELERO_SCHEDULE_OVERLAP_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly newlyOverlapping: readonly VeleroScheduleOverlap[];
  readonly ambiguousSchedules: readonly VeleroOverlapScheduleRef[];
  readonly uncertainOccurrences: readonly { readonly destination: string; readonly occurrence: string }[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Inputs, exact namespace resolution, discovery completeness, and projected occurrences are caller supplied and not authenticated.',
  'An overlap is a configuration observation only; it does not establish execution, contention, backup success, or recoverability.',
  'Cron expressions and local time zones are not parsed. No occurrence is predicted and no cluster or service is accessed.',
]);
const fail = (): never => { throw new Error('invalid normalized input'); };
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const dense = (v: unknown): v is readonly unknown[] => {
  if (!Array.isArray(v)) return false;
  for (let i = 0; i < v.length; i++) if (!(i in v)) return false;
  return true;
};
const id = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(v);
const cmp = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const identity = (s: VeleroOverlapScheduleRef): string => JSON.stringify([s.namespace, s.name]);
const groupKey = (d: string, t: string, n: string): string => JSON.stringify([d, t, n]);
function instant(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)) return false;
  const time = Date.parse(v);
  return Number.isFinite(time) && new Date(time).toISOString() === v;
}

/** Compare active schedule namespace coverage at the caller-projected UTC instants. */
export function reviewVeleroScheduleOverlap(input: VeleroScheduleOverlapInput): VeleroScheduleOverlapReport {
  if (!isRecord(input) || !isRecord(input.window) || !instant(input.window.start) || !instant(input.window.end) || input.window.start >= input.window.end || !isRecord(input.baseline) || !isRecord(input.current) || !dense(input.baseline.schedules) || !dense(input.current.schedules)) fail();
  const start = input.window.start;
  const end = input.window.end;
  let refs = 0;
  let projectedMemberships = 0;
  const ambiguous = new Map<string, VeleroOverlapScheduleRef>();
  const uncertain = new Map<string, { destination: string; occurrence: string }>();
  const groups = (snapshot: VeleroOverlapSnapshot): Map<string, Map<string, VeleroOverlapScheduleRef>> => {
    if (snapshot.schedules.length > ITEM_LIMIT) fail();
    const byIdentity = new Map<string, { signature: string; schedule: VeleroOverlapSchedule }>();
    for (const raw of snapshot.schedules) {
      if (!isRecord(raw) || !id(raw.namespace) || !id(raw.name) || !id(raw.destination) || (raw.paused !== true && raw.paused !== false && raw.paused !== 'unknown') || typeof raw.namespaceDiscoveryComplete !== 'boolean' || !dense(raw.namespaces) || raw.namespaces.length > ITEM_LIMIT || !dense(raw.occurrences) || raw.occurrences.length > ITEM_LIMIT) fail();
      const namespaces: string[] = [];
      for (const n of raw.namespaces) { refs++; if (refs > REF_LIMIT || !id(n)) fail(); namespaces.push(n); }
      const occurrences: string[] = [];
      for (const t of raw.occurrences) {
        if (!instant(t) || t < start || t >= end) fail();
        occurrences.push(t);
      }
      projectedMemberships += namespaces.length * occurrences.length;
      if (projectedMemberships > REF_LIMIT) fail();
      if (new Set(namespaces).size !== namespaces.length || new Set(occurrences).size !== occurrences.length) fail();
      namespaces.sort(cmp);
      occurrences.sort(cmp);
      const schedule = { namespace: raw.namespace, name: raw.name, destination: raw.destination, paused: raw.paused, namespaceDiscoveryComplete: raw.namespaceDiscoveryComplete, namespaces, occurrences } as VeleroOverlapSchedule;
      const ref = { namespace: schedule.namespace, name: schedule.name };
      const key = identity(ref);
      const signature = JSON.stringify(schedule);
      const prior = byIdentity.get(key);
      if (prior && prior.signature !== signature) ambiguous.set(key, ref);
      else if (!prior) byIdentity.set(key, { signature, schedule });
    }
    const result = new Map<string, Map<string, VeleroOverlapScheduleRef>>();
    for (const [key, entry] of byIdentity) {
      const s = entry.schedule;
      if (ambiguous.has(key)) continue;
      if (s.paused === 'unknown' || !s.namespaceDiscoveryComplete) {
        if (s.paused !== true) for (const t of s.occurrences) uncertain.set(JSON.stringify([s.destination, t]), { destination: s.destination, occurrence: t });
      }
      if (s.paused !== false || !s.namespaceDiscoveryComplete) continue;
      for (const t of s.occurrences) for (const n of s.namespaces) {
        const g = groupKey(s.destination, t, n);
        const members = result.get(g) ?? new Map<string, VeleroOverlapScheduleRef>();
        members.set(key, { namespace: s.namespace, name: s.name });
        result.set(g, members);
      }
    }
    return result;
  };
  const before = groups(input.baseline);
  const after = groups(input.current);
  const newlyOverlapping: VeleroScheduleOverlap[] = [];
  for (const [key, members] of after) {
    if (members.size < 2 || (before.get(key)?.size ?? 0) >= 2) continue;
    const [destination, occurrence, namespace] = JSON.parse(key) as [string, string, string];
    newlyOverlapping.push({ destination, occurrence, namespace, schedules: [...members.values()].sort((a, b) => cmp(identity(a), identity(b))), evidenceLevel: 'model_inferred' });
  }
  newlyOverlapping.sort((a, b) => cmp(groupKey(a.destination, a.occurrence, a.namespace), groupKey(b.destination, b.occurrence, b.namespace)));
  return {
    checkerVersion: VELERO_SCHEDULE_OVERLAP_VERSION,
    evidenceLevel: 'model_inferred',
    newlyOverlapping,
    ambiguousSchedules: [...ambiguous.values()].sort((a, b) => cmp(identity(a), identity(b))),
    uncertainOccurrences: [...uncertain.values()].sort((a, b) => cmp(JSON.stringify([a.destination, a.occurrence]), JSON.stringify([b.destination, b.occurrence]))),
    limitations: [...LIMITATIONS],
  };
}
