import { NormalizationError, unsafeCharacters } from './sarif.js';

/** Compares caller-normalized critical-section lock identities; it does not inspect code or run a race detector. */
export const LOCK_IDENTITY_REPLACEMENT_VERSION = '1.0.0';

export const MAX_LOCK_IDENTITY_ACCESSES = 1000;
export const MAX_LOCKS_PER_ACCESS = 64;
export const MAX_LOCK_IDENTITY_PAIRS = 20000;
export const MAX_LOCK_IDENTITY_FINDINGS = 500;
export const MAX_LOCK_IDENTITY_INCONCLUSIVE = 500;

const MAX_ID_LENGTH = 256;
const MAX_PATH_LENGTH = 512;

export type LockLifetime = 'shared' | 'per-call' | 'unknown';

export interface LockGuard {
  /** Caller-normalized lock instance identity. */
  readonly instanceId: string;
  /** Lifetime classification supplied by the caller; `'unknown'` marks unknown aliasing. */
  readonly lifetime: LockLifetime;
}

export interface LockIdentityLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export interface LockIdentityAccess {
  /** Stable identifier for the same access site across before and after snapshots. */
  readonly accessId: string;
  /** Caller-normalized shared-state identity. */
  readonly stateId: string;
  readonly mode: 'read' | 'write';
  readonly locks: readonly LockGuard[];
  readonly location: LockIdentityLocation;
}

export interface LockIdentitySnapshot {
  readonly complete: boolean;
  readonly accesses: readonly LockIdentityAccess[];
}

export interface LockIdentityReplacementInput {
  readonly before: LockIdentitySnapshot;
  readonly after: LockIdentitySnapshot;
}

export interface LockIdentityReplacementFinding {
  readonly stateId: string;
  readonly accessIds: readonly [string, string];
  readonly lostLockIds: readonly string[];
  readonly locations: readonly [LockIdentityLocation, LockIdentityLocation];
  readonly evidenceLevel: 'model_inferred';
}

export interface LockIdentityInconclusiveEntry {
  readonly stateId?: string;
  readonly accessIds?: readonly [string, string];
  readonly reason: 'incomplete-snapshot' | 'unknown-aliasing' | 'output-limit-reached';
}

export interface LockIdentityReplacementReport {
  readonly checkerVersion: typeof LOCK_IDENTITY_REPLACEMENT_VERSION;
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly LockIdentityReplacementFinding[];
  readonly inconclusive: readonly LockIdentityInconclusiveEntry[];
  readonly truncated: boolean;
  readonly summary: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isValidId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= MAX_ID_LENGTH &&
    !unsafeCharacters(value)
  );
}

function isValidFile(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_PATH_LENGTH &&
    !unsafeCharacters(value)
  );
}

function normalizeGuards(raw: unknown): readonly LockGuard[] {
  if (!Array.isArray(raw)) throw new NormalizationError('invalid_input');
  if (raw.length > MAX_LOCKS_PER_ACCESS) throw new NormalizationError('size_limit');

  const unique = new Map<string, LockGuard>();
  for (const entry of raw) {
    if (!isRecord(entry) || !isValidId(entry.instanceId)) {
      throw new NormalizationError('invalid_input');
    }
    if (
      entry.lifetime !== 'shared' &&
      entry.lifetime !== 'per-call' &&
      entry.lifetime !== 'unknown'
    ) {
      throw new NormalizationError('invalid_input');
    }
    const key = `${entry.instanceId}\u0000${entry.lifetime}`;
    unique.set(key, { instanceId: entry.instanceId, lifetime: entry.lifetime });
  }

  return [...unique.values()].sort(
    (a, b) => compareText(a.instanceId, b.instanceId) || compareText(a.lifetime, b.lifetime),
  );
}

function accessFingerprint(access: LockIdentityAccess): string {
  return JSON.stringify([
    access.accessId,
    access.stateId,
    access.mode,
    access.location.file,
    access.location.line,
    access.location.column,
    access.locks.map((lock) => [lock.instanceId, lock.lifetime]),
  ]);
}

