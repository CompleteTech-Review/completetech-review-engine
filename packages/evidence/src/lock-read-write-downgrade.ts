/** Bounded comparison of caller-normalized lock traces; no source parsing or execution occurs. */
export const LOCK_READ_WRITE_DOWNGRADE_VERSION = '1.0.0';

const EVENT_LIMIT = 2000;
const ID_LIMIT = 256;

export interface LockTraceLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export interface LockTraceEvent {
  readonly id: string;
  readonly kind:
    'downgrade' | 'acquire-exclusive' | 'acquire-shared' | 'release' | 'read' | 'write';
  readonly next: readonly string[];
  readonly location: LockTraceLocation;
  readonly guardId?: string;
  readonly stateId?: string;
}

export interface NormalizedLockTrace {
  readonly complete: boolean;
  readonly events: readonly LockTraceEvent[];
}

export interface LockReadWriteDowngradeInput {
  readonly before: NormalizedLockTrace;
  readonly after: NormalizedLockTrace;
}

export interface LockReadWriteDowngradeFinding {
  readonly guardId: string;
  readonly stateId: string;
  readonly location: LockTraceLocation;
  readonly witness: readonly LockTraceLocation[];
  readonly evidenceLevel: 'model_inferred';
}

export interface LockReadWriteDowngradeReport {
  readonly version: typeof LOCK_READ_WRITE_DOWNGRADE_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly LockReadWriteDowngradeFinding[];
  readonly inconclusive: readonly { readonly reason: string; readonly eventId?: string }[];
}

const invalid = (): never => {
  throw new Error('invalid normalized lock trace');
};
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= ID_LIMIT &&
  ![...value].some((character) => {
    const code = character.codePointAt(0)!;
    return code <= 0x1f || code === 0x7f;
  });
const locationKey = (location: LockTraceLocation): string =>
  `${location.file}\0${String(location.line).padStart(12, '0')}\0${String(location.column).padStart(8, '0')}`;

function normalize(trace: unknown): {
  complete: boolean;
  events: Map<string, LockTraceEvent>;
  inconclusive: boolean;
} {
  if (
    !trace ||
    typeof trace !== 'object' ||
    typeof (trace as NormalizedLockTrace).complete !== 'boolean' ||
    !Array.isArray((trace as NormalizedLockTrace).events) ||
    (trace as NormalizedLockTrace).events.length > EVENT_LIMIT
  )
    return invalid();
  const events = new Map<string, LockTraceEvent>();
  for (const raw of (trace as NormalizedLockTrace).events) {
    if (
      !raw ||
      typeof raw !== 'object' ||
      !isId(raw.id) ||
      events.has(raw.id) ||
      !Array.isArray(raw.next) ||
      raw.next.some((id) => !isId(id))
    )
      return invalid();
    if (
      !['downgrade', 'acquire-exclusive', 'acquire-shared', 'release', 'read', 'write'].includes(
        raw.kind,
      )
    )
      return invalid();
    const loc = raw.location;
    if (
      !loc ||
      typeof loc.file !== 'string' ||
      !loc.file ||
      loc.file.length > 512 ||
      loc.file.startsWith('/') ||
      loc.file.includes('..') ||
      loc.file.includes('\\') ||
      !Number.isSafeInteger(loc.line) ||
      loc.line < 1 ||
      !Number.isSafeInteger(loc.column) ||
      loc.column < 1
    )
      return invalid();
    if (
      (raw.guardId !== undefined && !isId(raw.guardId)) ||
      (raw.stateId !== undefined && !isId(raw.stateId))
    )
      return invalid();
    events.set(raw.id, { ...raw, next: [...raw.next], location: { ...loc } });
  }
  for (const event of events.values())
    if (event.next.some((id) => !events.has(id)))
      return { complete: false, events, inconclusive: true };
  return { complete: (trace as NormalizedLockTrace).complete, events, inconclusive: false };
}

interface Candidate extends LockReadWriteDowngradeFinding {
  key: string;
}
function collect(trace: ReturnType<typeof normalize>): {
  candidates: Candidate[];
  inconclusive: { reason: string; eventId?: string }[];
} {
  const candidates: Candidate[] = [];
  const inconclusive: { reason: string; eventId?: string }[] = [];
  if (!trace.complete || trace.inconclusive) {
    inconclusive.push({ reason: 'incomplete-graph-or-ownership-coverage' });
    return { candidates, inconclusive };
  }
  for (const start of [...trace.events.values()]
    .filter((item) => item.kind === 'downgrade')
    .sort((a, b) => cmp(a.id, b.id))) {
    if (!start.guardId) {
      inconclusive.push({ reason: 'unknown-guard-identity', eventId: start.id });
      continue;
    }
    const queue = start.next.map((id) => ({ id, witness: [start.location] }));
    const visited = new Set<string>();
    while (queue.length) {
      const current = queue.shift()!;
      if (visited.has(current.id)) continue;
      visited.add(current.id);
      const item = trace.events.get(current.id)!;
      if (item.kind === 'release' && item.guardId === start.guardId) continue;
      if (item.kind === 'acquire-exclusive' && item.guardId === start.guardId) continue;
      if (item.kind === 'write' || item.kind === 'read') {
        if (item.guardId === start.guardId && !item.stateId)
          inconclusive.push({ reason: 'unknown-state-identity', eventId: item.id });
        if (item.kind === 'write' && item.guardId === start.guardId && item.stateId) {
          const witness = [...current.witness, item.location];
          candidates.push({
            guardId: start.guardId,
            stateId: item.stateId,
            location: item.location,
            witness,
            evidenceLevel: 'model_inferred',
            key: JSON.stringify([start.guardId, item.stateId, locationKey(item.location)]),
          });
        }
        if (item.guardId === undefined)
          inconclusive.push({ reason: 'unknown-guard-identity', eventId: item.id });
      }
      for (const next of [...item.next].sort(cmp))
        queue.push({ id: next, witness: [...current.witness, item.location] });
    }
  }
  return { candidates, inconclusive };
}

/** Reports new writes reachable while the same guard remains in its downgraded shared interval. */
export function compareLockReadWriteDowngrades(
  input: LockReadWriteDowngradeInput,
): LockReadWriteDowngradeReport {
  if (!input || typeof input !== 'object') return invalid();
  const before = collect(normalize(input.before));
  const after = collect(normalize(input.after));
  const old = new Set(before.candidates.map((item) => item.key));
  const findings = new Map<string, Candidate>();
  for (const item of after.candidates)
    if (!old.has(item.key)) {
      const previous = findings.get(item.key);
      if (
        !previous ||
        JSON.stringify(item.witness.map(locationKey)) <
          JSON.stringify(previous.witness.map(locationKey))
      )
        findings.set(item.key, item);
    }
  const sorted = [...findings.values()].sort(
    (a, b) =>
      cmp(a.location.file, b.location.file) ||
      a.location.line - b.location.line ||
      a.location.column - b.location.column ||
      cmp(a.guardId, b.guardId) ||
      cmp(a.stateId, b.stateId),
  );
  return {
    version: LOCK_READ_WRITE_DOWNGRADE_VERSION,
    evidenceLevel: 'model_inferred',
    findings: sorted.map(({ key: _key, ...finding }) => finding),
    inconclusive: [...before.inconclusive, ...after.inconclusive],
  };
}
