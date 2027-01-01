/** Offline comparison of caller-normalized pgBackRest archive retention settings. */
export const PGBACKREST_ARCHIVE_RETENTION_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;

export type PgBackRestArchiveRetentionType = 'full' | 'diff' | 'incr';

export interface PgBackRestArchiveRetentionSource {
  readonly file: string;
  readonly line: number;
}

export interface PgBackRestArchiveRetentionRecord {
  readonly stanza: string;
  readonly repository: string;
  readonly type: PgBackRestArchiveRetentionType;
  /** Positive decimal integer text; invalid values remain visible as incomparable evidence. */
  readonly count: string;
  readonly source: PgBackRestArchiveRetentionSource;
}

export interface PgBackRestArchiveRetentionScope {
  readonly stanza: string;
  readonly repository: string;
}

export interface PgBackRestArchiveRetentionInput {
  /** True only when the caller has resolved the effective setting for these scopes. */
  readonly effectiveDeclaration: boolean;
  /** Includes scopes whose effective setting is absent, via `scopes`. */
  readonly scopes: readonly PgBackRestArchiveRetentionScope[];
  readonly records: readonly PgBackRestArchiveRetentionRecord[];
}

export interface PgBackRestArchiveRetentionChangesInput {
  readonly before: PgBackRestArchiveRetentionInput;
  readonly after: PgBackRestArchiveRetentionInput;
}

export interface PgBackRestArchiveRetentionAssessment {
  readonly stanza: string;
  readonly repository: string;
  readonly setting: 'declared' | 'absent' | 'unresolved';
  readonly type?: PgBackRestArchiveRetentionType;
  readonly count?: number;
  readonly sources: readonly PgBackRestArchiveRetentionSource[];
  readonly evidenceLevel: 'model_inferred';
}

export type PgBackRestArchiveRetentionIncomparableReason =
  | 'effective-declaration-unresolved'
  | 'setting-presence-changed'
  | 'retention-type-changed'
  | 'malformed-count'
  | 'conflicting-records';

export interface PgBackRestArchiveRetentionChange {
  readonly before: PgBackRestArchiveRetentionAssessment;
  readonly after: PgBackRestArchiveRetentionAssessment;
}

export interface PgBackRestArchiveRetentionIncomparable extends PgBackRestArchiveRetentionChange {
  readonly reason: PgBackRestArchiveRetentionIncomparableReason;
}

export interface PgBackRestArchiveRetentionReport {
  readonly checkerVersion: typeof PGBACKREST_ARCHIVE_RETENTION_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly reductions: readonly PgBackRestArchiveRetentionChange[];
  readonly increases: readonly PgBackRestArchiveRetentionChange[];
  readonly unchanged: readonly PgBackRestArchiveRetentionChange[];
  readonly incomparable: readonly PgBackRestArchiveRetentionIncomparable[];
  readonly limitations: readonly string[];
}

function fail(): never {
  throw new Error('invalid normalized input');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function denseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index += 1) if (!(index in value)) return false;
  return true;
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function isType(value: unknown): value is PgBackRestArchiveRetentionType {
  return value === 'full' || value === 'diff' || value === 'incr';
}

