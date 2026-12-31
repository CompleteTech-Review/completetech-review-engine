/**
 * Compares caller-normalized feature usage snapshots and explicit browser flag
 * requirements against pinned offline support tables. It does not infer browser
 * settings, prefix handling, runtime availability, or table provenance.
 */
import {
  BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportInput,
  type BrowserSupportSource,
  type BrowserTarget,
  type FeatureUsage,
  type SupportEntry,
  type SupportStatus,
} from './browser-support-check.js';

export const BROWSER_FLAG_DEPENDENCY_VERSION = '1.0.0';

const MAX_ITEMS = 1000;
const MAX_RESULTS = 10_000;
const MAX_FLAGS = 32;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

export interface IdentifiedFeatureUsage extends FeatureUsage {
  readonly id: string;
}

export interface FlagAwareBrowserTarget extends BrowserTarget {
  /** Flags explicitly declared enabled for this target. Omitted means none declared. */
  readonly enabledFlags?: readonly string[];
}

export interface BrowserFlagDependencySnapshot {
  readonly complete: boolean;
  readonly usages: readonly IdentifiedFeatureUsage[];
  readonly targets: readonly FlagAwareBrowserTarget[];
  readonly table?: BrowserSupportInput['table'];
  /** Optional pinned revision; mismatch yields indeterminate results. */
  readonly expectedTableRevision?: string;
}

export interface BrowserFlagDependencyInput {
  readonly before: BrowserFlagDependencySnapshot;
  readonly after: BrowserFlagDependencySnapshot;
}

export type FlagSupportState =
  'unconditional' | 'flag-gated' | 'flag-enabled' | 'partial' | 'unsupported' | 'unknown';

export type FlagDependencyReason =
  | 'missing-targets'
  | 'missing-table'
  | 'missing-table-revision'
  | 'table-revision-mismatch'
  | 'missing-entry'
  | 'missing-flags'
  | 'conflicting-entries'
  | 'unmatched-before'
  | 'table-supported'
  | 'table-partial'
  | 'table-unsupported'
  | 'table-unknown'
  | 'support-flags';

export type FlagMatchStatus = 'matched' | 'unmatched-new' | 'unmatched-indeterminate';

export interface BrowserFlagDependencyEntry {
  readonly id: string;
  readonly feature: string;
  readonly source: BrowserSupportSource;
  readonly beforeSource: BrowserSupportSource | null;
  readonly target: BrowserTarget | null;
  readonly matchStatus: FlagMatchStatus;
  readonly beforeState: FlagSupportState | null;
  readonly afterState: FlagSupportState;
  readonly beforeSupport: SupportStatus | null;
  readonly afterSupport: SupportStatus;
  readonly reason: FlagDependencyReason;
  readonly requiredFlags: readonly string[];
  readonly enabledFlags: readonly string[];
  readonly missingFlags: readonly string[];
  readonly addedFlags: readonly string[];
  readonly removedFlags: readonly string[];
}

export interface BrowserFlagDependencyResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_FLAG_DEPENDENCY_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly beforeTableRevision: string | null;
    readonly afterTableRevision: string | null;
    readonly evidenceLevel: 'static_tool';
  };
  readonly newDependencies: readonly BrowserFlagDependencyEntry[];
  readonly changedFlags: readonly BrowserFlagDependencyEntry[];
  readonly removedFlagDependencies: readonly BrowserFlagDependencyEntry[];
  readonly satisfiedByEnabledFlags: readonly BrowserFlagDependencyEntry[];
  readonly unchangedDependencies: readonly BrowserFlagDependencyEntry[];
  readonly indeterminate: readonly BrowserFlagDependencyEntry[];
}

interface NormalizedTarget {
  readonly browser: string;
  readonly version: string;
  readonly enabledFlags: readonly string[];
}

interface NormalizedUsage {
  readonly id: string;
  readonly feature: string;
  readonly source: BrowserSupportSource;
}

interface NormalizedEntry {
  readonly support: SupportStatus;
  readonly flags: readonly string[] | undefined;
}

