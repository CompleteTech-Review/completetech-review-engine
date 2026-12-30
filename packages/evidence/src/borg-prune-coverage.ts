/**
 * Offline RecoveryGuard assessment of whether changes to Borg prune selection leave
 * a declared backup series outside the retention policy.
 *
 * No Borg command is executed, no shell commands are parsed, no retention period is
 * prescribed, and no claim is made about backup execution or restore success.
 */
export const BORG_PRUNE_COVERAGE_VERSION = '1.0.0';

const SERIES_LIMIT = 1000;
const RULE_LIMIT = 1000;
const MEMBERSHIP_LIMIT = 10000;
const SOURCE_LIMIT = 10000;

export interface BorgPruneSource {
  readonly file: string;
  readonly line: number;
}

export interface BorgArchiveSeries {
  /** Stable caller-assigned identifier used to track the series across revisions. */
  readonly seriesId: string;
  /** Normalized Borg repository identifier. */
  readonly repository: string;
  /** Normalized archive name or prefix declared for the backup series. */
  readonly archiveName: string;
  readonly source: BorgPruneSource;
}

export interface BorgPruneRule {
  /** Stable caller-assigned rule identifier within a revision. */
  readonly ruleId: string;
  /** Normalized Borg repository targeted by the prune rule. */
  readonly repository: string;
  readonly source: BorgPruneSource;
}

export type BorgPruneSelectionStatus = 'included' | 'excluded' | 'unknown';

export interface BorgPruneRuleMembership {
  readonly ruleId: string;
  readonly seriesId: string;
  /** Explicit caller-resolved membership of the series in the rule's selection. */
  readonly selection: BorgPruneSelectionStatus;
  readonly source?: BorgPruneSource;
}

export interface BorgPruneRevision {
  readonly inventoryComplete: boolean;
  readonly selectionComplete: boolean;
  readonly series: readonly BorgArchiveSeries[];
  readonly rules: readonly BorgPruneRule[];
  readonly memberships: readonly BorgPruneRuleMembership[];
}

export interface BorgPruneCoverageInput {
  readonly base: BorgPruneRevision;
  readonly head: BorgPruneRevision;
}

export type BorgSeriesRevisionStatus = 'covered' | 'uncovered' | 'absent' | 'unknown';

export type BorgPruneChangeKind =
  | 'final-rule-lost'
  | 'series-removed'
  | 'series-added'
  | 'rule-reduced'
  | 'covered'
  | 'uncovered'
  | 'unknown';

export type BorgPruneSelectionIssueReason =
  | 'unknown-selection'
  | 'missing-selection-metadata'
  | 'conflicting-selection'
  | 'cross-repository-membership';

export type BorgPruneInventoryGapReason = 'incomplete-base-inventory' | 'incomplete-head-inventory';

export type BorgPruneUncertaintyReason =
  | BorgPruneSelectionIssueReason
  | BorgPruneInventoryGapReason
  | 'incomplete-base-selection'
  | 'incomplete-head-selection';

export interface BorgPruneSelectionIssue {
  readonly revision: 'base' | 'head';
  readonly ruleId: string;
  readonly seriesId: string;
  readonly reason: BorgPruneSelectionIssueReason;
}

export interface BorgPruneInventoryGap {
  readonly revision: 'base' | 'head';
  readonly reason: BorgPruneInventoryGapReason;
  readonly seriesId?: string;
}

export interface BorgPruneSeriesAssessment {
  readonly seriesId: string;
  readonly change: BorgPruneChangeKind;
  readonly baseStatus: BorgSeriesRevisionStatus;
  readonly headStatus: BorgSeriesRevisionStatus;
  readonly moved: boolean;
  readonly repositoryChanged: boolean;
  readonly archiveNameChanged: boolean;
  readonly baseRepository?: string;
  readonly headRepository?: string;
  readonly baseArchiveName?: string;
  readonly headArchiveName?: string;
  readonly baseCoveringRuleIds: readonly string[];
  readonly headCoveringRuleIds: readonly string[];
  readonly lostRuleIds: readonly string[];
  readonly addedRuleIds: readonly string[];
  readonly headExcludedRuleIds: readonly string[];
  readonly headUnknownRuleIds: readonly string[];
  readonly uncertaintyReasons: readonly BorgPruneUncertaintyReason[];
  readonly sources: readonly BorgPruneSource[];
  readonly evidenceLevel: 'model_inferred';
}

