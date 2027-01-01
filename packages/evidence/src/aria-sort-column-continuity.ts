import { repositoryRelativePath } from './changed-lines.js';

export const ARIA_SORT_COLUMN_CONTINUITY_VERSION = '1.0.0';
const MAX_PAIRS = 200;
const MAX_HEADERS = 1_000;
const MAX_CHARACTERS = 1_000_000;

export interface AriaSortColumnContinuityLocation {
  readonly path: string;
  readonly line: number;
  readonly column?: number;
}
export interface AriaSortColumnContinuityHeader {
  readonly id: string;
  readonly role: 'columnheader' | 'rowheader' | string;
  /** Stable logical column identities resolved by the caller. */
  readonly ownsColumns: readonly string[];
  readonly ownershipComplete: boolean;
  readonly sort: 'none' | 'ascending' | 'descending' | 'other';
  readonly location: AriaSortColumnContinuityLocation;
}
export interface AriaSortColumnContinuityPair {
  readonly id: string;
  readonly role: 'table' | 'grid';
  readonly beforeHeaders: readonly AriaSortColumnContinuityHeader[];
  readonly afterHeaders: readonly AriaSortColumnContinuityHeader[];
}
export interface AriaSortColumnContinuityInput {
  readonly mapping: { readonly version: string; readonly continuity: readonly string[] };
  readonly pairs: readonly AriaSortColumnContinuityPair[];
}
export interface AriaSortColumnContinuityResult {
  readonly pair: string;
  readonly status: 'matching' | 'disagreement' | 'unknown';
  readonly reason?:
    | 'no_sort_marker'
    | 'marker_not_retained'
    | 'ambiguous_sort_marker'
    | 'incomplete_ownership'
    | 'ambiguous_ownership';
}
export interface AriaSortColumnContinuityObservation {
  readonly code: 'aria_sort_marker_column_changed';
  readonly pair: string;
  readonly header: string;
  readonly beforeColumn: string;
  readonly afterColumn: string;
  readonly location: AriaSortColumnContinuityLocation;
  readonly wcag: readonly string[];
  readonly evidenceLevel: 'static_tool';
  readonly evidence: { readonly source: 'static_tool'; readonly tier: 0 };
}

const label = (value: unknown): value is string => {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return false;
  }
  return true;
};
function validLocation(location: AriaSortColumnContinuityLocation): boolean {
  if (
    !location ||
    typeof location.path !== 'string' ||
    location.path.length > 512 ||
    !Number.isSafeInteger(location.line) ||
    location.line < 1 ||
    (location.column !== undefined &&
      (!Number.isSafeInteger(location.column) || location.column < 1))
  )
    return false;
  try {
    repositoryRelativePath(location.path, 'invalid_input');
    return true;
  } catch {
    return false;
  }
}
function invalid(): never {
  throw new Error('invalid normalized input');
}

