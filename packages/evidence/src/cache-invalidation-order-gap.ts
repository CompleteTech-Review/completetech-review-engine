interface Scope {
  readonly environment: string;
  readonly resource: string;
  readonly key: string;
  readonly generation: string;
}

interface Point {
  readonly role: 'start' | 'commit' | 'invalidate' | 'fill';
  readonly at: number;
  readonly tie?: number;
  readonly file: string;
  readonly line?: number;
}

interface Read {
  readonly start: Point | null;
  readonly fill: Point | null;
  readonly version: number | null;
  readonly outcome: 'stored' | 'discarded-by-version-check' | 'unknown';
}

interface Update {
  readonly commit: Point | null;
  readonly invalidate: Point | null;
  readonly version: number | null;
}

interface Group {
  readonly scope: Scope;
  readonly reads: Map<string, Read>;
  readonly updates: Map<string, Update>;
}

type Code =
  'introduced-stale-fill' | 'discarded-by-version-check' | 'head-incomplete' | 'base-incomplete';

interface PairEvidence {
  readonly readVersion: number | null;
  readonly updateVersion: number | null;
  readonly outcome: Read['outcome'];
  readonly sources: readonly Point[];
}

export interface CacheInvalidationOrderObservation extends Scope, PairEvidence {
  readonly code: Code;
  readonly readId: string;
  readonly updateId: string;
  readonly base?: PairEvidence;
  readonly evidenceLevel: 'model_inferred';
}

export interface CacheInvalidationOrderResult {
  readonly counts: Readonly<Record<Code, number>>;
  readonly observations: readonly CacheInvalidationOrderObservation[];
}

const MAX_ENTRIES = 1000;
const MAX_PER_CODE = 1000;
const COMMON = ['environment', 'resource', 'key', 'generation', 'kind', 'id', 'version'];
const READ_FIELDS = [...COMMON, 'start', 'fill', 'outcome'];
const UPDATE_FIELDS = [...COMMON, 'commit', 'invalidate'];

function fail(): never {
  throw new Error('invalid normalized cache invalidation order gap input');
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function checkFields(row: Record<string, unknown>, fields: readonly string[]): void {
  if (Object.keys(row).some((key) => !fields.includes(key))) fail();
}

function identity(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > 128 ||
    !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value)
  )
    fail();
  return value;
}

function integer(value: unknown, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) fail();
  return value;
}

function point(value: unknown, role: Point['role']): Point | null {
  if (value === null) return null;
  if (!record(value) || !record(value.source)) fail();
  checkFields(value, ['at', 'tie', 'source']);
  checkFields(value.source, ['file', 'line']);
  const { file, line } = value.source;
  if (typeof file !== 'string' || file.length > 1024 || !file.trim()) fail();
  return {
    role,
    at: integer(value.at),
    ...(value.tie === undefined ? {} : { tie: integer(value.tie) }),
    file,
    ...(line === undefined ? {} : { line: integer(line, 1) }),
  };
}

function parseRevision(rows: unknown): Map<string, Group> {
  if (!Array.isArray(rows) || rows.length > MAX_ENTRIES) fail();
  const groups = new Map<string, Group>();
  for (const row of rows) {
    if (!record(row)) fail();
    const scope = {
      environment: identity(row.environment),
      resource: identity(row.resource),
      key: identity(row.key),
      generation: identity(row.generation),
    };
    const key = JSON.stringify(scope);
    let group = groups.get(key);
    if (!group) {
      group = { scope, reads: new Map(), updates: new Map() };
      groups.set(key, group);
    }
    const id = identity(row.id);
    const version = row.version === null ? null : integer(row.version);
    if (row.kind === 'read') {
      checkFields(row, READ_FIELDS);
      const { outcome } = row;
      if (outcome !== 'stored' && outcome !== 'discarded-by-version-check' && outcome !== 'unknown')
        fail();
      if (group.reads.has(id)) fail();
      group.reads.set(id, {
        start: point(row.start, 'start'),
        fill: point(row.fill, 'fill'),
        version,
        outcome,
      });
    } else if (row.kind === 'update') {
      checkFields(row, UPDATE_FIELDS);
      if (group.updates.has(id)) fail();
      group.updates.set(id, {
        commit: point(row.commit, 'commit'),
        invalidate: point(row.invalidate, 'invalidate'),
        version,
      });
    } else fail();
  }
  return groups;
}

// Input order, IDs and file coordinates never break a timestamp tie.
function before(a: Point | null, b: Point | null): boolean | undefined {
  if (!a || !b) return undefined;
  if (a.at !== b.at) return a.at < b.at;
  if (a.tie === undefined || b.tie === undefined || a.tie === b.tie) return undefined;
  return a.tie < b.tie;
}

function assess(read: Read, update: Update): Read['outcome'] | 'absent' {
  if (read.version !== null && update.version !== null && read.version >= update.version)
    return 'absent';
  const edges = [
    before(read.start, update.commit),
    before(update.commit, update.invalidate),
    before(update.invalidate, read.fill),
  ];
  if (edges.includes(false)) return 'absent';
  if (edges.includes(undefined) || read.version === null || update.version === null)
    return 'unknown';
  return read.outcome;
}

function change(
  read: Read,
  update: Update,
  priorRead?: Read,
  priorUpdate?: Update,
): Code | undefined {
  const current = assess(read, update);
  if (current === 'absent') return undefined;
  if (current === 'unknown') return 'head-incomplete';
  const prior = priorRead && priorUpdate ? assess(priorRead, priorUpdate) : 'absent';
  if (prior === current) return undefined;
  if (prior === 'unknown') return 'base-incomplete';
  return current === 'stored' ? 'introduced-stale-fill' : 'discarded-by-version-check';
}

function evidence(read: Read, update: Update): PairEvidence {
  return {
    readVersion: read.version,
    updateVersion: update.version,
    outcome: read.outcome,
    sources: [read.start, update.commit, update.invalidate, read.fill].filter((p) => p !== null),
  };
}

/** Compare two normalized inventories using stable operation IDs within each key generation. */
export function compareCacheInvalidationOrderGap(input: unknown): CacheInvalidationOrderResult {
  if (!record(input)) fail();
  checkFields(input, ['base', 'head']);
  const base = parseRevision(input.base);
  const head = parseRevision(input.head);
  const observations: CacheInvalidationOrderObservation[] = [];
  const counts: Record<Code, number> = {
    'introduced-stale-fill': 0,
    'discarded-by-version-check': 0,
    'head-incomplete': 0,
    'base-incomplete': 0,
  };

  // Compare all overlapping candidates. A later update cannot erase an earlier witness.
  for (const key of [...head.keys()].sort()) {
    const { scope, reads, updates } = head.get(key)!;
    const prior = base.get(key);
    const updateIds = [...updates.keys()].sort();
    for (const readId of [...reads.keys()].sort()) {
      const read = reads.get(readId)!;
      const priorRead = prior?.reads.get(readId);
      for (const updateId of updateIds) {
        const update = updates.get(updateId)!;
        const priorUpdate = prior?.updates.get(updateId);
        const code = change(read, update, priorRead, priorUpdate);
        if (!code) continue;
        counts[code]++;
        if (counts[code] > MAX_PER_CODE) continue;
        observations.push({
          ...scope,
          code,
          readId,
          updateId,
          ...evidence(read, update),
          ...(priorRead && priorUpdate ? { base: evidence(priorRead, priorUpdate) } : {}),
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }
  return { counts, observations };
}
