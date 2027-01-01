/**
 * Offline identification of fallback branches that become unnecessary for every
 * declared browser target solely because the supported target list shrinks.
 *
 * Results are static_tool evidence for human review; this module never removes
 * application code, runs Browserslist, downloads support data, or executes browsers.
 */
import {
  checkBrowserSupport,
  type BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportDiagnostic,
  type BrowserSupportInput,
  type BrowserTarget,
  type FeatureUsage,
} from './browser-support-check.js';

export const BROWSER_FALLBACK_TARGET_SUNSET_VERSION = '1.0.0';

const MAX_PAIRS = 1000;
const MAX_TARGETS = 1000;
const MAX_RESULTS = 10_000;

export interface BrowserTargetList {
  readonly complete: boolean;
  readonly targets: readonly BrowserTarget[];
}

export interface BrowserFallbackTargetSunsetPair {
  readonly id: string;
  readonly primary: FeatureUsage;
  readonly fallback: FeatureUsage;
}

export interface BrowserFallbackTargetSunsetInput {
  readonly pairs: readonly BrowserFallbackTargetSunsetPair[];
  readonly beforeTargets: BrowserTargetList;
  readonly afterTargets: BrowserTargetList;
  readonly table?: BrowserSupportInput['table'];
  /** When supplied, a different table revision keeps outcomes uncertain. */
  readonly expectedTableRevision?: string;
}

export type FallbackSunsetStatus = 'sunset' | 'retained' | 'uncertain';

export type FallbackSunsetReason =
  | 'target-list-shrink-sunset'
  | 'surviving-primary-gap'
  | 'fallback-never-covered-gap'
  | 'no-removed-target-witness'
  | 'incomplete-target-list'
  | 'empty-targets'
  | 'missing-table'
  | 'missing-table-revision'
  | 'table-revision-mismatch'
  | 'remaining-target-uncertain'
  | 'removed-target-uncertain';

export interface BrowserFallbackTargetWitness {
  readonly target: BrowserTarget;
  readonly primary: BrowserSupportDiagnostic;
  readonly fallback: BrowserSupportDiagnostic;
}

export interface BrowserFallbackTargetSunsetPairResult {
  readonly id: string;
  readonly primary: FeatureUsage;
  readonly fallback: FeatureUsage;
  readonly status: FallbackSunsetStatus;
  readonly reason: FallbackSunsetReason;
  /** Removed targets where primary was definitely unsupported and fallback was definitely supported. */
  readonly formerTargetWitnesses: readonly BrowserFallbackTargetWitness[];
  /** Remaining targets where primary is definitely unsupported. */
  readonly survivingPrimaryGaps: readonly BrowserSupportDiagnostic[];
  /** Diagnostics that prevented a definite sunset or retained classification. */
  readonly uncertainDiagnostics: readonly BrowserSupportDiagnostic[];
}

export interface BrowserFallbackTargetSunsetResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_FALLBACK_TARGET_SUNSET_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly tableRevision: string | null;
    readonly tableRevisionMatches: boolean;
    readonly evidenceLevel: 'static_tool';
  };
  readonly targetListsComplete: {
    readonly before: boolean;
    readonly after: boolean;
  };
  readonly removedTargets: readonly BrowserTarget[];
  readonly retainedTargets: readonly BrowserTarget[];
  readonly addedTargets: readonly BrowserTarget[];
  readonly sunsetCandidates: readonly BrowserFallbackTargetSunsetPairResult[];
  readonly retained: readonly BrowserFallbackTargetSunsetPairResult[];
  readonly uncertain: readonly BrowserFallbackTargetSunsetPairResult[];
  readonly pairs: readonly BrowserFallbackTargetSunsetPairResult[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

function targetKey(target: BrowserTarget): string {
  return JSON.stringify([target.browser, target.version]);
}

function snapshotTarget(target: BrowserTarget): BrowserTarget {
  return { browser: target.browser, version: target.version };
}

function snapshotUsage(usage: FeatureUsage): FeatureUsage {
  const { repository, revision, path, line } = usage.source;
  return {
    feature: usage.feature,
    source: { repository, revision, path, line },
  };
}

function normalizeTargetList(value: unknown): {
  complete: boolean;
  targets: BrowserTarget[];
} {
  if (!isObject(value) || typeof value.complete !== 'boolean' || !Array.isArray(value.targets)) {
    return invalid();
  }
  if (value.targets.length > MAX_TARGETS) return invalid();
  const seen = new Set<string>();
  const targets: BrowserTarget[] = [];
  for (let i = 0; i < value.targets.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(value.targets, i)) return invalid();
    const raw = value.targets[i];
    if (!isObject(raw) || !isIdentifier(raw.browser) || !isIdentifier(raw.version)) {
      return invalid();
    }
    const target: BrowserTarget = { browser: raw.browser, version: raw.version };
    const key = targetKey(target);
    if (!seen.has(key)) {
      seen.add(key);
      targets.push(target);
    }
  }
  return { complete: value.complete, targets };
}

