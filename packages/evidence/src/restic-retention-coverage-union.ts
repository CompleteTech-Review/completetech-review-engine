/**
 * Offline RecoveryGuard assessment of whether caller-resolved restic snapshot
 * retention rules still satisfy an explicit minimum number of distinct recovery
 * points when rules select overlapping snapshot sets.
 *
 * No restic command is invoked, no data is pruned, no snapshots or repositories
 * are accessed, and no claims are made about backup integrity or recoverability.
 */
export const RESTIC_RETENTION_COVERAGE_UNION_VERSION = '1.0.0';

const ITEM_LIMIT = 1_000;
const SNAPSHOT_LIMIT = 10_000;
const SOURCE_LIMIT = 10_000;

export type ResticRetentionUnionRulePeriod =
  'last' | 'hourly' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'custom';

export type ResticRetentionUnionGroupingStatus = 'resolved' | 'unresolved';

export interface ResticRetentionUnionSource {
  readonly file: string;
  readonly line: number;
}

export interface ResticRetentionUnionSnapshot {
  readonly snapshotId: string;
  /** Optional caller-supplied ISO-8601 timestamp; never used for deduplication. */
  readonly timestamp?: string;
}

export interface ResticRetentionUnionRequirement {
  readonly repository: string;
  readonly hostId: string;
  readonly groupId: string;
  /** Minimum distinct retained snapshot count (safe integer >= 1). */
  readonly minimumDistinctCount: number;
}

export interface ResticRetentionUnionRuleSelection {
  readonly repository: string;
  readonly hostId: string;
  readonly groupId: string;
  readonly ruleId: string;
  readonly period?: ResticRetentionUnionRulePeriod;
  readonly selectionComplete: boolean;
  readonly groupingStatus: ResticRetentionUnionGroupingStatus;
  readonly snapshots: readonly ResticRetentionUnionSnapshot[];
  readonly source: ResticRetentionUnionSource;
}

export interface ResticRetentionUnionRevision {
  readonly inventoryComplete: boolean;
  readonly selections: readonly ResticRetentionUnionRuleSelection[];
}

export interface ResticRetentionCoverageUnionInput {
  readonly requirements: readonly ResticRetentionUnionRequirement[];
  readonly before: ResticRetentionUnionRevision;
  readonly after: ResticRetentionUnionRevision;
}

export interface ResticRetentionUnionRuleContribution {
  readonly ruleId: string;
  readonly period?: ResticRetentionUnionRulePeriod;
  readonly snapshotIds: readonly string[];
  readonly distinctCount: number;
  readonly sources: readonly ResticRetentionUnionSource[];
}

export interface ResticRetentionUnionRevisionSummary {
  readonly unionSnapshotIds: readonly string[];
  readonly sharedSnapshotIds: readonly string[];
  readonly distinctCount: number;
  readonly summedRuleCount: number;
  readonly overlapCount: number;
  readonly meetsObjective: boolean;
  readonly deficit: number;
  readonly ruleContributions: readonly ResticRetentionUnionRuleContribution[];
  readonly sources: readonly ResticRetentionUnionSource[];
}

export type ResticRetentionUnionStatus =
  | 'met'
  | 'recovered'
  | 'newly-unmet'
  | 'worsened-deficit'
  | 'unchanged-deficit'
  | 'improved-deficit'
  | 'unknown';

export type ResticRetentionUnionUncertaintyReason =
  | 'conflicting-after-rule-period'
  | 'conflicting-before-rule-period'
  | 'incomplete-after-inventory'
  | 'incomplete-after-selection'
  | 'incomplete-before-inventory'
  | 'incomplete-before-selection'
  | 'missing-requirement'
  | 'unresolved-after-grouping'
  | 'unresolved-before-grouping';

