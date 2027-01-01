/**
 * Offline browser support comparison for retained feature usages inside explicit
 * positive or negative capability guards. Consumes caller-normalized records
 * and checkBrowserSupport inputs; does not parse code, run browsers, or infer
 * unconditional support from optional flags.
 */
import {
  checkBrowserSupport,
  type BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportDiagnostic,
  type BrowserSupportInput,
  type BrowserSupportSource,
  type BrowserTarget,
  type FeatureUsage,
  type SupportStatus,
} from './browser-support-check.js';

export const BROWSER_FEATURE_GUARD_INVERSION_VERSION = '1.0.0';

const MAX_ITEMS = 1000;
const MAX_RESULTS = 10_000;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;

export type GuardPolarity = 'positive' | 'negative';
export type GuardBranch = 'then' | 'else';
export type GuardReachability = 'reachable' | 'unreachable' | 'indeterminate';

export interface FeatureCapabilityGuard {
  /** Normalized capability identifier tested by the guard condition. */
  readonly feature: string;
  /** Whether the guard checks presence ('positive') or absence ('negative'). */
  readonly polarity: GuardPolarity;
  /** Guard branch containing the feature usage. */
  readonly branch: GuardBranch;
}

export interface GuardedFeatureUsage extends FeatureUsage {
  /** Caller-assigned stable identifier unique within its snapshot. */
  readonly id: string;
  readonly guard: FeatureCapabilityGuard;
}

export interface BrowserFeatureGuardInversionInput {
  readonly before: readonly GuardedFeatureUsage[];
  readonly after: readonly GuardedFeatureUsage[];
  readonly targets: readonly BrowserTarget[];
  readonly table?: BrowserSupportInput['table'];
  /** Optional pinned revision; mismatch yields indeterminate entries. */
  readonly expectedTableRevision?: string;
}

export type GuardInversionReason = BrowserSupportDiagnostic['reason'] | 'table-revision-mismatch';

export interface GuardCapabilityEvaluation {
  readonly feature: string;
  readonly polarity: GuardPolarity;
  readonly branch: GuardBranch;
  readonly status: SupportStatus;
  readonly reason: GuardInversionReason;
  readonly flags: readonly string[];
  readonly reachability: GuardReachability;
}

export interface BrowserFeatureGuardInversionEntry {
  readonly id: string;
  readonly feature: string;
  readonly source: BrowserSupportSource;
  readonly beforeSource: BrowserSupportSource;
  readonly target: BrowserTarget | null;
  readonly tableRevision: string | null;
  readonly usageStatus: SupportStatus;
  readonly usageReason: GuardInversionReason;
  readonly usageFlags: readonly string[];
  readonly beforeGuard: GuardCapabilityEvaluation;
  readonly afterGuard: GuardCapabilityEvaluation;
  readonly reason: GuardInversionReason;
}

export interface BrowserFeatureGuardInversionResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_FEATURE_GUARD_INVERSION_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly tableRevision: string | null;
    readonly tableRevisionMatches: boolean;
    readonly evidenceLevel: 'static_tool';
  };
  readonly newlyReachedUnsupported: readonly BrowserFeatureGuardInversionEntry[];
  readonly unchangedUnsupported: readonly BrowserFeatureGuardInversionEntry[];
  readonly indeterminate: readonly BrowserFeatureGuardInversionEntry[];
  readonly unaffected: readonly BrowserFeatureGuardInversionEntry[];
}