export interface BorgPruneCoverageReport {
  readonly checkerVersion: typeof BORG_PRUNE_COVERAGE_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly baseInventoryComplete: boolean;
  readonly headInventoryComplete: boolean;
  readonly baseSelectionComplete: boolean;
  readonly headSelectionComplete: boolean;
  readonly assessments: readonly BorgPruneSeriesAssessment[];
  readonly finalRuleLosses: readonly BorgPruneSeriesAssessment[];
  readonly removedSeries: readonly BorgPruneSeriesAssessment[];
  readonly uncertainSeries: readonly BorgPruneSeriesAssessment[];
  readonly unknownSelections: readonly BorgPruneSelectionIssue[];
  readonly inventoryGaps: readonly BorgPruneInventoryGap[];
  readonly limitations: readonly string[];
}

const LIMITATIONS: readonly string[] = Object.freeze([
  'This assessment evaluates caller-resolved Borg prune rule selection metadata only; it does not demonstrate archive existence, backup execution, or recoverability.',
  'No Borg command is executed, no shell commands are parsed, and no retention period or policy default is prescribed.',
  'Loss of a final applicable retention rule is reported separately from removal of a declared backup series.',
  'Unknown selection metadata and incomplete archive inventories are reported separately and never silently treated as uncovered or removed.',
  'All outputs are model_inferred configuration observations only.',
]);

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
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:@+-]{0,255}$/.test(value);
}

function isSource(value: unknown): value is BorgPruneSource {
  return (
    isRecord(value) &&
    typeof value.file === 'string' &&
    /^[A-Za-z0-9_./-]{1,256}$/.test(value.file) &&
    Number.isSafeInteger(value.line) &&
    (value.line as number) >= 1
  );
}

function isSelectionStatus(value: unknown): value is BorgPruneSelectionStatus {
  return value === 'included' || value === 'excluded' || value === 'unknown';
}

function pairKey(ruleId: string, seriesId: string): string {
  return JSON.stringify([ruleId, seriesId]);
}

function sortSources(sources: readonly BorgPruneSource[]): readonly BorgPruneSource[] {
  const seen = new Map<string, BorgPruneSource>();
  for (const source of sources) {
    const key = `${source.file}\0${source.line}`;
    if (!seen.has(key)) seen.set(key, { file: source.file, line: source.line });
  }
  return [...seen.values()].sort((a, b) => compareText(a.file, b.file) || a.line - b.line);
}

interface NormalizedRevision {
  readonly inventoryComplete: boolean;
  readonly selectionComplete: boolean;
  readonly series: Map<string, BorgArchiveSeries>;
  readonly rules: Map<string, BorgPruneRule>;
  readonly membershipsByPair: Map<string, BorgPruneRuleMembership[]>;
  readonly membershipsBySeries: Map<string, BorgPruneRuleMembership[]>;
}