function normalizePairs(value: unknown): {
  ids: string[];
  primaries: FeatureUsage[];
  fallbacks: FeatureUsage[];
} {
  if (!Array.isArray(value) || value.length > MAX_PAIRS) return invalid();
  const seenIds = new Set<string>();
  const ids: string[] = [];
  const primaries: FeatureUsage[] = [];
  const fallbacks: FeatureUsage[] = [];
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) return invalid();
    const raw = value[i];
    if (
      !isObject(raw) ||
      !isIdentifier(raw.id) ||
      seenIds.has(raw.id) ||
      !isObject(raw.primary) ||
      !isObject(raw.fallback)
    ) {
      return invalid();
    }
    seenIds.add(raw.id);
    ids.push(raw.id);
    primaries.push(raw.primary as unknown as FeatureUsage);
    fallbacks.push(raw.fallback as unknown as FeatureUsage);
  }
  return { ids, primaries, fallbacks };
}

/**
 * Evaluates caller-supplied explicit primary/fallback feature pairs across two
 * complete browser target lists and one pinned support table.
 *
 * A pair is reported as a `sunset` candidate only when:
 * - both target lists are marked complete and non-empty,
 * - a pinned table revision is present (and matches `expectedTableRevision` if given),
 * - at least one removed target witnesses a definite primary `unsupported` gap
 *   covered by a definite fallback `supported` entry, and
 * - every remaining target in `afterTargets` has confirmed primary `supported`.
 *
 * Partial support, support flags, missing entries, conflicting entries, unknown
 * entries, empty or incomplete target lists, and missing or mismatched table
 * revisions are kept separate in `uncertain`.
 */