interface NormalizedGuardedUsage {
  readonly id: string;
  readonly feature: string;
  readonly source: BrowserSupportSource;
  readonly guard: FeatureCapabilityGuard;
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

function compareEntries(
  a: BrowserFeatureGuardInversionEntry,
  b: BrowserFeatureGuardInversionEntry,
): number {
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

function retentionKey(id: string, feature: string): string {
  return JSON.stringify([id, feature]);
}

function uniqueTargets(targets: readonly BrowserTarget[]): BrowserTarget[] {
  const seen = new Set<string>();
  const unique: BrowserTarget[] = [];
  for (const target of targets) {
    const key = JSON.stringify([target.browser, target.version]);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({ browser: target.browser, version: target.version });
  }
  return unique;
}

function normalizeGuard(value: unknown): FeatureCapabilityGuard {
  if (
    !isObject(value) ||
    !isIdentifier(value.feature) ||
    (value.polarity !== 'positive' && value.polarity !== 'negative') ||
    (value.branch !== 'then' && value.branch !== 'else')
  ) {
    return invalid();
  }
  return {
    feature: value.feature,
    polarity: value.polarity,
    branch: value.branch,
  };
}

function normalizeGuardedUsages(value: unknown): NormalizedGuardedUsage[] {
  if (!isDenseArray(value) || value.length > MAX_ITEMS) return invalid();
  const seenIds = new Set<string>();
  const normalized: NormalizedGuardedUsage[] = [];
  for (const item of value) {
    if (
      !isObject(item) ||
      !isIdentifier(item.id) ||
      seenIds.has(item.id) ||
      !isIdentifier(item.feature)
    ) {
      return invalid();
    }
    seenIds.add(item.id);
    normalized.push({
      id: item.id,
      feature: item.feature,
      source: item.source as BrowserSupportSource,
      guard: normalizeGuard(item.guard),
    });
  }
  return normalized;
}

function evaluateGuard(
  guard: FeatureCapabilityGuard,
  diagnostic: BrowserSupportDiagnostic,
): GuardCapabilityEvaluation {
  let reachability: GuardReachability = 'indeterminate';
  if (diagnostic.status === 'supported' || diagnostic.status === 'unsupported') {
    const capabilityPresent = diagnostic.status === 'supported';
    const conditionHolds = guard.polarity === 'positive' ? capabilityPresent : !capabilityPresent;
    const branchTaken = guard.branch === 'then' ? conditionHolds : !conditionHolds;
    reachability = branchTaken ? 'reachable' : 'unreachable';
  }
  return {
    feature: guard.feature,
    polarity: guard.polarity,
    branch: guard.branch,
    status: diagnostic.status,
    reason: diagnostic.reason,
    flags: [...diagnostic.flags],
    reachability,
  };
}

function mismatchGuardEvaluation(guard: FeatureCapabilityGuard): GuardCapabilityEvaluation {
  return {
    feature: guard.feature,
    polarity: guard.polarity,
    branch: guard.branch,
    status: 'unknown',
    reason: 'table-revision-mismatch',
    flags: [],
    reachability: 'indeterminate',
  };
}

/**
 * Identifies exact browser/version targets that newly reach an unsupported
 * retained feature usage after a guard polarity inversion or branch swap.
 * Guards are evaluated only when their tested capability has a definite
 * supported (unconditional, unflagged) or unsupported entry for the same
 * exact browser and version.
 */
export function findBrowserFeatureGuardInversions(
  input: BrowserFeatureGuardInversionInput,
): BrowserFeatureGuardInversionResult {
  if (
    !isObject(input) ||
    !isDenseArray(input.targets) ||
    input.targets.length > MAX_ITEMS ||
    (input.expectedTableRevision !== undefined && !isIdentifier(input.expectedTableRevision))
  ) {
    return invalid();
  }

  const before = normalizeGuardedUsages(input.before);
  const after = normalizeGuardedUsages(input.after);
  const rawTargetStride = Math.max(1, input.targets.length);
  if (
    before.length * rawTargetStride > MAX_RESULTS ||
    after.length * rawTargetStride > MAX_RESULTS
  ) {
    return invalid();
  }

  const tableArg = input.table === undefined ? {} : { table: input.table };
  const baseCheck = checkBrowserSupport({
    usages: [],
    targets: input.targets as readonly BrowserTarget[],
    ...tableArg,
  });

  const targets = uniqueTargets(input.targets as readonly BrowserTarget[]);
  const stride = Math.max(1, targets.length);

  const beforeUsageCheck = checkBrowserSupport({
    usages: before.map((usage) => ({ feature: usage.feature, source: usage.source })),
    targets,
    ...tableArg,
  });
  const afterUsageCheck = checkBrowserSupport({
    usages: after.map((usage) => ({ feature: usage.feature, source: usage.source })),
    targets,
    ...tableArg,
  });
  const beforeGuardCheck = checkBrowserSupport({
    usages: before.map((usage) => ({ feature: usage.guard.feature, source: usage.source })),
    targets,
    ...tableArg,
  });
  const afterGuardCheck = checkBrowserSupport({
    usages: after.map((usage) => ({ feature: usage.guard.feature, source: usage.source })),
    targets,
    ...tableArg,
  });

  const tableRevision = baseCheck.provenance.tableRevision;
  const tableRevisionMatches =
    input.expectedTableRevision === undefined || tableRevision === input.expectedTableRevision;
  const revisionMismatch =
    targets.length > 0 &&
    input.table !== undefined &&
    tableRevision !== null &&
    !tableRevisionMatches;

  const beforeIndexByKey = new Map<string, number>();
  for (let i = 0; i < before.length; i += 1) {
    const usage = before[i]!;
    beforeIndexByKey.set(retentionKey(usage.id, usage.feature), i);
  }

  const newlyReachedUnsupported: BrowserFeatureGuardInversionEntry[] = [];
  const unchangedUnsupported: BrowserFeatureGuardInversionEntry[] = [];
  const indeterminate: BrowserFeatureGuardInversionEntry[] = [];
  const unaffected: BrowserFeatureGuardInversionEntry[] = [];

  for (let afterIndex = 0; afterIndex < after.length; afterIndex += 1) {
    const afterUsage = after[afterIndex]!;
    const beforeIndex = beforeIndexByKey.get(retentionKey(afterUsage.id, afterUsage.feature));
    if (beforeIndex === undefined) continue;
    const beforeUsage = before[beforeIndex]!;

    for (let targetIndex = 0; targetIndex < stride; targetIndex += 1) {
      const beforeOffset = beforeIndex * stride + targetIndex;
      const afterOffset = afterIndex * stride + targetIndex;

      const beforeUsageDiag = beforeUsageCheck.diagnostics[beforeOffset]!;
      const afterUsageDiag = afterUsageCheck.diagnostics[afterOffset]!;
      const beforeGuardDiag = beforeGuardCheck.diagnostics[beforeOffset]!;
      const afterGuardDiag = afterGuardCheck.diagnostics[afterOffset]!;

      const usageStatus: SupportStatus = revisionMismatch ? 'unknown' : afterUsageDiag.status;
      const usageReason: GuardInversionReason = revisionMismatch
        ? 'table-revision-mismatch'
        : afterUsageDiag.reason;
      const usageFlags: readonly string[] = revisionMismatch ? [] : [...afterUsageDiag.flags];

      const beforeGuard = revisionMismatch
        ? mismatchGuardEvaluation(beforeUsage.guard)
        : evaluateGuard(beforeUsage.guard, beforeGuardDiag);
      const afterGuard = revisionMismatch
        ? mismatchGuardEvaluation(afterUsage.guard)
        : evaluateGuard(afterUsage.guard, afterGuardDiag);

      const reason: GuardInversionReason =
        beforeGuard.reachability === 'indeterminate'
          ? beforeGuard.reason
          : afterGuard.reachability === 'indeterminate'
            ? afterGuard.reason
            : usageReason;

      const entry: BrowserFeatureGuardInversionEntry = {
        id: afterUsage.id,
        feature: afterUsage.feature,
        source: { ...afterUsageDiag.source },
        beforeSource: { ...beforeUsageDiag.source },
        target: afterUsageDiag.target ? { ...afterUsageDiag.target } : null,
        tableRevision,
        usageStatus,
        usageReason,
        usageFlags,
        beforeGuard,
        afterGuard,
        reason,
      };

      if (
        beforeGuard.reachability === 'indeterminate' ||
        afterGuard.reachability === 'indeterminate'
      ) {
        indeterminate.push(entry);
      } else if (afterGuard.reachability === 'unreachable') {
        unaffected.push(entry);
      } else if (usageStatus === 'supported') {
        unaffected.push(entry);
      } else if (usageStatus === 'partial' || usageStatus === 'unknown') {
        indeterminate.push(entry);
      } else if (beforeGuard.reachability === 'unreachable') {
        newlyReachedUnsupported.push(entry);
      } else {
        unchangedUnsupported.push(entry);
      }
    }
  }

  newlyReachedUnsupported.sort(compareEntries);
  unchangedUnsupported.sort(compareEntries);
  indeterminate.sort(compareEntries);
  unaffected.sort(compareEntries);

  return {
    provenance: {
      validatorVersion: BROWSER_FEATURE_GUARD_INVERSION_VERSION,
      checkVersion: baseCheck.provenance.validatorVersion,
      tableRevision,
      tableRevisionMatches,
      evidenceLevel: 'static_tool',
    },
    newlyReachedUnsupported,
    unchangedUnsupported,
    indeterminate,
    unaffected,
  };
}
