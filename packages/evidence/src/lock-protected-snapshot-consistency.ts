import { NormalizationError } from './sarif.js';

/** Compares caller-normalized composite reads; it does not inspect code or run a race detector. */
export const LOCK_PROTECTED_SNAPSHOT_CONSISTENCY_VERSION = '1.0.0';

const MAX_GROUPS = 200;
const MAX_FIELDS_PER_GROUP = 64;
const MAX_READS_PER_GROUP = 100;
const MAX_READS_PER_SNAPSHOT = 2000;
const MAX_LOCKS_PER_SITE = 64;
const MAX_FINDINGS = 200;
const MAX_INCONCLUSIVE = 200;
const MAX_ID_LENGTH = 256;
const MAX_PATH_LENGTH = 1024;

export interface SnapshotSourceLocation {
  readonly file: string;
  readonly line: number;
  readonly column?: number;
}

export interface HeldLockAcquisition {
  /** Caller-supplied canonical identity for the lock. */
  readonly lockId: string;
  /**
   * Caller-supplied identity for one uninterrupted acquisition interval of lockId.
   * Releasing and reacquiring the same lock must produce a distinct acquisitionId.
   */
  readonly acquisitionId: string;
}

export interface ConsistencyGroupDeclaration {
  readonly groupId: string;
  /** Caller-declared field identities belonging to this consistency group (at least two). */
  readonly fieldIds: readonly string[];
}

export interface CompositeReadSite {
  /** Stable identity for the same source read site across before and after snapshots. */
  readonly siteId: string;
  readonly groupId: string;
  readonly fieldId: string;
  readonly actorId: string;
  /** Branch or control-flow path identity. Separate paths are never joined. */
  readonly pathId: string;
  /** Strict order of this read site within its (groupId, actorId, pathId) sequence. */
  readonly order: number;
  readonly heldLocks: readonly HeldLockAcquisition[];
  readonly lockSetComplete: boolean;
  readonly location: SnapshotSourceLocation;
}

export interface SnapshotReadInventory {
  readonly complete: boolean;
  readonly reads: readonly CompositeReadSite[];
}

export interface LockProtectedSnapshotConsistencyInput {
  readonly groups: readonly ConsistencyGroupDeclaration[];
  readonly before: SnapshotReadInventory;
  readonly after: SnapshotReadInventory;
}

export interface CompositeReadWitnessSite {
  readonly siteId: string;
  readonly fieldId: string;
  readonly order: number;
  readonly heldLocks: readonly HeldLockAcquisition[];
  readonly location: SnapshotSourceLocation;
}

export interface SnapshotConsistencyFinding {
  readonly groupId: string;
  readonly actorId: string;
  readonly pathId: string;
  readonly reason: 'lost-shared-acquisition' | 'lock-release-and-reacquire';
  readonly individuallyProtected: boolean;
  readonly beforeSharedAcquisitions: readonly HeldLockAcquisition[];
  readonly afterSharedLockIds: readonly string[];
  readonly beforeSites: readonly CompositeReadWitnessSite[];
  readonly afterSites: readonly CompositeReadWitnessSite[];
  readonly evidenceLevel: 'model_inferred';
}

export interface SnapshotConsistencyInconclusive {
  readonly groupId?: string;
  readonly actorId?: string;
  readonly pathId?: string;
  readonly reason:
    | 'incomplete-snapshot'
    | 'incomplete-lock-inventory'
    | 'read-site-set-changed'
    | 'read-site-field-changed'
    | 'output-truncated';
}

export interface LockProtectedSnapshotConsistencyReport {
  readonly checkerVersion: typeof LOCK_PROTECTED_SNAPSHOT_CONSISTENCY_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly SnapshotConsistencyFinding[];
  readonly inconclusive: readonly SnapshotConsistencyInconclusive[];
  readonly truncated: boolean;
  readonly summary: string;
}

const invalid = (): never => {
  throw new NormalizationError('invalid_input');
};

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= MAX_ID_LENGTH &&
    !hasControlCharacter(value)
  );
}

