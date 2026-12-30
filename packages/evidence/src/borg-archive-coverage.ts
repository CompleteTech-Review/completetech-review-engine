/** Offline comparison of normalized Borg retention jobs with required archive series. */
export const BORG_ARCHIVE_COVERAGE_VERSION = '1.0.0';

const ITEM_LIMIT = 1000;
const SOURCE_LIMIT = 10000;

export type BorgRetentionInterval = 'hour' | 'day' | 'week' | 'month' | 'year';
export type BorgArchiveSelectorKind = 'exact' | 'pattern' | 'unknown';

export interface BorgArchiveSource {
  readonly file: string;
  readonly line: number;
}

export interface RequiredBorgArchiveSeries {
  readonly repository: string;
  readonly series: string;
  readonly archiveSelector: string;
  readonly interval: BorgRetentionInterval;
  readonly minimumRetainedCount: number;
}

export interface NormalizedBorgRetentionJob {
  readonly repository: string;
  readonly series: string;
  readonly archiveSelector: string;
  readonly selectorKind: BorgArchiveSelectorKind;
  readonly interval: BorgRetentionInterval;
  readonly retainedCount: number;
  readonly source: BorgArchiveSource;
}

export interface BorgArchiveCoverageInput {
  readonly inventoryComplete: boolean;
  readonly requiredSeries: readonly RequiredBorgArchiveSeries[];
  readonly jobs: readonly NormalizedBorgRetentionJob[];
}

export type BorgArchiveCoverageStatus = 'covered' | 'insufficient' | 'absent' | 'unknown';
export type BorgArchiveCoverageUncertaintyReason =
  | 'incomplete-inventory'
  | 'missing-matching-job'
  | 'unsupported-selector'
  | 'unknown-retained-count'
  | 'conflicting-job-observations'
  | 'unrequired-job-scope';

export interface BorgArchiveCoverageAssessment {
  readonly repository: string;
  readonly series: string;
  readonly archiveSelector: string;
  readonly interval: BorgRetentionInterval;
  readonly status: BorgArchiveCoverageStatus;
  readonly declaredRetainedCount?: number;
  readonly minimumRetainedCount?: number;
  readonly sources: readonly BorgArchiveSource[];
  readonly uncertaintyReasons: readonly BorgArchiveCoverageUncertaintyReason[];
  readonly evidenceLevel: 'model_inferred';
}

export interface BorgArchiveCoverageReport {
  readonly checkerVersion: typeof BORG_ARCHIVE_COVERAGE_VERSION;
  readonly agentId: 'recovery-guard';
  readonly evidenceLevel: 'model_inferred';
  readonly inventoryComplete: boolean;
  readonly assessments: readonly BorgArchiveCoverageAssessment[];
  readonly limitations: readonly string[];
}

const LIMITATIONS = Object.freeze([
  'Borg retention declarations do not demonstrate archive existence, backup success, or recoverability.',
  'Required series and minimum retained counts are independently supplied; no retention defaults are inferred.',
  'No storage is contacted, no pruning is run, and no recovery test is performed.',
  'All outputs are model_inferred configuration observations only.',
]);

function fail(): never {
  throw new Error('invalid normalized input');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) if (!(i in value)) return false;
  return true;
}

function isName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:@+-]{0,255}$/.test(value);
}

function isSelector(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:@+*?{}!,+-]{0,255}$/.test(value);
}