export interface ResticRetentionUnionAssessment {
  readonly repository: string;
  readonly hostId: string;
  readonly groupId: string;
  readonly status: ResticRetentionUnionStatus;
  readonly minimumDistinctCount?: number;
  readonly summedRuleCountUnchanged?: boolean;
  readonly before?: ResticRetentionUnionRevisionSummary;
  readonly after?: ResticRetentionUnionRevisionSummary;
  readonly uncertaintyReasons: readonly ResticRetentionUnionUncertaintyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export type ResticRetentionUnionFindingKind = 'newly-unmet' | 'worsened-deficit' | 'unknown';

export interface ResticRetentionUnionFinding {
  readonly kind: ResticRetentionUnionFindingKind;
  readonly repository: string;
  readonly hostId: string;
  readonly groupId: string;
  readonly minimumDistinctCount?: number;
  readonly beforeDistinctCount?: number;
  readonly afterDistinctCount?: number;
  readonly beforeSummedRuleCount?: number;
  readonly afterSummedRuleCount?: number;
  readonly beforeDeficit?: number;
  readonly afterDeficit?: number;
  readonly summedRuleCountUnchanged?: boolean;
  readonly uncertaintyReasons: readonly ResticRetentionUnionUncertaintyReason[];
  readonly sources: readonly ResticRetentionUnionSource[];
  readonly summary: string;
  readonly evidenceLevel: 'model_inferred';
}

export interface ResticRetentionCoverageUnionReport {
  readonly checkerVersion: typeof RESTIC_RETENTION_COVERAGE_UNION_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly assessments: readonly ResticRetentionUnionAssessment[];
  readonly findings: readonly ResticRetentionUnionFinding[];
  readonly limitations: readonly string[];
}

const LIMITATIONS: readonly string[] = Object.freeze([
  'Only caller-resolved rule memberships and stable snapshot IDs are evaluated; no restic command is invoked, no data is pruned, and no repository is accessed.',
  'Grouping uses the caller-supplied (repository, hostId, groupId) identity; timestamps are never used to merge or deduplicate snapshots across groups or IDs.',
  'Overlapping rule selections are counted once in each group union; summed rule counts are diagnostic only and do not establish distinct recovery points.',
  'Meeting a distinct snapshot count does not assert backup execution, snapshot integrity, recoverability, or restore success.',
  'All outputs are model_inferred configuration observations only.',
]);

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:@+-]{0,127}$/;
const SOURCE_FILE_PATTERN = /^[A-Za-z0-9_./-]{1,256}$/;
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function fail(): never {
  throw new Error('invalid normalized input');
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    if (!(i in value)) return false;
  }
  return true;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER_PATTERN.test(value);
}

function isPeriod(value: unknown): value is ResticRetentionUnionRulePeriod {
  return (
    value === 'last' ||
    value === 'hourly' ||
    value === 'daily' ||
    value === 'weekly' ||
    value === 'monthly' ||
    value === 'yearly' ||
    value === 'custom'
  );
}

function isGroupingStatus(value: unknown): value is ResticRetentionUnionGroupingStatus {
  return value === 'resolved' || value === 'unresolved';
}

function isSource(value: unknown): value is ResticRetentionUnionSource {
  return (
    isRecord(value) &&
    typeof value.file === 'string' &&
    SOURCE_FILE_PATTERN.test(value.file) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) >= 1
  );
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && ISO_TIMESTAMP_PATTERN.test(value);
}

function scopeKey(repository: string, hostId: string, groupId: string): string {
  return JSON.stringify([repository, hostId, groupId]);
}

function sourceKey(source: ResticRetentionUnionSource): string {
  return JSON.stringify([source.file, source.line]);
}

function sortUniqueSources(
  sources: readonly ResticRetentionUnionSource[],
): ResticRetentionUnionSource[] {
  const seen = new Map<string, ResticRetentionUnionSource>();
  for (const source of sources) {
    const key = sourceKey(source);
    if (!seen.has(key)) seen.set(key, { file: source.file, line: source.line });
  }
  return [...seen.values()].sort((a, b) => compareText(a.file, b.file) || a.line - b.line);
}

interface NormalizedSelection {
  readonly repository: string;
  readonly hostId: string;
  readonly groupId: string;
  readonly ruleId: string;
  readonly period?: ResticRetentionUnionRulePeriod;
  readonly selectionComplete: boolean;
  readonly groupingStatus: ResticRetentionUnionGroupingStatus;
  readonly snapshotIds: readonly string[];
  readonly source: ResticRetentionUnionSource;
}

interface NormalizedRevision {
  readonly inventoryComplete: boolean;
  readonly byScope: Map<string, NormalizedSelection[]>;
}

