/** Offline comparison of caller-normalized loop query projections and consumer reads. */
export const LOOP_QUERY_UNUSED_FETCHES_VERSION = '1.0.0';

export interface LoopQuerySelectedColumn {
  /** Stable projected slot, independent of the display alias. */
  readonly columnIdentity: string;
  readonly alias?: string;
  readonly widthBytes?: number | null;
}

export interface LoopQueryConsumer {
  readonly consumerIdentity: string;
  /** False when dynamic access could read more than the listed column identities. */
  readonly complete: boolean;
  readonly reads: readonly string[];
}

interface QuerySiteIdentity {
  readonly functionIdentity: string;
  readonly siteIdentity: string;
  readonly queryIdentity: string;
}

interface ProjectionLocation {
  readonly file: string;
  readonly line: number;
  /** Total projected rows across the loop. */
  readonly projectedRows: number;
}

export interface LoopQueryUnusedFetchesSite extends QuerySiteIdentity, ProjectionLocation {
  readonly functionName: string;
  readonly selectedColumns: readonly LoopQuerySelectedColumn[];
  /** Whether every consumer has been enumerated. */
  readonly consumersComplete: boolean;
  readonly consumers: readonly LoopQueryConsumer[];
}

export interface LoopQueryUnusedFetchesSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryUnusedFetchesSite[];
}

export interface LoopQueryUnusedFetchesInput {
  readonly before: LoopQueryUnusedFetchesSnapshot;
  readonly after: LoopQueryUnusedFetchesSnapshot;
}

export type LoopQueryUnusedFetchesDiagnostic =
  | (QuerySiteIdentity & {
      readonly code: 'newly-unused-columns';
      readonly functionName: string;
      readonly before: ProjectionLocation;
      readonly after: ProjectionLocation;
      readonly newlyUnusedColumns: readonly {
        readonly columnIdentity: string;
        readonly estimatedBytes: number | null;
      }[];
      readonly redundantCells: number;
      readonly estimatedBytes: number | null;
      readonly evidenceLevel: 'model_inferred';
    })
  | (QuerySiteIdentity & {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-consumer-reads';
      readonly evidenceLevel: 'model_inferred';
    })
  | {
      readonly code: 'inconclusive';
      readonly reason: 'incomplete-snapshot';
      readonly evidenceLevel: 'model_inferred';
    };

const SITE_LIMIT = 10_000;
const COLUMN_LIMIT = 1_000;
const CONSUMER_LIMIT = 1_000;
const ENTRY_LIMIT = 100_000;