function normalizeRevision(raw: unknown): NormalizedRevision {
  if (
    !isRecord(raw) ||
    typeof raw.inventoryComplete !== 'boolean' ||
    typeof raw.selectionComplete !== 'boolean' ||
    !isDenseArray(raw.series) ||
    !isDenseArray(raw.rules) ||
    !isDenseArray(raw.memberships)
  ) {
    fail();
  }
  if (
    raw.series.length > SERIES_LIMIT ||
    raw.rules.length > RULE_LIMIT ||
    raw.memberships.length > MEMBERSHIP_LIMIT
  ) {
    fail();
  }

  let sourceCount = 0;
  const countSource = (source: BorgPruneSource) => {
    sourceCount += 1;
    if (sourceCount > SOURCE_LIMIT) fail();
    return { file: source.file, line: source.line };
  };

  const series = new Map<string, BorgArchiveSeries>();
  for (const item of raw.series) {
    if (
      !isRecord(item) ||
      !isIdentifier(item.seriesId) ||
      !isIdentifier(item.repository) ||
      !isIdentifier(item.archiveName) ||
      !isSource(item.source)
    ) {
      fail();
    }
    if (series.has(item.seriesId)) fail();
    series.set(item.seriesId, {
      seriesId: item.seriesId,
      repository: item.repository,
      archiveName: item.archiveName,
      source: countSource(item.source),
    });
  }

  const rules = new Map<string, BorgPruneRule>();
  for (const item of raw.rules) {
    if (
      !isRecord(item) ||
      !isIdentifier(item.ruleId) ||
      !isIdentifier(item.repository) ||
      !isSource(item.source)
    ) {
      fail();
    }
    if (rules.has(item.ruleId)) fail();
    rules.set(item.ruleId, {
      ruleId: item.ruleId,
      repository: item.repository,
      source: countSource(item.source),
    });
  }

  const membershipsByPair = new Map<string, BorgPruneRuleMembership[]>();
  const membershipsBySeries = new Map<string, BorgPruneRuleMembership[]>();
  for (const item of raw.memberships) {
    if (
      !isRecord(item) ||
      !isIdentifier(item.ruleId) ||
      !isIdentifier(item.seriesId) ||
      !isSelectionStatus(item.selection) ||
      (item.source !== undefined && !isSource(item.source))
    ) {
      fail();
    }
    if (!rules.has(item.ruleId) || !series.has(item.seriesId)) fail();

    const normalized: BorgPruneRuleMembership =
      item.source === undefined
        ? {
            ruleId: item.ruleId,
            seriesId: item.seriesId,
            selection: item.selection,
          }
        : {
            ruleId: item.ruleId,
            seriesId: item.seriesId,
            selection: item.selection,
            source: countSource(item.source),
          };

    const key = pairKey(item.ruleId, item.seriesId);
    const pairBucket = membershipsByPair.get(key);
    if (pairBucket) pairBucket.push(normalized);
    else membershipsByPair.set(key, [normalized]);

    const seriesBucket = membershipsBySeries.get(item.seriesId);
    if (seriesBucket) seriesBucket.push(normalized);
    else membershipsBySeries.set(item.seriesId, [normalized]);
  }

  return {
    inventoryComplete: raw.inventoryComplete,
    selectionComplete: raw.selectionComplete,
    series,
    rules,
    membershipsByPair,
    membershipsBySeries,
  };
}

interface SeriesEvaluation {
  readonly status: BorgSeriesRevisionStatus;
  readonly coveringRuleIds: readonly string[];
  readonly excludedRuleIds: readonly string[];
  readonly unknownRuleIds: readonly string[];
  readonly uncertaintyReasons: readonly BorgPruneUncertaintyReason[];
  readonly sources: readonly BorgPruneSource[];
}

