export type CacheRefreshStampedePolicy = 'shared-refresh' | 'per-process' | 'per-caller';

export interface CacheRefreshStampedeSource {
  readonly file: string;
  readonly line?: number;
}

export interface CacheRefreshStampedeObservation {
  readonly code:
    | 'origin-requests-increased'
    | 'origin-requests-unchanged'
    | 'origin-requests-decreased'
    | 'assignments-incomplete';
  readonly key: string;
  readonly beforeScope: string;
  readonly afterScope: string;
  readonly beforeOriginRequests?: number;
  readonly afterOriginRequests?: number;
  readonly increase?: number;
  readonly sources: readonly CacheRefreshStampedeSource[];
  readonly evidenceLevel: 'model_inferred';
}

export interface CacheRefreshStampedeResult {
  readonly observations: CacheRefreshStampedeObservation[];
}

interface ParsedKey {
  key: string;
  before: ParsedDemand;
  after: ParsedDemand;
}

interface ParsedDemand {
  concurrentCallers: number;
  assignments: { processId: string; callers: number }[];
  source: CacheRefreshStampedeSource;
}

const MAX_KEYS = 1000;
const MAX_ASSIGNMENTS = 1000;
const MAX_IDENTITY_LENGTH = 128;
const MAX_FILE_LENGTH = 1024;
const IDENTITY = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
const POLICIES = ['shared-refresh', 'per-process', 'per-caller'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function fail(): never {
  throw new Error('invalid normalized cache refresh stampede input');
}

function identity(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_IDENTITY_LENGTH && IDENTITY.test(value);
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function parseSource(value: unknown): CacheRefreshStampedeSource {
  if (!isRecord(value) || Object.keys(value).some((key) => key !== 'file' && key !== 'line'))
    fail();
  if (typeof value.file !== 'string' || !value.file.trim() || value.file.length > MAX_FILE_LENGTH)
    fail();
  if (value.line !== undefined && (!Number.isSafeInteger(value.line) || (value.line as number) < 1))
    fail();
  return { file: value.file, ...(value.line === undefined ? {} : { line: value.line as number }) };
}

function parseDemand(value: unknown): ParsedDemand {
  const fields = ['concurrentCallers', 'processAssignments', 'source'];
  if (
    !isRecord(value) ||
    Object.keys(value).some((field) => !fields.includes(field)) ||
    fields.some((field) => !(field in value))
  )
    fail();
  if (!count(value.concurrentCallers)) fail();
  if (!Array.isArray(value.processAssignments) || value.processAssignments.length > MAX_ASSIGNMENTS)
    fail();
  const seen = new Set<string>();
  const assignments = value.processAssignments.map((raw) => {
    if (
      !isRecord(raw) ||
      Object.keys(raw).length !== 2 ||
      !('processId' in raw) ||
      !('callers' in raw)
    )
      fail();
    if (
      !identity(raw.processId) ||
      !count(raw.callers) ||
      raw.callers === 0 ||
      seen.has(raw.processId)
    )
      fail();
    seen.add(raw.processId);
    return { processId: raw.processId, callers: raw.callers };
  });
  return {
    concurrentCallers: value.concurrentCallers,
    assignments,
    source: parseSource(value.source),
  };
}

function parseKey(value: unknown): ParsedKey {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 3 ||
    !('key' in value) ||
    !('before' in value) ||
    !('after' in value) ||
    !identity(value.key)
  )
    fail();
  return { key: value.key, before: parseDemand(value.before), after: parseDemand(value.after) };
}

function parsePolicy(value: unknown): { scope: string; policy: CacheRefreshStampedePolicy } {
  if (
    !isRecord(value) ||
    Object.keys(value).length !== 2 ||
    !('scope' in value) ||
    !('policy' in value)
  )
    fail();
  if (
    !identity(value.scope) ||
    typeof value.policy !== 'string' ||
    !POLICIES.includes(value.policy as CacheRefreshStampedePolicy)
  )
    fail();
  return { scope: value.scope, policy: value.policy as CacheRefreshStampedePolicy };
}

function requests(policy: CacheRefreshStampedePolicy, demand: ParsedDemand): number {
  if (demand.concurrentCallers === 0) return 0;
  if (policy === 'shared-refresh') return 1;
  if (policy === 'per-caller') return demand.concurrentCallers;
  return demand.assignments.length;
}

/** Compare caller-normalized origin refresh counts for concurrent misses, without making traffic claims. */
export function reviewCacheRefreshStampede(input: unknown): CacheRefreshStampedeResult {
  if (
    !isRecord(input) ||
    Object.keys(input).some((key) => !['before', 'after', 'keys'].includes(key))
  )
    fail();
  const before = parsePolicy(input.before);
  const after = parsePolicy(input.after);
  if (!Array.isArray(input.keys) || input.keys.length > MAX_KEYS) fail();
  const keys = input.keys.map(parseKey);
  const seen = new Set<string>();
  for (const item of keys) {
    if (seen.has(item.key)) fail();
    seen.add(item.key);
  }
  keys.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const observations = keys.map((item): CacheRefreshStampedeObservation => {
    const base = {
      key: item.key,
      beforeScope: before.scope,
      afterScope: after.scope,
      sources: [item.before.source, item.after.source].sort((a, b) =>
        a.file < b.file ? -1 : a.file > b.file ? 1 : (a.line ?? 0) - (b.line ?? 0),
      ),
      evidenceLevel: 'model_inferred' as const,
    };
    const beforeAssigned = item.before.assignments.reduce(
      (sum, assignment) => sum + assignment.callers,
      0,
    );
    const afterAssigned = item.after.assignments.reduce(
      (sum, assignment) => sum + assignment.callers,
      0,
    );
    if (
      (before.policy === 'per-process' && beforeAssigned !== item.before.concurrentCallers) ||
      (after.policy === 'per-process' && afterAssigned !== item.after.concurrentCallers)
    ) {
      return { ...base, code: 'assignments-incomplete' };
    }
    const beforeOriginRequests = requests(before.policy, item.before);
    const afterOriginRequests = requests(after.policy, item.after);
    const delta = afterOriginRequests - beforeOriginRequests;
    return {
      ...base,
      code:
        delta > 0
          ? 'origin-requests-increased'
          : delta < 0
            ? 'origin-requests-decreased'
            : 'origin-requests-unchanged',
      beforeOriginRequests,
      afterOriginRequests,
      ...(delta > 0 ? { increase: delta } : {}),
    };
  });
  return { observations };
}
