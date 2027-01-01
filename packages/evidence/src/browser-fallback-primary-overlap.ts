/**
 * Offline comparison of caller-normalized primary and fallback execution paths
 * against explicit target-specific activation facts and pinned support tables
 * used by browser-support-check. It detects regressions where both paths run
 * on the same exact browser version despite a caller-declared requirement that
 * exactly one implementation execute. It does not infer guard behavior from
 * feature availability, download support data, or execute browsers.
 */
import {
  checkBrowserSupport,
  BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportDiagnostic,
  type BrowserSupportInput,
  type BrowserTarget,
  type FeatureUsage,
} from './browser-support-check.js';

export const BROWSER_FALLBACK_PRIMARY_OVERLAP_VERSION = '1.0.0';

const MAX_ITEMS = 1000;
const MAX_RESULTS = 10_000;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

export type PathActivationState = 'active' | 'inactive' | 'unknown';

export interface OverlapPath {
  readonly id: string;
  /** Every feature in this path is a required prerequisite for execution. */
  readonly requirements: readonly FeatureUsage[];
}

export interface PathTargetActivation {
  readonly browser: string;
  readonly version: string;
  readonly primary: PathActivationState;
  readonly fallback: PathActivationState;
}

export interface BrowserFallbackPrimaryUsage {
  readonly id: string;
  readonly primary: OverlapPath;
  readonly fallback: OverlapPath;
  /** Explicit activation facts per exact target. Omitted targets stay uncertain. */
  readonly activations: readonly PathTargetActivation[];
}

export interface BrowserFallbackPrimarySnapshot {
  readonly complete: boolean;
  readonly usages: readonly BrowserFallbackPrimaryUsage[];
  readonly targets: readonly BrowserTarget[];
  readonly table?: BrowserSupportInput['table'];
  /** Optional pinned table revision; mismatch yields uncertain results. */
  readonly expectedTableRevision?: string;
}

export interface BrowserFallbackPrimaryOverlapInput {
  readonly before: BrowserFallbackPrimarySnapshot;
  readonly after: BrowserFallbackPrimarySnapshot;
}

export type OverlapStatus = 'overlap' | 'exclusive' | 'no-overlap' | 'inactive' | 'uncertain';

export type OverlapReason =
  | 'missing-targets'
  | 'missing-table'
  | 'missing-table-revision'
  | 'table-revision-mismatch'
  | 'missing-activation'
  | 'unknown-activation'
  | 'conflicting-entries'
  | 'unresolved-flags'
  | 'missing-entry'
  | 'unknown-support'
  | 'partial-support'
  | 'unsupported-prerequisite'
  | 'mutually-exclusive'
  | 'both-inactive'
  | 'both-active-and-supported'
  | 'unmatched-before';

export type OverlapMatchStatus = 'matched' | 'unmatched-new' | 'unmatched-indeterminate';

export interface BrowserFallbackPrimaryOverlapEntry {
  readonly id: string;
  readonly primaryPathId: string;
  readonly fallbackPathId: string;
  readonly target: BrowserTarget | null;
  readonly matchStatus: OverlapMatchStatus;
  readonly beforeStatus: OverlapStatus | null;
  readonly afterStatus: OverlapStatus;
  readonly reason: OverlapReason;
  readonly activation: {
    readonly primary: PathActivationState | null;
    readonly fallback: PathActivationState | null;
  };
  readonly primaryDiagnostics: readonly BrowserSupportDiagnostic[];
  readonly fallbackDiagnostics: readonly BrowserSupportDiagnostic[];
}

export interface BrowserFallbackPrimaryOverlapResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_FALLBACK_PRIMARY_OVERLAP_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly beforeTableRevision: string | null;
    readonly afterTableRevision: string | null;
    readonly evidenceLevel: 'static_tool';
  };
  readonly newOverlaps: readonly BrowserFallbackPrimaryOverlapEntry[];
  readonly unchangedOverlaps: readonly BrowserFallbackPrimaryOverlapEntry[];
  readonly resolvedOverlaps: readonly BrowserFallbackPrimaryOverlapEntry[];
  readonly uncertain: readonly BrowserFallbackPrimaryOverlapEntry[];
  readonly nonOverlapping: readonly BrowserFallbackPrimaryOverlapEntry[];
}

interface NormalizedPath {
  readonly id: string;
  readonly requirements: readonly FeatureUsage[];
}

interface NormalizedUsage {
  readonly id: string;
  readonly primary: NormalizedPath;
  readonly fallback: NormalizedPath;
  readonly activations: ReadonlyMap<string, PathTargetActivation>;
}