function evaluateSeriesInRevision(
  revisionName: 'base' | 'head',
  rev: NormalizedRevision,
  entry: BorgArchiveSeries,
  unknownSelections: BorgPruneSelectionIssue[],
): SeriesEvaluation {
  const coveringRuleIds: string[] = [];
  const excludedRuleIds: string[] = [];
  const unknownRuleIds = new Set<string>();
  const uncertaintyReasons = new Set<BorgPruneUncertaintyReason>();
  const sources: BorgPruneSource[] = [entry.source];

  const seriesMemberships = rev.membershipsBySeries.get(entry.seriesId) ?? [];
  for (const membership of seriesMemberships) {
    if (membership.source) sources.push(membership.source);
    const targetRule = rev.rules.get(membership.ruleId)!;
    if (targetRule.repository !== entry.repository) {
      unknownRuleIds.add(targetRule.ruleId);
      uncertaintyReasons.add('cross-repository-membership');
      unknownSelections.push({
        revision: revisionName,
        ruleId: targetRule.ruleId,
        seriesId: entry.seriesId,
        reason: 'cross-repository-membership',
      });
    }
  }

  const sameRepoRules = [...rev.rules.values()]
    .filter((rule) => rule.repository === entry.repository)
    .sort((a, b) => compareText(a.ruleId, b.ruleId));

  for (const rule of sameRepoRules) {
    const entries = rev.membershipsByPair.get(pairKey(rule.ruleId, entry.seriesId)) ?? [];
    if (entries.length === 0) {
      unknownRuleIds.add(rule.ruleId);
      uncertaintyReasons.add('missing-selection-metadata');
      unknownSelections.push({
        revision: revisionName,
        ruleId: rule.ruleId,
        seriesId: entry.seriesId,
        reason: 'missing-selection-metadata',
      });
      continue;
    }

    sources.push(rule.source);
    const selections = new Set(entries.map((item) => item.selection));
    if (selections.size > 1) {
      unknownRuleIds.add(rule.ruleId);
      uncertaintyReasons.add('conflicting-selection');
      unknownSelections.push({
        revision: revisionName,
        ruleId: rule.ruleId,
        seriesId: entry.seriesId,
        reason: 'conflicting-selection',
      });
    } else if (selections.has('unknown')) {
      unknownRuleIds.add(rule.ruleId);
      uncertaintyReasons.add('unknown-selection');
      unknownSelections.push({
        revision: revisionName,
        ruleId: rule.ruleId,
        seriesId: entry.seriesId,
        reason: 'unknown-selection',
      });
    } else if (selections.has('included')) {
      coveringRuleIds.push(rule.ruleId);
    } else {
      excludedRuleIds.push(rule.ruleId);
    }
  }

  if (!rev.selectionComplete) {
    uncertaintyReasons.add(
      revisionName === 'base' ? 'incomplete-base-selection' : 'incomplete-head-selection',
    );
  }

  const status: BorgSeriesRevisionStatus =
    coveringRuleIds.length > 0
      ? 'covered'
      : unknownRuleIds.size > 0 || !rev.selectionComplete
        ? 'unknown'
        : 'uncovered';

  return {
    status,
    coveringRuleIds: coveringRuleIds.sort(compareText),
    excludedRuleIds: excludedRuleIds.sort(compareText),
    unknownRuleIds: [...unknownRuleIds].sort(compareText),
    uncertaintyReasons: [...uncertaintyReasons].sort(compareText),
    sources,
  };
}

/**
 * Compares normalized Borg prune rule selection across two revisions using stable
 * series identifiers and explicit caller-resolved rule membership.
 */