function normalizeRevision(
  revision: unknown,
  sourceCounter: { count: number },
): NormalizedRevision {
  if (
    !isRecord(revision) ||
    typeof revision.inventoryComplete !== 'boolean' ||
    !isDenseArray(revision.selections) ||
    revision.selections.length > ITEM_LIMIT
  ) {
    fail();
  }

  let snapshotCount = 0;
  const byScope = new Map<string, NormalizedSelection[]>();

  for (const item of revision.selections) {
    if (
      !isRecord(item) ||
      !isIdentifier(item.repository) ||
      !isIdentifier(item.hostId) ||
      !isIdentifier(item.groupId) ||
      !isIdentifier(item.ruleId) ||
      typeof item.selectionComplete !== 'boolean' ||
      !isGroupingStatus(item.groupingStatus) ||
      !isDenseArray(item.snapshots) ||
      !isSource(item.source)
    ) {
      fail();
    }
    if (item.period !== undefined && !isPeriod(item.period)) fail();

    sourceCounter.count += 1;
    if (sourceCounter.count > SOURCE_LIMIT) fail();

    const snapshotIds = new Set<string>();
    for (const snapshot of item.snapshots) {
      snapshotCount += 1;
      if (snapshotCount > SNAPSHOT_LIMIT) fail();
      if (!isRecord(snapshot) || !isIdentifier(snapshot.snapshotId)) fail();
      if (snapshot.timestamp !== undefined && !isTimestamp(snapshot.timestamp)) fail();
      snapshotIds.add(snapshot.snapshotId);
    }

    const normalized: NormalizedSelection = {
      repository: item.repository,
      hostId: item.hostId,
      groupId: item.groupId,
      ruleId: item.ruleId,
      ...(item.period === undefined ? {} : { period: item.period }),
      selectionComplete: item.selectionComplete,
      groupingStatus: item.groupingStatus,
      snapshotIds: [...snapshotIds].sort(compareText),
      source: { file: item.source.file, line: item.source.line },
    };

    const key = scopeKey(item.repository, item.hostId, item.groupId);
    const bucket = byScope.get(key);
    if (bucket) bucket.push(normalized);
    else byScope.set(key, [normalized]);
  }

  return { inventoryComplete: revision.inventoryComplete, byScope };
}

interface AggregatedScope {
  readonly summary?: ResticRetentionUnionRevisionSummary;
  readonly hasIncompleteSelection: boolean;
  readonly hasUnresolvedGrouping: boolean;
  readonly hasConflictingRulePeriod: boolean;
  readonly sources: readonly ResticRetentionUnionSource[];
}

function aggregateScope(
  entries: readonly NormalizedSelection[],
  minimumDistinctCount: number | undefined,
): AggregatedScope {
  const byRule = new Map<
    string,
    {
      periods: Set<ResticRetentionUnionRulePeriod>;
      hasPeriodless: boolean;
      snapshotIds: Set<string>;
      sources: ResticRetentionUnionSource[];
    }
  >();

  let hasIncompleteSelection = false;
  let hasUnresolvedGrouping = false;
  const allSources: ResticRetentionUnionSource[] = [];

  for (const entry of entries) {
    if (!entry.selectionComplete) hasIncompleteSelection = true;
    if (entry.groupingStatus === 'unresolved') hasUnresolvedGrouping = true;
    allSources.push(entry.source);

    let rule = byRule.get(entry.ruleId);
    if (!rule) {
      rule = {
        periods: new Set(),
        hasPeriodless: false,
        snapshotIds: new Set(),
        sources: [],
      };
      byRule.set(entry.ruleId, rule);
    }

    if (entry.period === undefined) rule.hasPeriodless = true;
    else rule.periods.add(entry.period);

    for (const snapshotId of entry.snapshotIds) {
      rule.snapshotIds.add(snapshotId);
    }
    rule.sources.push(entry.source);
  }

  let hasConflictingRulePeriod = false;
  const ruleContributions: ResticRetentionUnionRuleContribution[] = [];
  const snapshotRuleCounts = new Map<string, number>();
  let summedRuleCount = 0;

  for (const ruleId of [...byRule.keys()].sort(compareText)) {
    const rule = byRule.get(ruleId)!;
    if (rule.periods.size > 1 || (rule.periods.size === 1 && rule.hasPeriodless)) {
      hasConflictingRulePeriod = true;
    }
    const snapshotIds = [...rule.snapshotIds].sort(compareText);
    for (const snapshotId of snapshotIds) {
      snapshotRuleCounts.set(snapshotId, (snapshotRuleCounts.get(snapshotId) ?? 0) + 1);
    }
    summedRuleCount += snapshotIds.length;
    const agreedPeriod =
      rule.periods.size === 1 && !rule.hasPeriodless ? [...rule.periods][0] : undefined;

    ruleContributions.push({
      ruleId,
      ...(agreedPeriod === undefined ? {} : { period: agreedPeriod }),
      snapshotIds,
      distinctCount: snapshotIds.length,
      sources: sortUniqueSources(rule.sources),
    });
  }

  const sources = sortUniqueSources(allSources);
  if (minimumDistinctCount === undefined) {
    return {
      hasIncompleteSelection,
      hasUnresolvedGrouping,
      hasConflictingRulePeriod,
      sources,
    };
  }

  const unionSnapshotIds = [...snapshotRuleCounts.keys()].sort(compareText);
  const sharedSnapshotIds = unionSnapshotIds.filter((id) => (snapshotRuleCounts.get(id) ?? 0) >= 2);
  const distinctCount = unionSnapshotIds.length;
  const overlapCount = summedRuleCount - distinctCount;
  const deficit = Math.max(0, minimumDistinctCount - distinctCount);

  return {
    summary: {
      unionSnapshotIds,
      sharedSnapshotIds,
      distinctCount,
      summedRuleCount,
      overlapCount,
      meetsObjective: distinctCount >= minimumDistinctCount,
      deficit,
      ruleContributions,
      sources,
    },
    hasIncompleteSelection,
    hasUnresolvedGrouping,
    hasConflictingRulePeriod,
    sources,
  };
}