function key(stanza: string, repository: string): string {
  return JSON.stringify([stanza, repository]);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function parseCount(value: string): number | undefined {
  if (!/^[1-9][0-9]{0,8}$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

interface NormalizedRecord {
  readonly type: PgBackRestArchiveRetentionType;
  readonly count: number | undefined;
  readonly source: PgBackRestArchiveRetentionSource;
}

function normalize(input: PgBackRestArchiveRetentionInput): {
  effectiveDeclaration: boolean;
  scopes: Map<string, PgBackRestArchiveRetentionScope>;
  records: Map<string, NormalizedRecord[]>;
} {
  if (!isRecord(input) || typeof input.effectiveDeclaration !== 'boolean') fail();
  if (!denseArray(input.scopes) || !denseArray(input.records)) fail();
  if (input.scopes.length > ITEM_LIMIT || input.records.length > ITEM_LIMIT) fail();
  const scopes = new Map<string, PgBackRestArchiveRetentionScope>();
  const records = new Map<string, NormalizedRecord[]>();
  for (const item of input.scopes) {
    if (!isRecord(item) || !isId(item.stanza) || !isId(item.repository)) fail();
    const id = key(item.stanza, item.repository);
    if (scopes.has(id)) fail();
    scopes.set(id, { stanza: item.stanza, repository: item.repository });
  }
  for (const item of input.records) {
    if (!isRecord(item) || !isId(item.stanza) || !isId(item.repository) || !isType(item.type))
      fail();
    if (
      typeof item.count !== 'string' ||
      !isRecord(item.source) ||
      typeof item.source.file !== 'string' ||
      !/^[A-Za-z0-9_./-]{1,256}$/.test(item.source.file) ||
      !Number.isSafeInteger(item.source.line) ||
      (item.source.line as number) < 1
    )
      fail();
    const id = key(item.stanza, item.repository);
    const scope = { stanza: item.stanza, repository: item.repository };
    const knownScope = scopes.get(id);
    if (
      knownScope &&
      (knownScope.stanza !== scope.stanza || knownScope.repository !== scope.repository)
    )
      fail();
    scopes.set(id, scope);
    const list = records.get(id) ?? [];
    list.push({
      type: item.type,
      count: parseCount(item.count),
      source: { file: item.source.file, line: item.source.line as number },
    });
    records.set(id, list);
  }
  return { effectiveDeclaration: input.effectiveDeclaration, scopes, records };
}

function assessment(
  scope: PgBackRestArchiveRetentionScope,
  effectiveDeclaration: boolean,
  records: readonly NormalizedRecord[],
): PgBackRestArchiveRetentionAssessment {
  const sources = records
    .map((item) => item.source)
    .sort((a, b) => compareText(a.file, b.file) || a.line - b.line);
  if (!effectiveDeclaration)
    return { ...scope, setting: 'unresolved', sources, evidenceLevel: 'model_inferred' };
  if (records.length === 0)
    return { ...scope, setting: 'absent', sources, evidenceLevel: 'model_inferred' };
  const first = records[0]!;
  const values = new Set(records.map((item) => JSON.stringify([item.type, item.count])));
  if (values.size !== 1 || first.count === undefined) {
    return {
      ...scope,
      setting: 'declared',
      type: first.type,
      sources,
      evidenceLevel: 'model_inferred',
    };
  }
  return {
    ...scope,
    setting: 'declared',
    type: first.type,
    count: first.count,
    sources,
    evidenceLevel: 'model_inferred',
  };
}

/** Compare explicit effective archive retention settings by exact stanza and repository. */
export function comparePgBackRestArchiveRetention(
  input: PgBackRestArchiveRetentionChangesInput,
): PgBackRestArchiveRetentionReport {
  if (!isRecord(input) || !input.before || !input.after) fail();
  const before = normalize(input.before);
  const after = normalize(input.after);
  if (
    before.scopes.size !== after.scopes.size ||
    [...before.scopes.keys()].some((id) => !after.scopes.has(id))
  )
    fail();
  const keys = [...new Set([...before.scopes.keys(), ...after.scopes.keys()])].sort(compareText);
  const reductions: PgBackRestArchiveRetentionChange[] = [];
  const increases: PgBackRestArchiveRetentionChange[] = [];
  const unchanged: PgBackRestArchiveRetentionChange[] = [];
  const incomparable: PgBackRestArchiveRetentionIncomparable[] = [];
  for (const id of keys) {
    const scope = before.scopes.get(id) ?? after.scopes.get(id)!;
    const a = assessment(scope, before.effectiveDeclaration, before.records.get(id) ?? []);
    const b = assessment(scope, after.effectiveDeclaration, after.records.get(id) ?? []);
    const change = { before: a, after: b };
    let reason: PgBackRestArchiveRetentionIncomparableReason | undefined;
    if (a.setting === 'unresolved' || b.setting === 'unresolved')
      reason = 'effective-declaration-unresolved';
    else if (a.setting === 'absent' || b.setting === 'absent') {
      reason = a.setting === b.setting ? undefined : 'setting-presence-changed';
    } else if (a.count === undefined || b.count === undefined) {
      const records = [...(before.records.get(id) ?? []), ...(after.records.get(id) ?? [])];
      reason = records.some((item) => item.count === undefined)
        ? 'malformed-count'
        : 'conflicting-records';
    } else if (a.type !== b.type) reason = 'retention-type-changed';
    if (reason) incomparable.push({ ...change, reason });
    else if (a.setting === 'absent' && b.setting === 'absent') unchanged.push(change);
    else if (b.count! < a.count!) reductions.push(change);
    else if (b.count! > a.count!) increases.push(change);
    else unchanged.push(change);
  }
  return {
    checkerVersion: PGBACKREST_ARCHIVE_RETENTION_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    reductions,
    increases,
    unchanged,
    incomparable,
    limitations: [
      'This compares caller-normalized configuration declarations only; it does not derive recovery windows or retention objectives.',
      'An effective declaration must be resolved by the caller before an absent setting can be interpreted.',
      'The comparison does not inspect backup contents, select recovery objectives, or perform restores.',
      'All outputs are model_inferred configuration observations only.',
    ],
  };
}