export function reviewBorgPruneCoverage(input: BorgPruneCoverageInput): BorgPruneCoverageReport {
  if (!isRecord(input)) fail();
  const base = normalizeRevision(input.base);
  const head = normalizeRevision(input.head);

  const allSeriesIds = [...new Set([...base.series.keys(), ...head.series.keys()])].sort(
    compareText,
  );
  const unknownSelections: BorgPruneSelectionIssue[] = [];
  const inventoryGaps: BorgPruneInventoryGap[] = [];

  if (!base.inventoryComplete) {
    inventoryGaps.push({ revision: 'base', reason: 'incomplete-base-inventory' });
  }
  if (!head.inventoryComplete) {
    inventoryGaps.push({ revision: 'head', reason: 'incomplete-head-inventory' });
  }

  const assessments: BorgPruneSeriesAssessment[] = allSeriesIds.map((seriesId) => {
    const baseSeries = base.series.get(seriesId);
    const headSeries = head.series.get(seriesId);

    const baseEval: SeriesEvaluation | undefined = baseSeries
      ? evaluateSeriesInRevision('base', base, baseSeries, unknownSelections)
      : undefined;
    const headEval: SeriesEvaluation | undefined = headSeries
      ? evaluateSeriesInRevision('head', head, headSeries, unknownSelections)
      : undefined;

    const uncertaintyReasons = new Set<BorgPruneUncertaintyReason>([
      ...(baseEval?.uncertaintyReasons ?? []),
      ...(headEval?.uncertaintyReasons ?? []),
    ]);
    const sources: BorgPruneSource[] = [...(baseEval?.sources ?? []), ...(headEval?.sources ?? [])];

    const baseStatus: BorgSeriesRevisionStatus =
      baseEval?.status ?? (base.inventoryComplete ? 'absent' : 'unknown');
    const headStatus: BorgSeriesRevisionStatus =
      headEval?.status ?? (head.inventoryComplete ? 'absent' : 'unknown');
    const baseCoveringRuleIds = baseEval?.coveringRuleIds ?? [];
    const headCoveringRuleIds = headEval?.coveringRuleIds ?? [];
    const baseCoveringSet = new Set(baseCoveringRuleIds);
    const headCoveringSet = new Set(headCoveringRuleIds);
    const lostRuleIds = baseCoveringRuleIds.filter((id) => !headCoveringSet.has(id));
    const addedRuleIds = headCoveringRuleIds.filter((id) => !baseCoveringSet.has(id));

    const repositoryChanged =
      baseSeries !== undefined &&
      headSeries !== undefined &&
      baseSeries.repository !== headSeries.repository;
    const archiveNameChanged =
      baseSeries !== undefined &&
      headSeries !== undefined &&
      baseSeries.archiveName !== headSeries.archiveName;
    const moved = repositoryChanged || archiveNameChanged;

    let change: BorgPruneChangeKind;
    if (baseSeries && !headSeries) {
      if (head.inventoryComplete) {
        change = 'series-removed';
      } else {
        change = 'unknown';
        uncertaintyReasons.add('incomplete-head-inventory');
        inventoryGaps.push({
          revision: 'head',
          reason: 'incomplete-head-inventory',
          seriesId,
        });
      }
    } else if (!baseSeries && headSeries) {
      if (base.inventoryComplete) {
        change = 'series-added';
      } else {
        change = 'unknown';
        uncertaintyReasons.add('incomplete-base-inventory');
        inventoryGaps.push({
          revision: 'base',
          reason: 'incomplete-base-inventory',
          seriesId,
        });
      }
    } else if (headStatus === 'unknown') {
      change = 'unknown';
    } else if (baseStatus === 'unknown' && headStatus === 'uncovered') {
      change = 'unknown';
    } else if (baseStatus === 'covered' && headStatus === 'uncovered') {
      change = 'final-rule-lost';
    } else if (baseStatus === 'covered' && headStatus === 'covered') {
      change = lostRuleIds.length > 0 ? 'rule-reduced' : 'covered';
    } else if (headStatus === 'covered') {
      change = 'covered';
    } else {
      change = 'uncovered';
    }

    return {
      seriesId,
      change,
      baseStatus,
      headStatus,
      moved,
      repositoryChanged,
      archiveNameChanged,
      ...(baseSeries ? { baseRepository: baseSeries.repository } : {}),
      ...(headSeries ? { headRepository: headSeries.repository } : {}),
      ...(baseSeries ? { baseArchiveName: baseSeries.archiveName } : {}),
      ...(headSeries ? { headArchiveName: headSeries.archiveName } : {}),
      baseCoveringRuleIds,
      headCoveringRuleIds,
      lostRuleIds,
      addedRuleIds,
      headExcludedRuleIds: headEval?.excludedRuleIds ?? [],
      headUnknownRuleIds: headEval?.unknownRuleIds ?? [],
      uncertaintyReasons: [...uncertaintyReasons].sort(compareText),
      sources: sortSources(sources),
      evidenceLevel: 'model_inferred',
    };
  });

  unknownSelections.sort(
    (a, b) =>
      compareText(a.revision, b.revision) ||
      compareText(a.seriesId, b.seriesId) ||
      compareText(a.ruleId, b.ruleId) ||
      compareText(a.reason, b.reason),
  );
  inventoryGaps.sort(
    (a, b) =>
      compareText(a.revision, b.revision) ||
      compareText(a.reason, b.reason) ||
      compareText(a.seriesId ?? '', b.seriesId ?? ''),
  );

  return {
    checkerVersion: BORG_PRUNE_COVERAGE_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    baseInventoryComplete: base.inventoryComplete,
    headInventoryComplete: head.inventoryComplete,
    baseSelectionComplete: base.selectionComplete,
    headSelectionComplete: head.selectionComplete,
    assessments,
    finalRuleLosses: assessments.filter((item) => item.change === 'final-rule-lost'),
    removedSeries: assessments.filter((item) => item.change === 'series-removed'),
    uncertainSeries: assessments.filter((item) => item.change === 'unknown'),
    unknownSelections,
    inventoryGaps,
    limitations: [...LIMITATIONS],
  };
}