function normalizeSnapshot(value: unknown): {
  complete: boolean;
  accesses: Map<string, LockIdentityAccess>;
} {
  if (!isRecord(value) || typeof value.complete !== 'boolean' || !Array.isArray(value.accesses)) {
    throw new NormalizationError('invalid_input');
  }
  if (value.accesses.length > MAX_LOCK_IDENTITY_ACCESSES) {
    throw new NormalizationError('size_limit');
  }

  const accesses = new Map<string, LockIdentityAccess>();
  const fingerprints = new Map<string, string>();

  for (const raw of value.accesses) {
    if (
      !isRecord(raw) ||
      !isValidId(raw.accessId) ||
      !isValidId(raw.stateId) ||
      (raw.mode !== 'read' && raw.mode !== 'write') ||
      !isRecord(raw.location) ||
      !isValidFile(raw.location.file) ||
      !Number.isSafeInteger(raw.location.line) ||
      (raw.location.line as number) < 1 ||
      !Number.isSafeInteger(raw.location.column) ||
      (raw.location.column as number) < 1
    ) {
      throw new NormalizationError('invalid_input');
    }

    const normalized: LockIdentityAccess = {
      accessId: raw.accessId,
      stateId: raw.stateId,
      mode: raw.mode,
      locks: normalizeGuards(raw.locks),
      location: {
        file: raw.location.file,
        line: raw.location.line as number,
        column: raw.location.column as number,
      },
    };
    const fingerprint = accessFingerprint(normalized);
    const existing = fingerprints.get(normalized.accessId);
    if (existing !== undefined) {
      if (existing !== fingerprint) throw new NormalizationError('invalid_input');
      continue;
    }

    fingerprints.set(normalized.accessId, fingerprint);
    accesses.set(normalized.accessId, normalized);
  }

  return { complete: value.complete, accesses };
}

function sharedLockIds(access: LockIdentityAccess): Set<string> {
  const result = new Set<string>();
  for (const lock of access.locks) {
    if (lock.lifetime === 'shared') result.add(lock.instanceId);
  }
  return result;
}

function commonSharedLocks(a: LockIdentityAccess, b: LockIdentityAccess): string[] {
  const locksA = sharedLockIds(a);
  const common = new Set<string>();
  for (const lock of b.locks) {
    if (lock.lifetime === 'shared' && locksA.has(lock.instanceId)) common.add(lock.instanceId);
  }
  return [...common].sort(compareText);
}

function hasUnknownLifetime(access: LockIdentityAccess): boolean {
  return access.locks.some((lock) => lock.lifetime === 'unknown');
}

function hasPerCallLifetime(access: LockIdentityAccess): boolean {
  return access.locks.some((lock) => lock.lifetime === 'per-call');
}

function freezeReport(
  findings: LockIdentityReplacementFinding[],
  inconclusive: LockIdentityInconclusiveEntry[],
  truncated: boolean,
  summary: string,
): LockIdentityReplacementReport {
  return Object.freeze({
    checkerVersion: LOCK_IDENTITY_REPLACEMENT_VERSION,
    evidenceLevel: 'model_inferred',
    findings: Object.freeze(
      findings.map((finding) =>
        Object.freeze({
          ...finding,
          accessIds: Object.freeze([...finding.accessIds]) as unknown as readonly [string, string],
          lostLockIds: Object.freeze([...finding.lostLockIds]),
          locations: Object.freeze([
            Object.freeze({ ...finding.locations[0] }),
            Object.freeze({ ...finding.locations[1] }),
          ]) as unknown as readonly [LockIdentityLocation, LockIdentityLocation],
        }),
      ),
    ),
    inconclusive: Object.freeze(
      inconclusive.map((entry) =>
        Object.freeze(
          entry.accessIds
            ? {
                ...entry,
                accessIds: Object.freeze([...entry.accessIds]) as unknown as readonly [
                  string,
                  string,
                ],
              }
            : { ...entry },
        ),
      ),
    ),
    truncated,
    summary,
  });
}