/** Compare caller-resolved sort markers and logical column ownership in matched tables or grids. */
export function inspectAriaSortColumnContinuity(input: AriaSortColumnContinuityInput): {
  readonly validatorVersion: typeof ARIA_SORT_COLUMN_CONTINUITY_VERSION;
  readonly mappingVersion: string;
  readonly results: readonly AriaSortColumnContinuityResult[];
  readonly observations: readonly AriaSortColumnContinuityObservation[];
  readonly evidenceCeiling: 'static_tool';
} {
  if (
    !input ||
    !input.mapping ||
    typeof input.mapping.version !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/.test(input.mapping.version) ||
    !Array.isArray(input.mapping.continuity) ||
    input.mapping.continuity.length > 20 ||
    input.mapping.continuity.some(
      (item) => typeof item !== 'string' || !/^\d+\.\d+\.\d+$/.test(item) || item.length > 128,
    ) ||
    new Set(input.mapping.continuity).size !== input.mapping.continuity.length ||
    !Array.isArray(input.pairs) ||
    input.pairs.length > MAX_PAIRS
  )
    invalid();

  let characters =
    input.mapping.version.length + input.mapping.continuity.reduce((n, item) => n + item.length, 0);
  let headerCount = 0;
  const pairIds = new Set<string>();
  const results: AriaSortColumnContinuityResult[] = [];
  const observations: AriaSortColumnContinuityObservation[] = [];
  for (const pair of input.pairs) {
    if (
      !pair ||
      !label(pair.id) ||
      pairIds.has(pair.id) ||
      !['table', 'grid'].includes(pair.role) ||
      !Array.isArray(pair.beforeHeaders) ||
      !Array.isArray(pair.afterHeaders)
    )
      invalid();
    pairIds.add(pair.id);
    characters += pair.id.length;
    const snapshots = [pair.beforeHeaders, pair.afterHeaders] as const;
    const bySide: Map<string, AriaSortColumnContinuityHeader>[] = [];
    for (const headers of snapshots) {
      headerCount += headers.length;
      if (headerCount > MAX_HEADERS) invalid();
      const identities = new Map<string, AriaSortColumnContinuityHeader>();
      for (const header of headers) {
        if (
          !header ||
          !label(header.id) ||
          identities.has(header.id) ||
          !label(header.role) ||
          !Array.isArray(header.ownsColumns) ||
          header.ownsColumns.length > MAX_HEADERS ||
          header.ownsColumns.some((column: unknown) => !label(column)) ||
          new Set(header.ownsColumns).size !== header.ownsColumns.length ||
          typeof header.ownershipComplete !== 'boolean' ||
          !['none', 'ascending', 'descending', 'other'].includes(header.sort) ||
          !validLocation(header.location)
        )
          invalid();
        identities.set(header.id, header);
        characters += header.id.length + header.role.length + header.location.path.length;
        for (const column of header.ownsColumns) characters += column.length;
        if (characters > MAX_CHARACTERS) invalid();
      }
      bySide.push(identities);
    }
    const [before, after] = bySide as [
      Map<string, AriaSortColumnContinuityHeader>,
      Map<string, AriaSortColumnContinuityHeader>,
    ];
    const activeBefore = [...before.values()].filter(
      (header) => header.role === 'columnheader' && header.sort !== 'none',
    );
    const activeAfter = [...after.values()].filter(
      (header) => header.role === 'columnheader' && header.sort !== 'none',
    );
    let result: AriaSortColumnContinuityResult;
    if (activeBefore.length === 0)
      result = { pair: pair.id, status: 'matching', reason: 'no_sort_marker' };
    else if (activeBefore.length > 1 || activeAfter.length > 1)
      result = { pair: pair.id, status: 'unknown', reason: 'ambiguous_sort_marker' };
    else {
      const markedBefore = activeBefore[0]!;
      const retained = after.get(markedBefore.id);
      if (!retained || retained.role !== 'columnheader' || retained.sort === 'none') {
        const beforeColumn =
          markedBefore.ownsColumns.length === 1 ? markedBefore.ownsColumns[0] : undefined;
        const movedCorrectly =
          beforeColumn !== undefined &&
          activeAfter.some(
            (header) => header.ownsColumns.length === 1 && header.ownsColumns[0] === beforeColumn,
          );
        result = movedCorrectly
          ? { pair: pair.id, status: 'matching' }
          : { pair: pair.id, status: 'unknown', reason: 'marker_not_retained' };
      } else if (!markedBefore.ownershipComplete || !retained.ownershipComplete) {
        result = { pair: pair.id, status: 'unknown', reason: 'incomplete_ownership' };
      } else if (markedBefore.ownsColumns.length !== 1 || retained.ownsColumns.length !== 1) {
        result = { pair: pair.id, status: 'unknown', reason: 'ambiguous_ownership' };
      } else if (markedBefore.ownsColumns[0] === retained.ownsColumns[0]) {
        result = { pair: pair.id, status: 'matching' };
      } else {
        result = { pair: pair.id, status: 'disagreement' };
        observations.push({
          code: 'aria_sort_marker_column_changed',
          pair: pair.id,
          header: markedBefore.id,
          beforeColumn: markedBefore.ownsColumns[0]!,
          afterColumn: retained.ownsColumns[0]!,
          location: retained.location,
          wcag: input.mapping.continuity.slice(),
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        });
      }
    }
    results.push(result);
  }
  results.sort((a, b) => (a.pair < b.pair ? -1 : a.pair > b.pair ? 1 : 0));
  observations.sort((a, b) =>
    a.pair < b.pair
      ? -1
      : a.pair > b.pair
        ? 1
        : a.header < b.header
          ? -1
          : a.header > b.header
            ? 1
            : 0,
  );
  return {
    validatorVersion: ARIA_SORT_COLUMN_CONTINUITY_VERSION,
    mappingVersion: input.mapping.version,
    results,
    observations,
    evidenceCeiling: 'static_tool',
  };
}