function isValidPath(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_PATH_LENGTH ||
    value.startsWith('/') ||
    value.includes('\\') ||
    hasControlCharacter(value)
  ) {
    return false;
  }
  return value
    .split('/')
    .every((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
}

function compareLock(a: HeldLockAcquisition, b: HeldLockAcquisition): number {
  return compareText(a.lockId, b.lockId) || compareText(a.acquisitionId, b.acquisitionId);
}

function lockKey(lock: HeldLockAcquisition): string {
  return JSON.stringify([lock.lockId, lock.acquisitionId]);
}

function sequenceKey(groupId: string, actorId: string, pathId: string): string {
  return JSON.stringify([groupId, actorId, pathId]);
}

function normalizeGroups(value: unknown): Map<string, Set<string>> {
  if (!Array.isArray(value) || value.length > MAX_GROUPS) return invalid();
  const groups = new Map<string, Set<string>>();
  for (const raw of value) {
    if (!isRecord(raw) || !isId(raw.groupId) || groups.has(raw.groupId)) return invalid();
    if (
      !Array.isArray(raw.fieldIds) ||
      raw.fieldIds.length < 2 ||
      raw.fieldIds.length > MAX_FIELDS_PER_GROUP
    ) {
      return invalid();
    }
    const fields = new Set<string>();
    for (const fieldId of raw.fieldIds) {
      if (!isId(fieldId) || fields.has(fieldId)) return invalid();
      fields.add(fieldId);
    }
    groups.set(raw.groupId, fields);
  }
  return groups;
}

function normalizeLocation(value: unknown): SnapshotSourceLocation {
  if (!isRecord(value) || !isValidPath(value.file)) return invalid();
  if (!Number.isSafeInteger(value.line) || (value.line as number) < 1) return invalid();
  if (
    value.column !== undefined &&
    (!Number.isSafeInteger(value.column) || (value.column as number) < 1)
  ) {
    return invalid();
  }
  return value.column === undefined
    ? { file: value.file, line: value.line as number }
    : { file: value.file, line: value.line as number, column: value.column as number };
}

interface NormalizedSequence {
  readonly groupId: string;
  readonly actorId: string;
  readonly pathId: string;
  readonly sites: CompositeReadSite[];
}

function normalizeSnapshot(
  value: unknown,
  groups: ReadonlyMap<string, ReadonlySet<string>>,
): { complete: boolean; sequences: Map<string, NormalizedSequence> } {
  if (
    !isRecord(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.reads) ||
    value.reads.length > MAX_READS_PER_SNAPSHOT
  ) {
    return invalid();
  }

  const seenSiteIds = new Set<string>();
  const acquisitionOwners = new Map<string, string>();
  const groupReadCounts = new Map<string, number>();
  const sequenceOrders = new Map<string, Set<number>>();
  const sequences = new Map<string, NormalizedSequence>();

  for (const raw of value.reads) {
    if (
      !isRecord(raw) ||
      !isId(raw.siteId) ||
      seenSiteIds.has(raw.siteId) ||
      !isId(raw.groupId) ||
      !isId(raw.fieldId) ||
      !isId(raw.actorId) ||
      !isId(raw.pathId) ||
      !Number.isSafeInteger(raw.order) ||
      (raw.order as number) < 0 ||
      typeof raw.lockSetComplete !== 'boolean' ||
      !Array.isArray(raw.heldLocks) ||
      raw.heldLocks.length > MAX_LOCKS_PER_SITE
    ) {
      return invalid();
    }

    const declaredFields = groups.get(raw.groupId);
    if (!declaredFields || !declaredFields.has(raw.fieldId)) return invalid();

    const nextGroupCount = (groupReadCounts.get(raw.groupId) ?? 0) + 1;
    if (nextGroupCount > MAX_READS_PER_GROUP) return invalid();
    groupReadCounts.set(raw.groupId, nextGroupCount);

    const seenLocks = new Set<string>();
    const heldLocks: HeldLockAcquisition[] = [];
    for (const rawLock of raw.heldLocks) {
      if (!isRecord(rawLock) || !isId(rawLock.lockId) || !isId(rawLock.acquisitionId)) {
        return invalid();
      }
      const key = lockKey({ lockId: rawLock.lockId, acquisitionId: rawLock.acquisitionId });
      if (seenLocks.has(key)) return invalid();
      const existingOwner = acquisitionOwners.get(rawLock.acquisitionId);
      if (existingOwner !== undefined && existingOwner !== rawLock.lockId) return invalid();
      acquisitionOwners.set(rawLock.acquisitionId, rawLock.lockId);
      seenLocks.add(key);
      heldLocks.push({ lockId: rawLock.lockId, acquisitionId: rawLock.acquisitionId });
    }
    heldLocks.sort(compareLock);

    const key = sequenceKey(raw.groupId, raw.actorId, raw.pathId);
    let orders = sequenceOrders.get(key);
    if (!orders) {
      orders = new Set<number>();
      sequenceOrders.set(key, orders);
    }
    if (orders.has(raw.order as number)) return invalid();
    orders.add(raw.order as number);

    let sequence = sequences.get(key);
    if (!sequence) {
      sequence = {
        groupId: raw.groupId,
        actorId: raw.actorId,
        pathId: raw.pathId,
        sites: [],
      };
      sequences.set(key, sequence);
    }
    seenSiteIds.add(raw.siteId);
    sequence.sites.push({
      siteId: raw.siteId,
      groupId: raw.groupId,
      fieldId: raw.fieldId,
      actorId: raw.actorId,
      pathId: raw.pathId,
      order: raw.order as number,
      heldLocks,
      lockSetComplete: raw.lockSetComplete,
      location: normalizeLocation(raw.location),
    });
  }

  for (const sequence of sequences.values()) {
    sequence.sites.sort((a, b) => a.order - b.order || compareText(a.siteId, b.siteId));
  }

  return { complete: value.complete, sequences };
}

function sharedAcquisitions(sites: readonly CompositeReadSite[]): HeldLockAcquisition[] {
  if (sites.length === 0) return [];
  let common = new Map<string, HeldLockAcquisition>(
    sites[0]!.heldLocks.map((lock) => [lockKey(lock), lock]),
  );
  for (let index = 1; index < sites.length && common.size > 0; index++) {
    const next = new Set(sites[index]!.heldLocks.map(lockKey));
    common = new Map([...common.entries()].filter(([key]) => next.has(key)));
  }
  return [...common.values()].sort(compareLock);
}

function sharedLockIds(sites: readonly CompositeReadSite[]): string[] {
  if (sites.length === 0) return [];
  let common = new Set<string>(sites[0]!.heldLocks.map((lock) => lock.lockId));
  for (let index = 1; index < sites.length && common.size > 0; index++) {
    const next = new Set(sites[index]!.heldLocks.map((lock) => lock.lockId));
    common = new Set([...common].filter((lockId) => next.has(lockId)));
  }
  return [...common].sort(compareText);
}

function toWitnessSite(site: CompositeReadSite): CompositeReadWitnessSite {
  return Object.freeze({
    siteId: site.siteId,
    fieldId: site.fieldId,
    order: site.order,
    heldLocks: Object.freeze(site.heldLocks.map((lock) => Object.freeze({ ...lock }))),
    location: Object.freeze({ ...site.location }),
  });
}

/**
 * Compares caller-declared composite reads before and after for one actor and path.
 * Flags loss of a shared uninterrupted lock acquisition even when each field remains
 * individually protected, and distinguishes release-and-reacquire of the same lock.
 * Results are bounded, deterministic, model-inferred source witnesses only; they do
 * not inspect source code, execute a detector, or assert that a race occurred.
 */
export function compareLockProtectedSnapshotConsistency(
  input: LockProtectedSnapshotConsistencyInput,
): LockProtectedSnapshotConsistencyReport {
  if (!isRecord(input)) return invalid();
  const groups = normalizeGroups(input.groups);
  const before = normalizeSnapshot(input.before, groups);
  const after = normalizeSnapshot(input.after, groups);

  if (!before.complete || !after.complete) {
    return Object.freeze({
      checkerVersion: LOCK_PROTECTED_SNAPSHOT_CONSISTENCY_VERSION,
      evidenceLevel: 'model_inferred',
      findings: Object.freeze([]),
      inconclusive: Object.freeze([Object.freeze({ reason: 'incomplete-snapshot' })]),
      truncated: false,
      summary: 'Snapshot read inventory is incomplete; no composite read conclusion can be drawn.',
    });
  }

  const findings: SnapshotConsistencyFinding[] = [];
  const inconclusive: SnapshotConsistencyInconclusive[] = [];

  const keys = [...new Set([...before.sequences.keys(), ...after.sequences.keys()])].sort(
    compareText,
  );

  for (const key of keys) {
    const prior = before.sequences.get(key);
    const current = after.sequences.get(key);
    const sequence = (prior ?? current)!;
    const priorBySite = new Map(prior?.sites.map((site) => [site.siteId, site]));
    const currentBySite = new Map(current?.sites.map((site) => [site.siteId, site]));
    if (
      !prior ||
      !current ||
      priorBySite.size !== currentBySite.size ||
      [...priorBySite.keys()].some((siteId) => !currentBySite.has(siteId))
    ) {
      inconclusive.push({
        groupId: sequence.groupId,
        actorId: sequence.actorId,
        pathId: sequence.pathId,
        reason: 'read-site-set-changed',
      });
      continue;
    }

    if (prior.sites.length < 2) continue;

    if (
      prior.sites.some((site) => !site.lockSetComplete) ||
      current.sites.some((site) => !site.lockSetComplete)
    ) {
      inconclusive.push({
        groupId: current.groupId,
        actorId: current.actorId,
        pathId: current.pathId,
        reason: 'incomplete-lock-inventory',
      });
      continue;
    }

    if (
      [...currentBySite.entries()].some(
        ([siteId, site]) => priorBySite.get(siteId)!.fieldId !== site.fieldId,
      )
    ) {
      inconclusive.push({
        groupId: current.groupId,
        actorId: current.actorId,
        pathId: current.pathId,
        reason: 'read-site-field-changed',
      });
      continue;
    }

    const beforeShared = sharedAcquisitions(prior.sites);
    if (beforeShared.length === 0) continue;

    const afterShared = sharedAcquisitions(current.sites);
    if (afterShared.length > 0) continue;

    const afterCommonLocks = sharedLockIds(current.sites);
    findings.push(
      Object.freeze({
        groupId: current.groupId,
        actorId: current.actorId,
        pathId: current.pathId,
        reason:
          afterCommonLocks.length > 0 ? 'lock-release-and-reacquire' : 'lost-shared-acquisition',
        individuallyProtected: current.sites.every((site) => site.heldLocks.length > 0),
        beforeSharedAcquisitions: Object.freeze(
          beforeShared.map((lock) => Object.freeze({ ...lock })),
        ),
        afterSharedLockIds: Object.freeze(afterCommonLocks),
        beforeSites: Object.freeze(prior.sites.map(toWitnessSite)),
        afterSites: Object.freeze(current.sites.map(toWitnessSite)),
        evidenceLevel: 'model_inferred',
      }),
    );
  }

  findings.sort(
    (a, b) =>
      compareText(a.groupId, b.groupId) ||
      compareText(a.actorId, b.actorId) ||
      compareText(a.pathId, b.pathId),
  );
  inconclusive.sort(
    (a, b) =>
      compareText(a.groupId ?? '', b.groupId ?? '') ||
      compareText(a.actorId ?? '', b.actorId ?? '') ||
      compareText(a.pathId ?? '', b.pathId ?? '') ||
      compareText(a.reason, b.reason),
  );

  let truncated = false;
  let boundedFindings = findings;
  if (boundedFindings.length > MAX_FINDINGS) {
    boundedFindings = boundedFindings.slice(0, MAX_FINDINGS);
    truncated = true;
  }

  let boundedInconclusive = inconclusive;
  if (truncated) {
    boundedInconclusive = boundedInconclusive.slice(0, MAX_INCONCLUSIVE - 1);
    boundedInconclusive.push({ reason: 'output-truncated' });
  } else if (boundedInconclusive.length > MAX_INCONCLUSIVE) {
    boundedInconclusive = boundedInconclusive.slice(0, MAX_INCONCLUSIVE - 1);
    boundedInconclusive.push({ reason: 'output-truncated' });
    truncated = true;
  }

  const summary =
    boundedFindings.length === 0
      ? 'No loss of a shared uninterrupted lock acquisition was observed across matched composite reads.'
      : `Observed ${boundedFindings.length} composite read${boundedFindings.length === 1 ? '' : 's'} that lost a shared uninterrupted lock acquisition (model-inferred witness only).`;

  return Object.freeze({
    checkerVersion: LOCK_PROTECTED_SNAPSHOT_CONSISTENCY_VERSION,
    evidenceLevel: 'model_inferred',
    findings: Object.freeze(boundedFindings),
    inconclusive: Object.freeze(boundedInconclusive.map((entry) => Object.freeze({ ...entry }))),
    truncated,
    summary,
  });
}