function isInterval(value: unknown): value is BorgRetentionInterval {
  return (
    value === 'hour' || value === 'day' || value === 'week' || value === 'month' || value === 'year'
  );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function key(
  repository: string,
  series: string,
  selector: string,
  interval: BorgRetentionInterval,
): string {
  return JSON.stringify([repository, series, selector, interval]);
}

interface Job {
  readonly repository: string;
  readonly series: string;
  readonly archiveSelector: string;
  readonly selectorKind: BorgArchiveSelectorKind;
  readonly interval: BorgRetentionInterval;
  readonly retainedCount: number | undefined;
  readonly source: BorgArchiveSource;
}

/** Compare normalized Borg observations against explicit, repository-scoped requirements. */
export function reviewBorgArchiveCoverage(
  input: BorgArchiveCoverageInput,
): BorgArchiveCoverageReport {
  if (!isRecord(input) || typeof input.inventoryComplete !== 'boolean') fail();
  if (!isDenseArray(input.requiredSeries) || !isDenseArray(input.jobs)) fail();
  if (input.requiredSeries.length > ITEM_LIMIT || input.jobs.length > ITEM_LIMIT) fail();

  const requirements = new Map<string, RequiredBorgArchiveSeries>();
  for (const item of input.requiredSeries) {
    if (
      !isRecord(item) ||
      !isName(item.repository) ||
      !isName(item.series) ||
      !isSelector(item.archiveSelector) ||
      !isInterval(item.interval) ||
      !Number.isSafeInteger(item.minimumRetainedCount) ||
      (item.minimumRetainedCount as number) < 1
    )
      fail();
    const itemKey = key(item.repository, item.series, item.archiveSelector, item.interval);
    if (requirements.has(itemKey)) fail();
    requirements.set(itemKey, item as unknown as RequiredBorgArchiveSeries);
  }

  let sourceCount = 0;
  const jobs = new Map<string, Job[]>();
  for (const item of input.jobs) {
    if (
      !isRecord(item) ||
      !isName(item.repository) ||
      !isName(item.series) ||
      !isSelector(item.archiveSelector) ||
      !isInterval(item.interval) ||
      (item.selectorKind !== 'exact' &&
        item.selectorKind !== 'pattern' &&
        item.selectorKind !== 'unknown')
    )
      fail();
    if (
      !isRecord(item.source) ||
      typeof item.source.file !== 'string' ||
      !/^[A-Za-z0-9_./-]{1,256}$/.test(item.source.file) ||
      !Number.isSafeInteger(item.source.line) ||
      (item.source.line as number) < 1
    )
      fail();
    sourceCount += 1;
    if (sourceCount > SOURCE_LIMIT) fail();
    const retainedCount =
      Number.isSafeInteger(item.retainedCount) && (item.retainedCount as number) >= 1
        ? (item.retainedCount as number)
        : undefined;
    const normalized: Job = {
      repository: item.repository,
      series: item.series,
      archiveSelector: item.archiveSelector,
      selectorKind: item.selectorKind,
      interval: item.interval,
      retainedCount,
      source: { file: item.source.file, line: item.source.line as number },
    };
    const itemKey = key(item.repository, item.series, item.archiveSelector, item.interval);
    const bucket = jobs.get(itemKey);
    if (bucket) bucket.push(normalized);
    else jobs.set(itemKey, [normalized]);
  }

  const allKeys = new Set([...requirements.keys(), ...jobs.keys()]);
  const assessments = [...allKeys]
    .sort(compareText)
    .map((itemKey): BorgArchiveCoverageAssessment => {
      const requirement = requirements.get(itemKey);
      const entries = jobs.get(itemKey) ?? [];
      const first = requirement ?? entries[0]!;
      const reasons = new Set<BorgArchiveCoverageUncertaintyReason>();
      if (!requirement) reasons.add('unrequired-job-scope');
      if (!input.inventoryComplete) reasons.add('incomplete-inventory');
      if (entries.length === 0) reasons.add('missing-matching-job');
      if (entries.some((entry) => entry.selectorKind !== 'exact'))
        reasons.add('unsupported-selector');
      if (entries.some((entry) => entry.retainedCount === undefined))
        reasons.add('unknown-retained-count');
      const validCounts = new Set(
        entries
          .filter((entry) => entry.retainedCount !== undefined)
          .map((entry) => entry.retainedCount),
      );
      if (validCounts.size > 1) reasons.add('conflicting-job-observations');
      const sources = entries
        .map((entry) => entry.source)
        .sort((a, b) => compareText(a.file, b.file) || a.line - b.line);
      const declared = validCounts.size === 1 ? [...validCounts][0] : undefined;
      const sortedReasons = [...reasons].sort(compareText);
      const status: BorgArchiveCoverageStatus =
        sortedReasons.length > 0 || declared === undefined
          ? 'unknown'
          : declared < (requirement?.minimumRetainedCount ?? Number.POSITIVE_INFINITY)
            ? 'insufficient'
            : 'covered';
      return {
        repository: first.repository,
        series: first.series,
        archiveSelector: first.archiveSelector,
        interval: first.interval,
        status,
        ...(declared === undefined ? {} : { declaredRetainedCount: declared }),
        ...(requirement ? { minimumRetainedCount: requirement.minimumRetainedCount } : {}),
        sources,
        uncertaintyReasons: sortedReasons,
        evidenceLevel: 'model_inferred',
      };
    });

  // A missing required scope is only an absence claim when the caller says the inventory is complete.
  for (const assessment of assessments) {
    if (
      assessment.status === 'unknown' &&
      assessment.uncertaintyReasons.includes('missing-matching-job') &&
      input.inventoryComplete
    ) {
      const index = assessments.indexOf(assessment);
      assessments[index] = { ...assessment, status: 'absent', uncertaintyReasons: [] };
    }
  }

  return {
    checkerVersion: BORG_ARCHIVE_COVERAGE_VERSION,
    agentId: 'recovery-guard',
    evidenceLevel: 'model_inferred',
    inventoryComplete: input.inventoryComplete,
    assessments,
    limitations: [...LIMITATIONS],
  };
}