function buildFindingSummary(assessment: ResticRetentionUnionAssessment): string {
  const scope = `repository ${assessment.repository}, host ${assessment.hostId}, group ${assessment.groupId}`;
  if (assessment.status === 'newly-unmet' && assessment.before && assessment.after) {
    const sumNote = assessment.summedRuleCountUnchanged
      ? ` while summed rule counts remained unchanged at ${assessment.after.summedRuleCount}`
      : '';
    return `Distinct retained snapshots fell from ${assessment.before.distinctCount} to ${assessment.after.distinctCount} (below minimum ${assessment.minimumDistinctCount})${sumNote} for ${scope}.`;
  }
  if (assessment.status === 'worsened-deficit' && assessment.before && assessment.after) {
    const sumNote = assessment.summedRuleCountUnchanged
      ? ` while summed rule counts remained unchanged at ${assessment.after.summedRuleCount}`
      : '';
    return `Distinct retained snapshot deficit worsened from ${assessment.before.deficit} to ${assessment.after.deficit} (distinct count ${assessment.before.distinctCount} to ${assessment.after.distinctCount}, minimum ${assessment.minimumDistinctCount})${sumNote} for ${scope}.`;
  }
  return `Distinct retention coverage union for ${scope} is unknown (${assessment.uncertaintyReasons.join(', ')}).`;
}

/**
 * Compares unions of caller-resolved restic snapshot IDs across `before` and `after`
 * revisions within each `(repository, hostId, groupId)` scope.
 */
