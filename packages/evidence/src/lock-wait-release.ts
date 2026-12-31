import { NormalizationError } from './sarif.js';

const MAX_SITES = 2000;
const MAX_HELD_LOCKS = 100;
const MAX_DIAGNOSTICS = 100;
const MAX_ID_LENGTH = 256;
const MAX_PATH_LENGTH = 1024;

export interface LockWaitLocation {
  readonly path: string;
  readonly line: number;
}

/** Caller-normalized condition waits. Lock identities must already be canonical. */
export interface LockWaitSite {
  readonly siteId: string;
  readonly conditionId: string;
  readonly requiredLock: string;
  readonly actor: string;
  readonly heldLocks: readonly string[];
  readonly heldLocksComplete: boolean;
  readonly location: LockWaitLocation;
}

export interface LockWaitSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LockWaitSite[];
}

export interface LockWaitReleaseFinding {
  readonly siteId: string;
  readonly conditionId: string;
  readonly requiredLock: string;
  readonly actor: string;
  readonly location: LockWaitLocation;
  readonly evidenceLevel: 'model_inferred';
}

export type LockWaitReleaseDiagnostic =
  | { readonly code: 'incomplete-snapshot' }
  | { readonly code: 'conflicting-site-records'; readonly siteId: string }
  | { readonly code: 'new-site'; readonly siteId: string }
  | { readonly code: 'changed-actor'; readonly siteId: string }
  | { readonly code: 'changed-binding'; readonly siteId: string }
  | { readonly code: 'unknown-held-locks'; readonly siteId: string };

export interface LockWaitReleaseResult {
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly LockWaitReleaseFinding[];
  readonly diagnostics: readonly LockWaitReleaseDiagnostic[];
}

const invalid = (): never => {
  throw new NormalizationError('invalid_input');
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
function isId(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > MAX_ID_LENGTH)
    return false;
  return ![...value].some((character) => {
    const code = character.codePointAt(0)!;
    return code <= 0x1f || code === 0x7f;
  });
}
function isPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_PATH_LENGTH &&
    !value.startsWith('/') &&
    !value.includes('\\') &&
    ![...value].some((character) => {
      const code = character.codePointAt(0)!;
      return code <= 0x1f || code === 0x7f;
    }) &&
    value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..')
  );
}
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const recordKey = (site: LockWaitSite): string =>
  JSON.stringify([
    site.conditionId,
    site.requiredLock,
    site.actor,
    [...site.heldLocks].sort(compareText),
    site.heldLocksComplete,
    site.location.path,
    site.location.line,
  ]);

function normalizeSnapshot(value: unknown): {
  complete: boolean;
  sites: Map<string, LockWaitSite>;
  conflicts: Set<string>;
} {
  if (!isRecord(value) || typeof value.complete !== 'boolean' || !Array.isArray(value.sites))
    return invalid();
  if (value.sites.length > MAX_SITES) return invalid();
  const sites = new Map<string, LockWaitSite>();
  const conflicts = new Set<string>();
  const seen = new Map<string, string>();
  for (const raw of value.sites) {
    if (
      !isRecord(raw) ||
      !isId(raw.siteId) ||
      !isId(raw.conditionId) ||
      !isId(raw.requiredLock) ||
      !isId(raw.actor) ||
      !Array.isArray(raw.heldLocks) ||
      raw.heldLocks.length > MAX_HELD_LOCKS ||
      raw.heldLocks.some((lock) => !isId(lock)) ||
      new Set(raw.heldLocks).size !== raw.heldLocks.length ||
      typeof raw.heldLocksComplete !== 'boolean' ||
      !isRecord(raw.location) ||
      !isPath(raw.location.path) ||
      !Number.isSafeInteger(raw.location.line) ||
      (raw.location.line as number) < 1
    )
      return invalid();
    const site: LockWaitSite = {
      siteId: raw.siteId,
      conditionId: raw.conditionId,
      requiredLock: raw.requiredLock,
      actor: raw.actor,
      heldLocks: [...raw.heldLocks] as string[],
      heldLocksComplete: raw.heldLocksComplete,
      location: { path: raw.location.path, line: raw.location.line as number },
    };
    const key = recordKey(site);
    const prior = seen.get(site.siteId);
    if (prior !== undefined && prior !== key) conflicts.add(site.siteId);
    else if (prior === undefined) {
      seen.set(site.siteId, key);
      sites.set(site.siteId, site);
    }
  }
  return { complete: value.complete, sites, conflicts };
}

/** Compare normalized wait sites across revisions; this does not parse source or run a detector. */
export function compareLockWaitRelease(input: {
  readonly before: LockWaitSnapshot;
  readonly after: LockWaitSnapshot;
}): LockWaitReleaseResult {
  if (!isRecord(input)) return invalid();
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const findings: LockWaitReleaseFinding[] = [];
  const diagnostics: LockWaitReleaseDiagnostic[] = [];
  const addDiagnostic = (diagnostic: LockWaitReleaseDiagnostic) => {
    if (diagnostics.length < MAX_DIAGNOSTICS) diagnostics.push(diagnostic);
  };
  if (!before.complete || !after.complete) {
    addDiagnostic({ code: 'incomplete-snapshot' });
    return { evidenceLevel: 'model_inferred', findings, diagnostics };
  }

  const ids = [
    ...new Set([
      ...before.sites.keys(),
      ...after.sites.keys(),
      ...before.conflicts,
      ...after.conflicts,
    ]),
  ].sort(compareText);
  for (const siteId of ids) {
    if (before.conflicts.has(siteId) || after.conflicts.has(siteId)) {
      addDiagnostic({ code: 'conflicting-site-records', siteId });
      continue;
    }
    const current = after.sites.get(siteId);
    const prior = before.sites.get(siteId);
    if (!current) continue;
    if (!prior) {
      addDiagnostic({ code: 'new-site', siteId });
      continue;
    }
    if (prior.actor !== current.actor) {
      addDiagnostic({ code: 'changed-actor', siteId });
      continue;
    }
    if (prior.conditionId !== current.conditionId || prior.requiredLock !== current.requiredLock) {
      addDiagnostic({ code: 'changed-binding', siteId });
      continue;
    }
    if (!prior.heldLocksComplete || !current.heldLocksComplete) {
      addDiagnostic({ code: 'unknown-held-locks', siteId });
      continue;
    }
    const heldBefore = prior.heldLocks.includes(prior.requiredLock);
    const heldAfter = current.heldLocks.includes(current.requiredLock);
    if (heldBefore && !heldAfter) {
      findings.push({
        siteId,
        conditionId: current.conditionId,
        requiredLock: current.requiredLock,
        actor: current.actor,
        location: current.location,
        evidenceLevel: 'model_inferred',
      });
    }
  }
  return { evidenceLevel: 'model_inferred', findings, diagnostics };
}
