/**
 * Offline detection of declared feature pairs that lose every shared fully
 * supported browser target while each feature remains individually supported.
 */
import {
  type BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION,
  checkBrowserCompoundFeatureSupport,
  type BrowserCompoundBlockingPrerequisite,
  type CompoundOperationStatus,
} from './browser-compound-feature-support.js';
import {
  type BROWSER_SUPPORT_CHECK_VERSION,
  checkBrowserSupport,
  type BrowserSupportDiagnostic,
  type BrowserSupportInput,
  type BrowserTarget,
  type FeatureUsage,
} from './browser-support-check.js';

export const BROWSER_FEATURE_JOINT_SUPPORT_VERSION = '1.0.0';
const MAX_PAIRS = 500;
const MAX_TARGETS = 1000;
const MAX_PAIR_TARGETS = 5000;

export interface BrowserFeaturePair {
  readonly id: string;
  readonly first: FeatureUsage;
  readonly second: FeatureUsage;
}

export interface BrowserFeatureJointSupportInput {
  readonly pairs: readonly BrowserFeaturePair[];
  readonly targets: readonly BrowserTarget[];
  readonly beforeTable?: BrowserSupportInput['table'];
  readonly afterTable?: BrowserSupportInput['table'];
  readonly expectedBeforeTableRevision?: string;
  readonly expectedAfterTableRevision?: string;
}

export type BrowserFeatureJointSupportStatus =
  | 'disjoint-support-regression'
  | 'shared-target-retained'
  | 'no-joint-witness-before'
  | 'individual-support-lost'
  | 'indeterminate';

export type BrowserFeatureJointSupportReason =
  | 'disjoint-after-witness'
  | 'shared-target-after'
  | 'no-confirmed-witness-before'
  | 'no-individual-support-after'
  | 'missing-targets'
  | 'missing-table'
  | 'missing-table-revision'
  | 'table-revision-mismatch'
  | 'ambiguous-before-support'
  | 'ambiguous-after-exclusion'
  | 'ambiguous-individual-support';

export interface BrowserFeatureJointTargetResult {
  readonly target: BrowserTarget | null;
  readonly beforeStatus: CompoundOperationStatus;
  readonly afterStatus: CompoundOperationStatus;
  readonly preventingFeatures: readonly BrowserCompoundBlockingPrerequisite[];
}

export interface BrowserFeatureJointPairResult {
  readonly id: string;
  readonly first: FeatureUsage;
  readonly second: FeatureUsage;
  readonly status: BrowserFeatureJointSupportStatus;
  readonly reason: BrowserFeatureJointSupportReason;
  readonly beforeJointWitnesses: readonly BrowserTarget[];
  readonly afterSharedTargets: readonly BrowserTarget[];
  readonly firstSupportedTargetsAfter: readonly BrowserTarget[];
  readonly secondSupportedTargetsAfter: readonly BrowserTarget[];
  readonly targets: readonly BrowserFeatureJointTargetResult[];
}

export interface BrowserFeatureJointSupportResult {
  readonly provenance: {
    readonly validatorVersion: typeof BROWSER_FEATURE_JOINT_SUPPORT_VERSION;
    readonly compoundCheckVersion: typeof BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION;
    readonly checkVersion: typeof BROWSER_SUPPORT_CHECK_VERSION;
    readonly beforeTableRevision: string | null;
    readonly afterTableRevision: string | null;
    readonly beforeTableRevisionMatches: boolean;
    readonly afterTableRevisionMatches: boolean;
    readonly evidenceLevel: 'static_tool';
  };
  readonly pairs: readonly BrowserFeatureJointPairResult[];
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

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) return false;
  }
  return true;
}

function targetKey(target: BrowserTarget | null): string {
  return JSON.stringify([target?.browser ?? null, target?.version ?? null]);
}

function usageKey(usage: FeatureUsage): string {
  return JSON.stringify([
    usage.feature,
    usage.source.repository,
    usage.source.revision,
    usage.source.path,
    usage.source.line,
  ]);
}

function diagnosticKey(usage: FeatureUsage, target: BrowserTarget | null): string {
  return JSON.stringify([
    usage.feature,
    usage.source.repository,
    usage.source.revision,
    usage.source.path,
    usage.source.line,
    target?.browser ?? null,
    target?.version ?? null,
  ]);
}

function cloneUsage(usage: FeatureUsage): FeatureUsage {
  const { repository, revision, path, line } = usage.source;
  return {
    feature: usage.feature,
    source: { repository, revision, path, line },
  };
}

function cloneTarget(target: BrowserTarget): BrowserTarget {
  return { browser: target.browser, version: target.version };
}