interface EvaluatedOccurrence {
  readonly id: string;
  readonly feature: string;
  readonly source: BrowserSupportSource;
  readonly target: BrowserTarget | null;
  readonly state: FlagSupportState;
  readonly support: SupportStatus;
  readonly reason: FlagDependencyReason;
  readonly requiredFlags: readonly string[];
  readonly enabledFlags: readonly string[];
  readonly missingFlags: readonly string[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER_PATTERN.test(value);
}

function isDenseArray(value: unknown): value is unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) return false;
  }
  return true;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function canonicalFlags(flags: readonly string[]): string[] {
  return [...new Set(flags)].sort(compareStrings);
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function validateSource(value: unknown): BrowserSupportSource {
  if (
    !isObject(value) ||
    !isIdentifier(value.repository) ||
    !isIdentifier(value.revision) ||
    typeof value.path !== 'string' ||
    value.path.length === 0 ||
    value.path.length > 512 ||
    value.path.startsWith('/') ||
    /^[A-Za-z]:/.test(value.path) ||
    value.path.includes('\\') ||
    /(?:^|\/)\.\.(?:\/|$)/.test(value.path) ||
    /\p{Cc}/u.test(value.path) ||
    typeof value.line !== 'number' ||
    !Number.isSafeInteger(value.line) ||
    value.line <= 0
  ) {
    return invalid();
  }
  return {
    repository: value.repository,
    revision: value.revision,
    path: value.path,
    line: value.line,
  };
}

function validateFlagList(value: unknown): string[] {
  if (!isDenseArray(value) || value.length > MAX_FLAGS) return invalid();
  const out: string[] = [];
  for (const flag of value) {
    if (!isIdentifier(flag)) return invalid();
    out.push(flag);
  }
  return canonicalFlags(out);
}

function tableKey(feature: string, browser: string, version: string): string {
  return JSON.stringify([feature, browser, version]);
}

function occurrenceKey(id: string, feature: string, target: BrowserTarget | null): string {
  return JSON.stringify([id, feature, target?.browser ?? null, target?.version ?? null]);
}

function compareEntries(a: BrowserFlagDependencyEntry, b: BrowserFlagDependencyEntry): number {
  return (
    compareStrings(a.id, b.id) ||
    compareStrings(a.feature, b.feature) ||
    compareStrings(a.target?.browser ?? '', b.target?.browser ?? '') ||
    compareStrings(a.target?.version ?? '', b.target?.version ?? '') ||
    compareStrings(a.source.repository, b.source.repository) ||
    compareStrings(a.source.revision, b.source.revision) ||
    compareStrings(a.source.path, b.source.path) ||
    a.source.line - b.source.line
  );
}

function evaluateSnapshot(snapshot: unknown): {
  readonly complete: boolean;
  readonly tableRevision: string | null;
  readonly targets: readonly NormalizedTarget[];
  readonly occurrences: readonly EvaluatedOccurrence[];
  readonly byKey: ReadonlyMap<string, EvaluatedOccurrence>;
} {
  if (
    !isObject(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !isDenseArray(snapshot.usages) ||
    !isDenseArray(snapshot.targets) ||
    snapshot.usages.length > MAX_ITEMS ||
    snapshot.targets.length > MAX_ITEMS ||
    snapshot.usages.length * Math.max(1, snapshot.targets.length) > MAX_RESULTS ||
    (snapshot.expectedTableRevision !== undefined && !isIdentifier(snapshot.expectedTableRevision))
  ) {
    return invalid();
  }

  const seenUsageIds = new Set<string>();
  const usages: NormalizedUsage[] = [];
  for (const item of snapshot.usages) {
    if (
      !isObject(item) ||
      !isIdentifier(item.id) ||
      !isIdentifier(item.feature) ||
      seenUsageIds.has(item.id)
    ) {
      return invalid();
    }
    seenUsageIds.add(item.id);
    usages.push({
      id: item.id,
      feature: item.feature,
      source: validateSource(item.source),
    });
  }

  const targetMap = new Map<string, NormalizedTarget>();
  for (const item of snapshot.targets) {
    if (!isObject(item) || !isIdentifier(item.browser) || !isIdentifier(item.version)) {
      return invalid();
    }
    const enabledFlags = item.enabledFlags === undefined ? [] : validateFlagList(item.enabledFlags);
    const key = JSON.stringify([item.browser, item.version]);
    const existing = targetMap.get(key);
    if (existing) {
      if (!arraysEqual(existing.enabledFlags, enabledFlags)) return invalid();
      continue;
    }
    targetMap.set(key, { browser: item.browser, version: item.version, enabledFlags });
  }
  const targets = [...targetMap.values()];

  const rawTable = snapshot.table;
  let tableRevision: string | null = null;
  const entries = new Map<string, NormalizedEntry[]>();
  if (rawTable !== undefined) {
    if (
      !isObject(rawTable) ||
      (rawTable.revision !== undefined && !isIdentifier(rawTable.revision)) ||
      !isDenseArray(rawTable.entries) ||
      rawTable.entries.length > MAX_ITEMS
    ) {
      return invalid();
    }
    tableRevision = rawTable.revision ?? null;
    for (const rawEntry of rawTable.entries) {
      if (
        !isObject(rawEntry) ||
        !isIdentifier(rawEntry.feature) ||
        !isIdentifier(rawEntry.browser) ||
        !isIdentifier(rawEntry.version) ||
        !['supported', 'unsupported', 'partial', 'unknown'].includes(String(rawEntry.support))
      ) {
        return invalid();
      }
      const entry = rawEntry as unknown as SupportEntry;
      const flags = entry.flags === undefined ? undefined : validateFlagList(entry.flags);
      const k = tableKey(entry.feature, entry.browser, entry.version);
      const list = entries.get(k) ?? [];
      list.push({ support: entry.support, flags });
      entries.set(k, list);
    }
  }

  const expectedRevision = snapshot.expectedTableRevision;
  const occurrences: EvaluatedOccurrence[] = [];
  const byKey = new Map<string, EvaluatedOccurrence>();

  for (const usage of usages) {
    const targetList: readonly (NormalizedTarget | null)[] = targets.length > 0 ? targets : [null];
    for (const target of targetList) {
      let state: FlagSupportState = 'unknown';
      let support: SupportStatus = 'unknown';
      let reason: FlagDependencyReason;
      let requiredFlags: string[] = [];
      const enabledFlags = target ? [...target.enabledFlags] : [];
      let missingFlags: string[] = [];

      if (!target) {
        reason = 'missing-targets';
      } else if (rawTable === undefined) {
        reason = 'missing-table';
      } else if (tableRevision === null) {
        reason = 'missing-table-revision';
      } else if (expectedRevision !== undefined && tableRevision !== expectedRevision) {
        reason = 'table-revision-mismatch';
      } else {
        const matches = entries.get(tableKey(usage.feature, target.browser, target.version)) ?? [];
        const first = matches[0];
        if (!first) {
          reason = 'missing-entry';
        } else {
          const conflicting = matches.some((candidate) => {
            if (candidate.support !== first.support) return true;
            if (candidate.flags === undefined && first.flags === undefined) return false;
            if (candidate.flags === undefined || first.flags === undefined) return true;
            return !arraysEqual(candidate.flags, first.flags);
          });
          if (conflicting) {
            reason = 'conflicting-entries';
          } else if (first.flags === undefined) {
            support = first.support;
            reason = 'missing-flags';
          } else {
            requiredFlags = [...first.flags];
            const enabledSet = new Set(enabledFlags);
            missingFlags = requiredFlags.filter((flag) => !enabledSet.has(flag));
            support = first.support;
            if (first.support === 'supported') {
              if (requiredFlags.length === 0) {
                state = 'unconditional';
                reason = 'table-supported';
              } else if (missingFlags.length > 0) {
                state = 'flag-gated';
                reason = 'support-flags';
              } else {
                state = 'flag-enabled';
                reason = 'support-flags';
              }
            } else if (first.support === 'partial') {
              if (requiredFlags.length > 0 && missingFlags.length > 0) {
                state = 'flag-gated';
                reason = 'support-flags';
              } else {
                state = 'partial';
                reason = requiredFlags.length > 0 ? 'support-flags' : 'table-partial';
              }
            } else if (first.support === 'unsupported') {
              state = 'unsupported';
              reason = 'table-unsupported';
            } else {
              state = 'unknown';
              reason = 'table-unknown';
            }
          }
        }
      }

      const occurrence: EvaluatedOccurrence = {
        id: usage.id,
        feature: usage.feature,
        source: { ...usage.source },
        target: target ? { browser: target.browser, version: target.version } : null,
        state,
        support,
        reason,
        requiredFlags,
        enabledFlags,
        missingFlags,
      };
      occurrences.push(occurrence);
      byKey.set(occurrenceKey(usage.id, usage.feature, occurrence.target), occurrence);
    }
  }

  return {
    complete: snapshot.complete,
    tableRevision,
    targets,
    occurrences,
    byKey,
  };
}

/**
 * Identifies feature support that now depends on enabling a browser flag across
 * caller-normalized before/after snapshots using explicit flag requirements and
 * pinned support table revisions.
 */
export function findBrowserFlagDependencies(
  input: BrowserFlagDependencyInput,
): BrowserFlagDependencyResult {
  if (!isObject(input)) return invalid();
  const before = evaluateSnapshot(input.before);
  const after = evaluateSnapshot(input.after);

  const newDependencies: BrowserFlagDependencyEntry[] = [];
  const changedFlags: BrowserFlagDependencyEntry[] = [];
  const removedFlagDependencies: BrowserFlagDependencyEntry[] = [];
  const satisfiedByEnabledFlags: BrowserFlagDependencyEntry[] = [];
  const unchangedDependencies: BrowserFlagDependencyEntry[] = [];
  const indeterminate: BrowserFlagDependencyEntry[] = [];

  for (const curr of after.occurrences) {
    const prev = before.byKey.get(occurrenceKey(curr.id, curr.feature, curr.target));
    const beforeEvaluatedTarget =
      curr.target !== null &&
      before.targets.some(
        (occurrence) =>
          occurrence.browser === curr.target?.browser &&
          occurrence.version === curr.target?.version,
      );
    const matchStatus: FlagMatchStatus = prev
      ? 'matched'
      : before.complete && beforeEvaluatedTarget
        ? 'unmatched-new'
        : 'unmatched-indeterminate';

    const prevSet = new Set(prev?.requiredFlags ?? []);
    const currSet = new Set(curr.requiredFlags);
    const addedFlags = curr.requiredFlags.filter((flag) => !prevSet.has(flag));
    const removedFlags = (prev?.requiredFlags ?? []).filter((flag) => !currSet.has(flag));

    const buildEntry = (reasonOverride?: FlagDependencyReason): BrowserFlagDependencyEntry => ({
      id: curr.id,
      feature: curr.feature,
      source: { ...curr.source },
      beforeSource: prev ? { ...prev.source } : null,
      target: curr.target ? { ...curr.target } : null,
      matchStatus,
      beforeState: prev?.state ?? null,
      afterState: curr.state,
      beforeSupport: prev?.support ?? null,
      afterSupport: curr.support,
      reason: reasonOverride ?? curr.reason,
      requiredFlags: [...curr.requiredFlags],
      enabledFlags: [...curr.enabledFlags],
      missingFlags: [...curr.missingFlags],
      addedFlags,
      removedFlags,
    });

    if (curr.state === 'unknown') {
      indeterminate.push(buildEntry());
      continue;
    }

    if (curr.state === 'flag-enabled') {
      satisfiedByEnabledFlags.push(buildEntry());
      continue;
    }

    if (prev) {
      if (prev.state === 'unknown') {
        if (curr.state === 'flag-gated') {
          indeterminate.push(buildEntry(prev.reason));
        }
        continue;
      }

      if (prev.requiredFlags.length > 0 && curr.state === 'unconditional') {
        removedFlagDependencies.push(buildEntry());
        continue;
      }

      if (
        prev.requiredFlags.length > 0 &&
        curr.requiredFlags.length > 0 &&
        !arraysEqual(prev.requiredFlags, curr.requiredFlags)
      ) {
        changedFlags.push(buildEntry());
        continue;
      }

      if (prev.state !== 'flag-gated' && curr.state === 'flag-gated') {
        newDependencies.push(buildEntry());
        continue;
      }

      if (prev.state === 'flag-gated' && curr.state === 'flag-gated') {
        unchangedDependencies.push(buildEntry());
        continue;
      }
      continue;
    }

    if (curr.state === 'flag-gated') {
      if (!beforeEvaluatedTarget) {
        indeterminate.push(buildEntry('missing-targets'));
      } else if (before.complete) {
        newDependencies.push(buildEntry());
      } else {
        indeterminate.push(buildEntry('unmatched-before'));
      }
    }
  }

  newDependencies.sort(compareEntries);
  changedFlags.sort(compareEntries);
  removedFlagDependencies.sort(compareEntries);
  satisfiedByEnabledFlags.sort(compareEntries);
  unchangedDependencies.sort(compareEntries);
  indeterminate.sort(compareEntries);

  return {
    provenance: {
      validatorVersion: BROWSER_FLAG_DEPENDENCY_VERSION,
      checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
      beforeTableRevision: before.tableRevision,
      afterTableRevision: after.tableRevision,
      evidenceLevel: 'static_tool',
    },
    newDependencies,
    changedFlags,
    removedFlagDependencies,
    satisfiedByEnabledFlags,
    unchangedDependencies,
    indeterminate,
  };
}