export function reviewResticRetentionCoverageUnion(
  input: ResticRetentionCoverageUnionInput,
): ResticRetentionCoverageUnionReport {
  if (!isRecord(input) || !isDenseArray(input.requirements)) fail();
  if (input.requirements.length > ITEM_LIMIT) fail();

  const requirements = new Map<string, ResticRetentionUnionRequirement>();
  for (const item of input.requirements) {
    if (
      !isRecord(item) ||
      !isIdentifier(item.repository) ||
      !isIdentifier(item.hostId) ||
      !isIdentifier(item.groupId) ||
      !Number.isSafeInteger(item.minimumDistinctCount) ||
      (item.minimumDistinctCount as number) < 1
    ) {
      fail();
    }
    const key = scopeKey(item.repository, item.hostId, item.groupId);
    if (requirements.has(key)) fail();
    requirements.set(key, {
      repository: item.repository,
      hostId: item.hostId,
      groupId: item.groupId,
      minimumDistinctCount: item.minimumDistinctCount as number,
    });
  }

  const sourceCounter = { count: 0 };
  const beforeRev = normalizeRevision(input.before, sourceCounter);
  const afterRev = normalizeRevision(input.after, sourceCounter);

  const allKeys = new Set([
    ...requirements.keys(),
    ...beforeRev.byScope.keys(),
    ...afterRev.byScope.keys(),
  ]);

  const sortedScopes = [...allKeys]
    .map((key) => {
      const requirement = requirements.get(key);
      const beforeEntries = beforeRev.byScope.get(key) ?? [];
      const afterEntries = afterRev.byScope.get(key) ?? [];
      const base = requirement ?? beforeEntries[0] ?? afterEntries[0]!;
      return {
        key,
        repository: base.repository,
        hostId: base.hostId,
        groupId: base.groupId,
        requirement,
        beforeEntries,
        afterEntries,
      };
    })
    .sort(
      (a, b) =>
        compareText(a.repository, b.repository) ||
        compareText(a.hostId, b.hostId) ||
        compareText(a.groupId, b.groupId),
    );

  const assessments: ResticRetentionUnionAssessment[] = [];
  const findings: ResticRetentionUnionFinding[] = [];

  for (const scope of sortedScopes) {
    const reasons = new Set<ResticRetentionUnionUncertaintyReason>();
    const minimumDistinctCount = scope.requirement?.minimumDistinctCount;

    if (!scope.requirement) reasons.add('missing-requirement');
    if (!beforeRev.inventoryComplete) reasons.add('incomplete-before-inventory');
    if (!afterRev.inventoryComplete) reasons.add('incomplete-after-inventory');

    const beforeAgg = aggregateScope(scope.beforeEntries, minimumDistinctCount);
    const afterAgg = aggregateScope(scope.afterEntries, minimumDistinctCount);

    if (beforeAgg.hasIncompleteSelection) reasons.add('incomplete-before-selection');
    if (afterAgg.hasIncompleteSelection) reasons.add('incomplete-after-selection');
    if (beforeAgg.hasUnresolvedGrouping) reasons.add('unresolved-before-grouping');
    if (afterAgg.hasUnresolvedGrouping) reasons.add('unresolved-after-grouping');
    if (beforeAgg.hasConflictingRulePeriod) reasons.add('conflicting-before-rule-period');
    if (afterAgg.hasConflictingRulePeriod) reasons.add('conflicting-after-rule-period');

    const uncertaintyReasons = [...reasons].sort(compareText);
    const summedRuleCountUnchanged =
      beforeAgg.summary !== undefined && afterAgg.summary !== undefined
        ? beforeAgg.summary.summedRuleCount === afterAgg.summary.summedRuleCount
        : undefined;

    let status: ResticRetentionUnionStatus;
    if (
      uncertaintyReasons.length > 0 ||
      beforeAgg.summary === undefined ||
      afterAgg.summary === undefined
    ) {
      status = 'unknown';
    } else if (beforeAgg.summary.meetsObjective && afterAgg.summary.meetsObjective) {
      status = 'met';
    } else if (!beforeAgg.summary.meetsObjective && afterAgg.summary.meetsObjective) {
      status = 'recovered';
    } else if (beforeAgg.summary.meetsObjective && !afterAgg.summary.meetsObjective) {
      status = 'newly-unmet';
    } else if (afterAgg.summary.deficit > beforeAgg.summary.deficit) {
      status = 'worsened-deficit';
    } else if (afterAgg.summary.deficit < beforeAgg.summary.deficit) {
      status = 'improved-deficit';
    } else {
      status = 'unchanged-deficit';
    }

    const assessment: ResticRetentionUnionAssessment = {
      repository: scope.repository,
      hostId: scope.hostId,
      groupId: scope.groupId,
      status,
      ...(minimumDistinctCount === undefined ? {} : { minimumDistinctCount }),
      ...(summedRuleCountUnchanged === undefined ? {} : { summedRuleCountUnchanged }),
      ...(beforeAgg.summary === undefined ? {} : { before: beforeAgg.summary }),
      ...(afterAgg.summary === undefined ? {} : { after: afterAgg.summary }),
      uncertaintyReasons,
      evidenceLevel: 'model_inferred',
    };
    assessments.push(assessment);

    if (status === 'newly-unmet' || status === 'worsened-deficit' || status === 'unknown') {
      findings.push({
        kind: status,
        repository: scope.repository,
        hostId: scope.hostId,
        groupId: scope.groupId,
        ...(minimumDistinctCount === undefined ? {} : { minimumDistinctCount }),
        ...(beforeAgg.summary === undefined
          ? {}
          : {
              beforeDistinctCount: beforeAgg.summary.distinctCount,
              beforeSummedRuleCount: beforeAgg.summary.summedRuleCount,
              beforeDeficit: beforeAgg.summary.deficit,
            }),
        ...(afterAgg.summary === undefined
          ? {}
          : {
              afterDistinctCount: afterAgg.summary.distinctCount,
              afterSummedRuleCount: afterAgg.summary.summedRuleCount,
              afterDeficit: afterAgg.summary.deficit,
            }),
        ...(summedRuleCountUnchanged === undefined ? {} : { summedRuleCountUnchanged }),
        uncertaintyReasons: [...uncertaintyReasons],
        sources: sortUniqueSources([...beforeAgg.sources, ...afterAgg.sources]),
        summary: buildFindingSummary(assessment),
        evidenceLevel: 'model_inferred',
      });
    }
  }

  return {
    checkerVersion: RESTIC_RETENTION_COVERAGE_UNION_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    assessments,
    findings,
    limitations: [...LIMITATIONS],
  };
}