interface EvaluatedOccurrence {
  readonly id: string;
  readonly primaryPathId: string;
  readonly fallbackPathId: string;
  readonly target: BrowserTarget | null;
  readonly status: OverlapStatus;
  readonly reason: OverlapReason;
  readonly activation: {
    readonly primary: PathActivationState | null;
    readonly fallback: PathActivationState | null;
  };
  readonly primaryDiagnostics: readonly BrowserSupportDiagnostic[];
  readonly fallbackDiagnostics: readonly BrowserSupportDiagnostic[];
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

function isActivationState(value: unknown): value is PathActivationState {
  return value === 'active' || value === 'inactive' || value === 'unknown';
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function targetKey(browser: string, version: string): string {
  return JSON.stringify([browser, version]);
}

function occurrenceKey(id: string, target: BrowserTarget | null): string {
  return JSON.stringify([id, target?.browser ?? null, target?.version ?? null]);
}

function compareDiagnostics(a: BrowserSupportDiagnostic, b: BrowserSupportDiagnostic): number {
  return (
    compareStrings(a.feature, b.feature) ||
    compareStrings(a.source.repository, b.source.repository) ||
    compareStrings(a.source.revision, b.source.revision) ||
    compareStrings(a.source.path, b.source.path) ||
    a.source.line - b.source.line
  );
}

function compareEntries(
  a: BrowserFallbackPrimaryOverlapEntry,
  b: BrowserFallbackPrimaryOverlapEntry,
): number {
  return (
    compareStrings(a.id, b.id) ||
    compareStrings(a.target?.browser ?? '', b.target?.browser ?? '') ||
    compareStrings(a.target?.version ?? '', b.target?.version ?? '') ||
    compareStrings(a.primaryPathId, b.primaryPathId) ||
    compareStrings(a.fallbackPathId, b.fallbackPathId)
  );
}

function normalizePath(value: unknown): NormalizedPath {
  if (
    !isObject(value) ||
    !isIdentifier(value.id) ||
    !isDenseArray(value.requirements) ||
    value.requirements.length === 0 ||
    value.requirements.length > MAX_ITEMS
  ) {
    return invalid();
  }
  const requirements: FeatureUsage[] = [];
  for (const raw of value.requirements) {
    if (!isObject(raw) || !isIdentifier(raw.feature) || !isObject(raw.source)) return invalid();
    requirements.push({
      feature: raw.feature,
      source: {
        repository: raw.source.repository as string,
        revision: raw.source.revision as string,
        path: raw.source.path as string,
        line: raw.source.line as number,
      },
    });
  }
  return { id: value.id, requirements };
}

function classifySupportDiagnostics(diagnostics: readonly BrowserSupportDiagnostic[]): {
  readonly status: OverlapStatus;
  readonly reason: OverlapReason;
} {
  if (diagnostics.some((d) => d.reason === 'conflicting-entries')) {
    return { status: 'uncertain', reason: 'conflicting-entries' };
  }
  if (diagnostics.some((d) => d.reason === 'support-flags')) {
    return { status: 'uncertain', reason: 'unresolved-flags' };
  }
  if (diagnostics.some((d) => d.reason === 'missing-entry')) {
    return { status: 'uncertain', reason: 'missing-entry' };
  }
  if (diagnostics.some((d) => d.status === 'unknown')) {
    return { status: 'uncertain', reason: 'unknown-support' };
  }
  if (diagnostics.some((d) => d.status === 'partial')) {
    return { status: 'uncertain', reason: 'partial-support' };
  }
  if (diagnostics.some((d) => d.status === 'unsupported')) {
    return { status: 'no-overlap', reason: 'unsupported-prerequisite' };
  }
  return { status: 'overlap', reason: 'both-active-and-supported' };
}

function cloneDiagnostic(d: BrowserSupportDiagnostic): BrowserSupportDiagnostic {
  return {
    feature: d.feature,
    source: {
      repository: d.source.repository,
      revision: d.source.revision,
      path: d.source.path,
      line: d.source.line,
    },
    target: d.target ? { browser: d.target.browser, version: d.target.version } : null,
    status: d.status,
    reason: d.reason,
    flags: [...d.flags].sort(compareStrings),
  };
}

function evaluateSnapshot(snapshot: unknown): {
  readonly complete: boolean;
  readonly tableRevision: string | null;
  readonly targetKeys: ReadonlySet<string>;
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
    (snapshot.expectedTableRevision !== undefined && !isIdentifier(snapshot.expectedTableRevision))
  ) {
    return invalid();
  }

  const targetMap = new Map<string, BrowserTarget>();
  for (const item of snapshot.targets) {
    if (!isObject(item) || !isIdentifier(item.browser) || !isIdentifier(item.version)) {
      return invalid();
    }
    const key = targetKey(item.browser, item.version);
    if (!targetMap.has(key)) {
      targetMap.set(key, { browser: item.browser, version: item.version });
    }
  }
  const targets = [...targetMap.values()].sort(
    (a, b) => compareStrings(a.browser, b.browser) || compareStrings(a.version, b.version),
  );
  const targetKeys = new Set(targetMap.keys());

  const seenUsageIds = new Set<string>();
  const usages: NormalizedUsage[] = [];
  let totalRequirements = 0;
  for (const rawUsage of snapshot.usages) {
    if (!isObject(rawUsage) || !isIdentifier(rawUsage.id) || seenUsageIds.has(rawUsage.id)) {
      return invalid();
    }
    seenUsageIds.add(rawUsage.id);
    const primary = normalizePath(rawUsage.primary);
    const fallback = normalizePath(rawUsage.fallback);
    if (primary.id === fallback.id) return invalid();
    if (!isDenseArray(rawUsage.activations) || rawUsage.activations.length > MAX_ITEMS) {
      return invalid();
    }
    const activations = new Map<string, PathTargetActivation>();
    for (const rawAct of rawUsage.activations) {
      if (
        !isObject(rawAct) ||
        !isIdentifier(rawAct.browser) ||
        !isIdentifier(rawAct.version) ||
        !isActivationState(rawAct.primary) ||
        !isActivationState(rawAct.fallback)
      ) {
        return invalid();
      }
      const key = targetKey(rawAct.browser, rawAct.version);
      const existing = activations.get(key);
      if (existing) {
        if (existing.primary !== rawAct.primary || existing.fallback !== rawAct.fallback) {
          return invalid();
        }
        continue;
      }
      activations.set(key, {
        browser: rawAct.browser,
        version: rawAct.version,
        primary: rawAct.primary,
        fallback: rawAct.fallback,
      });
    }
    totalRequirements += primary.requirements.length + fallback.requirements.length;
    usages.push({ id: rawUsage.id, primary, fallback, activations });
  }

  const targetCount = Math.max(1, targets.length);
  if (usages.length * targetCount > MAX_RESULTS || totalRequirements * targetCount > MAX_RESULTS) {
    return invalid();
  }

  const rawTable = snapshot.table as BrowserSupportInput['table'] | undefined;
  if (rawTable !== undefined) {
    if (
      !isObject(rawTable) ||
      (rawTable.revision !== undefined && !isIdentifier(rawTable.revision)) ||
      !isDenseArray(rawTable.entries) ||
      rawTable.entries.length > MAX_ITEMS
    ) {
      return invalid();
    }
  }
  const tableRevision = rawTable?.revision ?? null;
  const expectedRevision = snapshot.expectedTableRevision;

  // Validate table entries and requirements via checkBrowserSupport once if needed.
  const allTableCheck = (requirements: readonly FeatureUsage[]) =>
    checkBrowserSupport({
      usages: requirements,
      targets,
      ...(rawTable === undefined ? {} : { table: rawTable }),
    });

  // Always validate table even when there are no usages.
  if (rawTable !== undefined && usages.length === 0) {
    allTableCheck([]);
  }

  const occurrences: EvaluatedOccurrence[] = [];
  const byKey = new Map<string, EvaluatedOccurrence>();

  for (const usage of usages) {
    const primaryChecked = allTableCheck(usage.primary.requirements);
    const fallbackChecked = allTableCheck(usage.fallback.requirements);

    const targetList: readonly (BrowserTarget | null)[] = targets.length > 0 ? targets : [null];
    for (const target of targetList) {
      const matchTarget = (d: BrowserSupportDiagnostic) =>
        d.target?.browser === target?.browser && d.target?.version === target?.version;

      const primaryDiagnostics = primaryChecked.diagnostics
        .filter(matchTarget)
        .map(cloneDiagnostic)
        .sort(compareDiagnostics);
      const fallbackDiagnostics = fallbackChecked.diagnostics
        .filter(matchTarget)
        .map(cloneDiagnostic)
        .sort(compareDiagnostics);

      const act = target
        ? usage.activations.get(targetKey(target.browser, target.version))
        : undefined;
      const activation = {
        primary: act?.primary ?? null,
        fallback: act?.fallback ?? null,
      };

      let status: OverlapStatus;
      let reason: OverlapReason;

      if (!target) {
        status = 'uncertain';
        reason = 'missing-targets';
      } else if (rawTable === undefined) {
        status = 'uncertain';
        reason = 'missing-table';
      } else if (tableRevision === null) {
        status = 'uncertain';
        reason = 'missing-table-revision';
      } else if (expectedRevision !== undefined && tableRevision !== expectedRevision) {
        status = 'uncertain';
        reason = 'table-revision-mismatch';
      } else if (!act) {
        status = 'uncertain';
        reason = 'missing-activation';
      } else if (act.primary === 'unknown' || act.fallback === 'unknown') {
        status = 'uncertain';
        reason = 'unknown-activation';
      } else if (act.primary === 'inactive' && act.fallback === 'inactive') {
        status = 'inactive';
        reason = 'both-inactive';
      } else if (act.primary === 'inactive' || act.fallback === 'inactive') {
        status = 'exclusive';
        reason = 'mutually-exclusive';
      } else {
        const classified = classifySupportDiagnostics([
          ...primaryDiagnostics,
          ...fallbackDiagnostics,
        ]);
        status = classified.status;
        reason = classified.reason;
      }

      const occurrence: EvaluatedOccurrence = {
        id: usage.id,
        primaryPathId: usage.primary.id,
        fallbackPathId: usage.fallback.id,
        target: target ? { browser: target.browser, version: target.version } : null,
        status,
        reason,
        activation,
        primaryDiagnostics,
        fallbackDiagnostics,
      };
      occurrences.push(occurrence);
      byKey.set(occurrenceKey(usage.id, occurrence.target), occurrence);
    }
  }

  return {
    complete: snapshot.complete,
    tableRevision,
    targetKeys,
    occurrences,
    byKey,
  };
}

/**
 * Compares before and after caller-normalized snapshots to detect compatibility
 * regressions where both a primary implementation and a fallback execute on the
 * same exact browser version despite an exclusive-execution requirement.
 */
export function detectBrowserFallbackPrimaryOverlap(
  input: BrowserFallbackPrimaryOverlapInput,
): BrowserFallbackPrimaryOverlapResult {
  if (!isObject(input)) return invalid();
  const before = evaluateSnapshot(input.before);
  const after = evaluateSnapshot(input.after);

  const newOverlaps: BrowserFallbackPrimaryOverlapEntry[] = [];
  const unchangedOverlaps: BrowserFallbackPrimaryOverlapEntry[] = [];
  const resolvedOverlaps: BrowserFallbackPrimaryOverlapEntry[] = [];
  const uncertain: BrowserFallbackPrimaryOverlapEntry[] = [];
  const nonOverlapping: BrowserFallbackPrimaryOverlapEntry[] = [];

  for (const curr of after.occurrences) {
    const prev = before.byKey.get(occurrenceKey(curr.id, curr.target));
    const beforeEvaluatedTarget =
      curr.target !== null &&
      before.targetKeys.has(targetKey(curr.target.browser, curr.target.version));

    const matchStatus: OverlapMatchStatus = prev
      ? 'matched'
      : before.complete && beforeEvaluatedTarget
        ? 'unmatched-new'
        : 'unmatched-indeterminate';

    const buildEntry = (reasonOverride?: OverlapReason): BrowserFallbackPrimaryOverlapEntry => ({
      id: curr.id,
      primaryPathId: curr.primaryPathId,
      fallbackPathId: curr.fallbackPathId,
      target: curr.target ? { browser: curr.target.browser, version: curr.target.version } : null,
      matchStatus,
      beforeStatus: prev?.status ?? null,
      afterStatus: curr.status,
      reason: reasonOverride ?? curr.reason,
      activation: { ...curr.activation },
      primaryDiagnostics: curr.primaryDiagnostics,
      fallbackDiagnostics: curr.fallbackDiagnostics,
    });

    if (curr.status === 'uncertain') {
      uncertain.push(buildEntry());
      continue;
    }

    if (curr.status === 'overlap') {
      if (prev) {
        if (prev.status === 'overlap') {
          unchangedOverlaps.push(buildEntry());
        } else if (prev.status === 'uncertain') {
          uncertain.push(buildEntry(prev.reason));
        } else {
          newOverlaps.push(buildEntry());
        }
      } else if (!beforeEvaluatedTarget) {
        uncertain.push(buildEntry('missing-targets'));
      } else if (before.complete) {
        newOverlaps.push(buildEntry());
      } else {
        uncertain.push(buildEntry('unmatched-before'));
      }
      continue;
    }

    if (prev?.status === 'overlap') {
      resolvedOverlaps.push(buildEntry());
    } else {
      nonOverlapping.push(buildEntry());
    }
  }

  newOverlaps.sort(compareEntries);
  unchangedOverlaps.sort(compareEntries);
  resolvedOverlaps.sort(compareEntries);
  uncertain.sort(compareEntries);
  nonOverlapping.sort(compareEntries);

  return {
    provenance: {
      validatorVersion: BROWSER_FALLBACK_PRIMARY_OVERLAP_VERSION,
      checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
      beforeTableRevision: before.tableRevision,
      afterTableRevision: after.tableRevision,
      evidenceLevel: 'static_tool',
    },
    newOverlaps,
    unchangedOverlaps,
    resolvedOverlaps,
    uncertain,
    nonOverlapping,
  };
}