function uniqueTargets(targets: readonly BrowserTarget[]): BrowserTarget[] {
  const seen = new Set<string>();
  return targets.filter((target) => {
    const key = targetKey(target);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function uniqueUsages(usages: readonly FeatureUsage[]): FeatureUsage[] {
  const seen = new Set<string>();
  return usages.filter((usage) => {
    const key = usageKey(usage);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function sortPreventingFeatures(
  items: readonly BrowserCompoundBlockingPrerequisite[],
): BrowserCompoundBlockingPrerequisite[] {
  return [...items].sort((left, right) => {
    const leftKey = usageKey(left);
    const rightKey = usageKey(right);
    if (leftKey < rightKey) return -1;
    if (leftKey > rightKey) return 1;
    return 0;
  });
}

function isRevisionPinned(
  table: BrowserSupportInput['table'] | undefined,
  expectedRevision: string | undefined,
): boolean {
  const revision = table?.revision ?? null;
  return expectedRevision === undefined ? revision !== null : revision === expectedRevision;
}

function tableFailureReason(
  beforeTable: BrowserSupportInput['table'] | undefined,
  afterTable: BrowserSupportInput['table'] | undefined,
  beforeMatches: boolean,
  afterMatches: boolean,
): BrowserFeatureJointSupportReason {
  if (!beforeTable || !afterTable) return 'missing-table';
  if (!beforeTable.revision || !afterTable.revision) return 'missing-table-revision';
  if (!beforeMatches || !afterMatches) return 'table-revision-mismatch';
  return 'missing-table';
}

/**
 * Compares caller-declared feature pairs across a stable target inventory and
 * two pinned support tables. It does not fetch browser data, infer feature
 * pairings, resolve target queries, or claim runtime failure.
 */
export function assessBrowserFeatureJointSupport(
  input: BrowserFeatureJointSupportInput,
): BrowserFeatureJointSupportResult {
  if (
    !isObject(input) ||
    !isDenseArray(input.pairs) ||
    !isDenseArray(input.targets) ||
    input.pairs.length > MAX_PAIRS ||
    input.targets.length > MAX_TARGETS ||
    input.pairs.length * Math.max(1, input.targets.length) > MAX_PAIR_TARGETS ||
    (input.expectedBeforeTableRevision !== undefined &&
      !isIdentifier(input.expectedBeforeTableRevision)) ||
    (input.expectedAfterTableRevision !== undefined &&
      !isIdentifier(input.expectedAfterTableRevision))
  ) {
    return invalid();
  }

  const pairIds = new Set<string>();
  const normalizedPairs: BrowserFeaturePair[] = [];
  for (const rawPair of input.pairs) {
    if (
      !isObject(rawPair) ||
      !isIdentifier(rawPair.id) ||
      pairIds.has(rawPair.id) ||
      !isObject(rawPair.first) ||
      !isObject(rawPair.second)
    ) {
      return invalid();
    }
    pairIds.add(rawPair.id);
    normalizedPairs.push({
      id: rawPair.id,
      first: rawPair.first as unknown as FeatureUsage,
      second: rawPair.second as unknown as FeatureUsage,
    });
  }

  const rawTargets = input.targets as readonly BrowserTarget[];
  const beforeTableArg = input.beforeTable === undefined ? {} : { table: input.beforeTable };
  const afterTableArg = input.afterTable === undefined ? {} : { table: input.afterTable };

  const operations = normalizedPairs.map((pair) => ({
    id: pair.id,
    requirements: [pair.first, pair.second],
  }));

  const beforeCompound = checkBrowserCompoundFeatureSupport({
    operations,
    targets: rawTargets,
    ...beforeTableArg,
  });
  const afterCompound = checkBrowserCompoundFeatureSupport({
    operations,
    targets: rawTargets,
    ...afterTableArg,
  });

  const beforeTableRevision = beforeCompound.provenance.tableRevision;
  const afterTableRevision = afterCompound.provenance.tableRevision;
  const beforeTableRevisionMatches = isRevisionPinned(
    input.beforeTable,
    input.expectedBeforeTableRevision,
  );
  const afterTableRevisionMatches = isRevisionPinned(
    input.afterTable,
    input.expectedAfterTableRevision,
  );

  const targets = uniqueTargets(rawTargets);
  const allUsages = uniqueUsages(normalizedPairs.flatMap((pair) => [pair.first, pair.second]));
  const afterIndividualCheck = checkBrowserSupport({
    usages: allUsages,
    targets,
    ...afterTableArg,
  });
  const afterDiagnostics = new Map<string, BrowserSupportDiagnostic>();
  for (const diagnostic of afterIndividualCheck.diagnostics) {
    afterDiagnostics.set(
      JSON.stringify([
        diagnostic.feature,
        diagnostic.source.repository,
        diagnostic.source.revision,
        diagnostic.source.path,
        diagnostic.source.line,
        diagnostic.target?.browser ?? null,
        diagnostic.target?.version ?? null,
      ]),
      diagnostic,
    );
  }

  const tablesReady = beforeTableRevisionMatches && afterTableRevisionMatches;

  const pairs = normalizedPairs.map((pair, index): BrowserFeatureJointPairResult => {
    const beforeOp = beforeCompound.operations[index]!;
    const afterOp = afterCompound.operations[index]!;

    const targetResults: BrowserFeatureJointTargetResult[] = beforeOp.targets.map(
      (beforeTargetResult, targetIndex) => {
        const afterTargetResult = afterOp.targets[targetIndex]!;
        return {
          target: afterTargetResult.target ? cloneTarget(afterTargetResult.target) : null,
          beforeStatus: beforeTableRevisionMatches ? beforeTargetResult.status : 'unknown',
          afterStatus: afterTableRevisionMatches ? afterTargetResult.status : 'unknown',
          preventingFeatures: afterTableRevisionMatches
            ? sortPreventingFeatures(afterTargetResult.blockingPrerequisites)
            : [],
        };
      },
    );

    const beforeJointWitnesses: BrowserTarget[] = [];
    const afterSharedTargets: BrowserTarget[] = [];
    const firstSupportedTargetsAfter: BrowserTarget[] = [];
    const secondSupportedTargetsAfter: BrowserTarget[] = [];

    let beforeAmbiguousCount = 0;
    let afterExcludedCount = 0;
    let afterAmbiguousCount = 0;
    let firstHasAmbiguousAfter = false;
    let secondHasAmbiguousAfter = false;

    if (tablesReady && targets.length > 0) {
      for (const item of targetResults) {
        if (!item.target) continue;
        if (item.beforeStatus === 'supported') {
          beforeJointWitnesses.push(cloneTarget(item.target));
        } else if (item.beforeStatus === 'unknown') {
          beforeAmbiguousCount += 1;
        }

        if (item.afterStatus === 'supported') {
          afterSharedTargets.push(cloneTarget(item.target));
        } else if (item.afterStatus === 'incompatible') {
          afterExcludedCount += 1;
        } else {
          afterAmbiguousCount += 1;
        }

        const firstDiag = afterDiagnostics.get(diagnosticKey(pair.first, item.target));
        const secondDiag = afterDiagnostics.get(diagnosticKey(pair.second, item.target));

        if (firstDiag?.status === 'supported') {
          firstSupportedTargetsAfter.push(cloneTarget(item.target));
        } else if (firstDiag?.status !== 'unsupported') {
          firstHasAmbiguousAfter = true;
        }

        if (secondDiag?.status === 'supported') {
          secondSupportedTargetsAfter.push(cloneTarget(item.target));
        } else if (secondDiag?.status !== 'unsupported') {
          secondHasAmbiguousAfter = true;
        }
      }
    }

    let status: BrowserFeatureJointSupportStatus;
    let reason: BrowserFeatureJointSupportReason;

    if (targets.length === 0) {
      status = 'indeterminate';
      reason = 'missing-targets';
    } else if (!tablesReady) {
      status = 'indeterminate';
      reason = tableFailureReason(
        input.beforeTable,
        input.afterTable,
        beforeTableRevisionMatches,
        afterTableRevisionMatches,
      );
    } else if (afterSharedTargets.length > 0) {
      status = 'shared-target-retained';
      reason = 'shared-target-after';
    } else if (beforeJointWitnesses.length === 0) {
      if (beforeAmbiguousCount > 0) {
        status = 'indeterminate';
        reason = 'ambiguous-before-support';
      } else {
        status = 'no-joint-witness-before';
        reason = 'no-confirmed-witness-before';
      }
    } else if (afterAmbiguousCount > 0 || afterExcludedCount !== targets.length) {
      status = 'indeterminate';
      reason = 'ambiguous-after-exclusion';
    } else if (
      firstSupportedTargetsAfter.length === 0 ||
      secondSupportedTargetsAfter.length === 0
    ) {
      const missingSupportIsAmbiguous =
        (firstSupportedTargetsAfter.length === 0 && firstHasAmbiguousAfter) ||
        (secondSupportedTargetsAfter.length === 0 && secondHasAmbiguousAfter);
      if (missingSupportIsAmbiguous) {
        status = 'indeterminate';
        reason = 'ambiguous-individual-support';
      } else {
        status = 'individual-support-lost';
        reason = 'no-individual-support-after';
      }
    } else {
      status = 'disjoint-support-regression';
      reason = 'disjoint-after-witness';
    }

    return {
      id: pair.id,
      first: cloneUsage(pair.first),
      second: cloneUsage(pair.second),
      status,
      reason,
      beforeJointWitnesses,
      afterSharedTargets,
      firstSupportedTargetsAfter,
      secondSupportedTargetsAfter,
      targets: targetResults,
    };
  });

  return {
    provenance: {
      validatorVersion: BROWSER_FEATURE_JOINT_SUPPORT_VERSION,
      compoundCheckVersion: beforeCompound.provenance.validatorVersion,
      checkVersion: beforeCompound.provenance.checkVersion,
      beforeTableRevision,
      afterTableRevision,
      beforeTableRevisionMatches,
      afterTableRevisionMatches,
      evidenceLevel: 'static_tool',
    },
    pairs,
  };
}