export function assessBrowserFallbackTargetSunset(
  input: BrowserFallbackTargetSunsetInput,
): BrowserFallbackTargetSunsetResult {
  if (
    !isObject(input) ||
    (input.expectedTableRevision !== undefined && !isIdentifier(input.expectedTableRevision))
  ) {
    return invalid();
  }

  const normalizedPairs = normalizePairs(input.pairs);
  const before = normalizeTargetList(input.beforeTargets);
  const after = normalizeTargetList(input.afterTargets);

  const beforeKeys = new Set(before.targets.map(targetKey));
  const afterKeys = new Set(after.targets.map(targetKey));

  const removedTargets = before.targets
    .filter((target) => !afterKeys.has(targetKey(target)))
    .map(snapshotTarget);
  const retainedTargets = after.targets
    .filter((target) => beforeKeys.has(targetKey(target)))
    .map(snapshotTarget);
  const addedTargets = after.targets
    .filter((target) => !beforeKeys.has(targetKey(target)))
    .map(snapshotTarget);

  const unionTargets: BrowserTarget[] = [...before.targets, ...addedTargets];
  if (unionTargets.length > MAX_TARGETS) return invalid();
  if (normalizedPairs.ids.length * Math.max(1, unionTargets.length) > MAX_RESULTS) {
    return invalid();
  }

  const tableArg = input.table === undefined ? {} : { table: input.table };
  const primaryCheck = checkBrowserSupport({
    usages: normalizedPairs.primaries,
    targets: unionTargets,
    ...tableArg,
  });
  const fallbackCheck = checkBrowserSupport({
    usages: normalizedPairs.fallbacks,
    targets: unionTargets,
    ...tableArg,
  });

  const tableRevision = primaryCheck.provenance.tableRevision;
  const tableRevisionMatches =
    input.expectedTableRevision === undefined || tableRevision === input.expectedTableRevision;

  const stride = Math.max(1, unionTargets.length);
  const unionIndexByKey = new Map<string, number>();
  for (let i = 0; i < unionTargets.length; i += 1) {
    unionIndexByKey.set(targetKey(unionTargets[i]!), i);
  }

  const pairs: BrowserFallbackTargetSunsetPairResult[] = [];
  const sunsetCandidates: BrowserFallbackTargetSunsetPairResult[] = [];
  const retained: BrowserFallbackTargetSunsetPairResult[] = [];
  const uncertain: BrowserFallbackTargetSunsetPairResult[] = [];

  for (let pairIndex = 0; pairIndex < normalizedPairs.ids.length; pairIndex += 1) {
    const id = normalizedPairs.ids[pairIndex]!;
    const offset = pairIndex * stride;
    const primarySlice = primaryCheck.diagnostics.slice(offset, offset + stride);
    const fallbackSlice = fallbackCheck.diagnostics.slice(offset, offset + stride);

    const primaryUsage = snapshotUsage(normalizedPairs.primaries[pairIndex]!);
    const fallbackUsage = snapshotUsage(normalizedPairs.fallbacks[pairIndex]!);

    const formerTargetWitnesses: BrowserFallbackTargetWitness[] = [];
    const survivingPrimaryGaps: BrowserSupportDiagnostic[] = [];
    const remainingUncertain: BrowserSupportDiagnostic[] = [];
    const removedUncertain: BrowserSupportDiagnostic[] = [];
    let removedUnsupportedGapCount = 0;

    if (unionTargets.length > 0) {
      for (const target of after.targets) {
        const diag = primarySlice[unionIndexByKey.get(targetKey(target))!]!;
        if (diag.status === 'unsupported') {
          survivingPrimaryGaps.push(diag);
        } else if (diag.status !== 'supported') {
          remainingUncertain.push(diag);
        }
      }

      for (const target of removedTargets) {
        const idx = unionIndexByKey.get(targetKey(target))!;
        const primaryDiag = primarySlice[idx]!;
        const fallbackDiag = fallbackSlice[idx]!;
        if (primaryDiag.status === 'unsupported') {
          if (fallbackDiag.status === 'supported') {
            formerTargetWitnesses.push({
              target: snapshotTarget(target),
              primary: primaryDiag,
              fallback: fallbackDiag,
            });
          } else if (fallbackDiag.status === 'unsupported') {
            removedUnsupportedGapCount += 1;
          } else {
            removedUncertain.push(fallbackDiag);
          }
        } else if (primaryDiag.status !== 'supported') {
          removedUncertain.push(primaryDiag);
        }
      }
    }

    let status: FallbackSunsetStatus;
    let reason: FallbackSunsetReason;
    let uncertainDiagnostics: BrowserSupportDiagnostic[] = [
      ...remainingUncertain,
      ...removedUncertain,
    ];

    if (!before.complete || !after.complete) {
      status = 'uncertain';
      reason = 'incomplete-target-list';
    } else if (before.targets.length === 0 || after.targets.length === 0) {
      status = 'uncertain';
      reason = 'empty-targets';
      if (unionTargets.length === 0 && primarySlice.length > 0) {
        uncertainDiagnostics = [...primarySlice];
      }
    } else if (input.table === undefined) {
      status = 'uncertain';
      reason = 'missing-table';
    } else if (tableRevision === null) {
      status = 'uncertain';
      reason = 'missing-table-revision';
    } else if (!tableRevisionMatches) {
      status = 'uncertain';
      reason = 'table-revision-mismatch';
    } else if (survivingPrimaryGaps.length > 0) {
      status = 'retained';
      reason = 'surviving-primary-gap';
    } else if (remainingUncertain.length > 0) {
      status = 'uncertain';
      reason = 'remaining-target-uncertain';
    } else if (formerTargetWitnesses.length > 0) {
      status = 'sunset';
      reason = 'target-list-shrink-sunset';
    } else if (removedUncertain.length > 0) {
      status = 'uncertain';
      reason = 'removed-target-uncertain';
    } else if (removedUnsupportedGapCount > 0) {
      status = 'retained';
      reason = 'fallback-never-covered-gap';
    } else {
      status = 'retained';
      reason = 'no-removed-target-witness';
    }

    const resultItem: BrowserFallbackTargetSunsetPairResult = {
      id,
      primary: primaryUsage,
      fallback: fallbackUsage,
      status,
      reason,
      formerTargetWitnesses,
      survivingPrimaryGaps,
      uncertainDiagnostics,
    };

    pairs.push(resultItem);
    if (status === 'sunset') sunsetCandidates.push(resultItem);
    else if (status === 'retained') retained.push(resultItem);
    else uncertain.push(resultItem);
  }

  return {
    provenance: {
      validatorVersion: BROWSER_FALLBACK_TARGET_SUNSET_VERSION,
      checkVersion: primaryCheck.provenance.validatorVersion,
      tableRevision,
      tableRevisionMatches,
      evidenceLevel: 'static_tool',
    },
    targetListsComplete: {
      before: before.complete,
      after: after.complete,
    },
    removedTargets,
    retainedTargets,
    addedTargets,
    sunsetCandidates,
    retained,
    uncertain,
    pairs,
  };
}