/**
 * Compares before and after caller-normalized critical-section accesses to the same
 * state and reports conflicting pairs that still take a lock but lose their last
 * common shared protecting instance after a change to per-call construction.
 *
 * Results are strictly `model_inferred` and do not establish whether a runtime race
 * occurred.
 */
export function compareLockIdentityReplacements(
  input: LockIdentityReplacementInput,
): LockIdentityReplacementReport {
  if (!isRecord(input)) throw new NormalizationError('invalid_input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);

  if (!before.complete || !after.complete) {
    return freezeReport(
      [],
      [{ reason: 'incomplete-snapshot' }],
      false,
      'Lock identity inventory is incomplete; no replacement conclusion can be drawn.',
    );
  }

  const byState = new Map<string, LockIdentityAccess[]>();
  for (const access of after.accesses.values()) {
    const group = byState.get(access.stateId);
    if (group) group.push(access);
    else byState.set(access.stateId, [access]);
  }

  const stateIds = [...byState.keys()].sort(compareText);
  const findings: LockIdentityReplacementFinding[] = [];
  const inconclusive: LockIdentityInconclusiveEntry[] = [];
  let candidatePairs = 0;

  for (const stateId of stateIds) {
    const group = byState.get(stateId)!;
    group.sort((a, b) => compareText(a.accessId, b.accessId));

    for (let left = 0; left < group.length; left++) {
      for (let right = left + 1; right < group.length; right++) {
        if (++candidatePairs > MAX_LOCK_IDENTITY_PAIRS) {
          throw new NormalizationError('size_limit');
        }

        const currentA = group[left]!;
        const currentB = group[right]!;
        if (currentA.mode === 'read' && currentB.mode === 'read') continue;

        const priorA = before.accesses.get(currentA.accessId);
        const priorB = before.accesses.get(currentB.accessId);
        if (!priorA || !priorB || priorA.stateId !== stateId || priorB.stateId !== stateId) {
          continue;
        }

        if (currentA.locks.length === 0 || currentB.locks.length === 0) continue;

        const afterCommon = commonSharedLocks(currentA, currentB);
        if (afterCommon.length > 0) continue;

        const beforeCommon = commonSharedLocks(priorA, priorB);
        if (
          hasUnknownLifetime(priorA) ||
          hasUnknownLifetime(priorB) ||
          hasUnknownLifetime(currentA) ||
          hasUnknownLifetime(currentB)
        ) {
          inconclusive.push({
            stateId,
            accessIds: [currentA.accessId, currentB.accessId],
            reason: 'unknown-aliasing',
          });
          continue;
        }

        if (beforeCommon.length === 0) continue;
        if (!hasPerCallLifetime(currentA) && !hasPerCallLifetime(currentB)) continue;

        findings.push({
          stateId,
          accessIds: [currentA.accessId, currentB.accessId],
          lostLockIds: beforeCommon,
          locations: [currentA.location, currentB.location],
          evidenceLevel: 'model_inferred',
        });
      }
    }
  }

  let truncated = false;
  if (findings.length > MAX_LOCK_IDENTITY_FINDINGS) {
    findings.length = MAX_LOCK_IDENTITY_FINDINGS;
    truncated = true;
  }
  if (inconclusive.length > MAX_LOCK_IDENTITY_INCONCLUSIVE) {
    inconclusive.length = MAX_LOCK_IDENTITY_INCONCLUSIVE;
    truncated = true;
  }
  if (truncated && inconclusive.length < MAX_LOCK_IDENTITY_INCONCLUSIVE) {
    inconclusive.push({ reason: 'output-limit-reached' });
  }

  const summary =
    findings.length === 0
      ? inconclusive.length === 0
        ? 'No conflicting access pair lost its last common shared lock instance to per-call construction.'
        : `No lock-identity replacement finding reported; ${inconclusive.length} pair${inconclusive.length === 1 ? '' : 's'} marked inconclusive.`
      : `Observed ${findings.length} conflicting access pair${findings.length === 1 ? '' : 's'} that lost a common shared lock instance after a change to per-call construction (model_inferred).`;

  return freezeReport(findings, inconclusive, truncated, summary);
}