function validText(value: unknown, limit = 512): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function validFile(value: unknown): value is string {
  return (
    validText(value, 1024) &&
    /^[A-Za-z0-9_@./-]+$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

interface NormalizedSite extends QuerySiteIdentity {
  readonly functionName: string;
  readonly location: ProjectionLocation;
  readonly unused: ReadonlyMap<string, number | null> | null;
}

function unusedColumns(
  site: LoopQueryUnusedFetchesSite,
  countEntries: (count: number) => void,
): ReadonlyMap<string, number | null> | null {
  countEntries(site.selectedColumns.length + site.consumers.length);
  const columns = new Map<string, number | null>();
  for (const column of site.selectedColumns) {
    if (
      !column ||
      typeof column !== 'object' ||
      Array.isArray(column) ||
      !validText(column.columnIdentity) ||
      columns.has(column.columnIdentity) ||
      (column.alias !== undefined && !validText(column.alias, 256)) ||
      (column.widthBytes !== undefined &&
        column.widthBytes !== null &&
        !validCount(column.widthBytes))
    )
      throw new Error('invalid or duplicate selected column');
    columns.set(column.columnIdentity, column.widthBytes ?? null);
  }

  let complete = site.consumersComplete;
  const consumers = new Set<string>();
  const used = new Set<string>();
  for (const consumer of site.consumers) {
    if (
      !consumer ||
      typeof consumer !== 'object' ||
      Array.isArray(consumer) ||
      !validText(consumer.consumerIdentity) ||
      consumers.has(consumer.consumerIdentity) ||
      typeof consumer.complete !== 'boolean' ||
      !Array.isArray(consumer.reads) ||
      consumer.reads.length > columns.size
    )
      throw new Error('invalid or duplicate loop query consumer');
    countEntries(consumer.reads.length);
    consumers.add(consumer.consumerIdentity);
    if (!consumer.complete) complete = false;
    const reads = new Set<string>();
    for (const read of consumer.reads) {
      if (!validText(read) || !columns.has(read) || reads.has(read))
        throw new Error('invalid or duplicate consumer column read');
      reads.add(read);
      used.add(read);
    }
  }
  for (const read of used) columns.delete(read);
  return complete ? columns : null;
}

function normalizeSnapshot(snapshot: LoopQueryUnusedFetchesSnapshot): Map<string, NormalizedSite> {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    typeof snapshot.complete !== 'boolean' ||
    !Array.isArray(snapshot.sites) ||
    snapshot.sites.length > SITE_LIMIT
  )
    throw new Error('invalid or oversized loop query unused fetch inventory');

  const sites = new Map<string, NormalizedSite>();
  const names = new Map<string, string>();
  let entries = 0;
  function countEntries(count: number) {
    entries += count;
    if (entries > ENTRY_LIMIT) throw new Error('oversized loop query inventory');
  }

  for (const site of snapshot.sites) {
    if (
      !site ||
      typeof site !== 'object' ||
      Array.isArray(site) ||
      !validText(site.functionIdentity) ||
      !validText(site.siteIdentity) ||
      !validText(site.queryIdentity) ||
      !validText(site.functionName) ||
      !validFile(site.file) ||
      !Number.isSafeInteger(site.line) ||
      site.line < 1 ||
      !validCount(site.projectedRows) ||
      typeof site.consumersComplete !== 'boolean' ||
      !Array.isArray(site.selectedColumns) ||
      site.selectedColumns.length === 0 ||
      site.selectedColumns.length > COLUMN_LIMIT ||
      !Array.isArray(site.consumers) ||
      site.consumers.length > CONSUMER_LIMIT
    )
      throw new Error('invalid loop query unused fetch site');

    const {
      functionIdentity,
      siteIdentity,
      queryIdentity,
      functionName,
      file,
      line,
      projectedRows,
    } = site;
    const key = `${functionIdentity.length}:${functionIdentity}${siteIdentity}`;
    if (sites.has(key)) throw new Error('duplicate loop query site');
    const priorName = names.get(functionIdentity);
    if (priorName !== undefined && priorName !== functionName)
      throw new Error('contradictory loop query function identity');
    names.set(functionIdentity, functionName);

    sites.set(key, {
      functionIdentity,
      siteIdentity,
      queryIdentity,
      functionName,
      location: { file, line, projectedRows },
      unused: unusedColumns(site, countEntries),
    });
  }
  return sites;
}

function estimate(
  columns: readonly string[],
  widths: ReadonlyMap<string, number | null>,
  rows: number,
) {
  const redundantCells = rows * columns.length;
  if (!validCount(redundantCells)) throw new Error('unsafe redundant cell count');

  let total = 0;
  let complete = true;
  const newlyUnusedColumns = columns.map((columnIdentity) => {
    const width = widths.get(columnIdentity);
    if (width === null || width === undefined) {
      complete = false;
      return { columnIdentity, estimatedBytes: null };
    }
    const estimatedBytes = rows * width;
    total += estimatedBytes;
    if (!validCount(estimatedBytes) || !validCount(total))
      throw new Error('unsafe redundant byte estimate');
    return { columnIdentity, estimatedBytes };
  });
  return { newlyUnusedColumns, redundantCells, estimatedBytes: complete ? total : null };
}

/** The caller resolves aliases, matches loop queries and establishes read coverage. */
export function compareLoopQueryUnusedFetches(input: LoopQueryUnusedFetchesInput): {
  readonly validatorVersion: typeof LOOP_QUERY_UNUSED_FETCHES_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryUnusedFetchesDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query unused fetch input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const validatorVersion = LOOP_QUERY_UNUSED_FETCHES_VERSION;
  const evidenceLevel = 'model_inferred';
  if (!input.before.complete || !input.after.complete) {
    return {
      validatorVersion,
      evidenceLevel,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', reason: 'incomplete-snapshot', evidenceLevel }],
    };
  }

  const diagnostics: LoopQueryUnusedFetchesDiagnostic[] = [];
  for (const key of [...after.keys()].sort()) {
    const previous = before.get(key);
    const current = after.get(key)!;
    if (!previous || previous.queryIdentity !== current.queryIdentity) continue;
    const { functionIdentity, siteIdentity, queryIdentity } = current;
    const identity = { functionIdentity, siteIdentity, queryIdentity };
    const priorUnused = previous.unused;
    if (!priorUnused || !current.unused) {
      diagnostics.push({
        ...identity,
        code: 'inconclusive',
        reason: 'incomplete-consumer-reads',
        evidenceLevel,
      });
      continue;
    }
    if (current.location.projectedRows === 0) continue;
    const added = [...current.unused.keys()].filter((id) => !priorUnused.has(id)).sort();
    if (added.length === 0) continue;
    diagnostics.push({
      ...identity,
      code: 'newly-unused-columns',
      functionName: current.functionName,
      before: previous.location,
      after: current.location,
      ...estimate(added, current.unused, current.location.projectedRows),
      evidenceLevel,
    });
  }
  return {
    validatorVersion,
    evidenceLevel,
    status: diagnostics.some((item) => item.code === 'inconclusive') ? 'inconclusive' : 'complete',
    diagnostics,
  };
}
