import { indexChangedLines, type LineRange } from './changed-lines.js';
import {
  projectRadonComplexity,
  type RadonComplexityInput,
  type RadonComplexityObservation,
  type RadonComplexityViolation,
} from './radon-complexity-evidence.js';

export const RADON_CHANGED_SCOPE_ATTRIBUTION_VERSION = '1.0.0';

export type RadonScopeOwnership =
  | 'direct'
  | 'descendant_only'
  | 'ambiguous'
  | 'direct_and_ambiguous'
  | 'unchanged'
  | 'unchanged_file';

export type RadonAmbiguityReason = 'same_line_span' | 'crossing_spans';

export interface RadonAttributedScope {
  readonly scopeId: string;
  readonly path: string;
  readonly name: string;
  readonly line: number;
  readonly column: number;
  readonly endLine: number;
  readonly endColumn: number;
  readonly complexity: number;
  readonly threshold: number;
  readonly exceedsThreshold: boolean;
  readonly toolVersion: string;
  readonly source: 'static_tool';
  readonly evidenceLevel: 'static_tool';
  readonly ownership: RadonScopeOwnership;
  readonly directChangedRanges: readonly LineRange[];
  readonly descendantChangedRanges: readonly LineRange[];
  readonly ambiguousChangedRanges: readonly LineRange[];
  readonly baselineStatus: 'unavailable';
  readonly complexityDeltaKnown: false;
}

export interface RadonAmbiguousChangedRange {
  readonly start: number;
  readonly end: number;
  readonly reason: RadonAmbiguityReason;
  readonly candidateScopeIds: readonly string[];
  readonly candidateNames: readonly string[];
}

export interface RadonAttributedFile {
  readonly path: string;
  readonly status: 'measured';
  readonly scopes: readonly RadonAttributedScope[];
  readonly ambiguousRanges: readonly RadonAmbiguousChangedRange[];
  readonly unattributedChangedRanges: readonly LineRange[];
}

export interface RadonChangedScopeAttribution {
  readonly validatorVersion: typeof RADON_CHANGED_SCOPE_ATTRIBUTION_VERSION;
  readonly tool: { readonly name: 'radon'; readonly version: string };
  readonly threshold: number;
  readonly evidenceLevel: 'static_tool';
  readonly baselineStatus: 'unavailable';
  readonly files: readonly RadonAttributedFile[];
  readonly measuredFiles: readonly string[];
  readonly parsingErrors: readonly { readonly path: string; readonly error: string }[];
  readonly violations: readonly RadonComplexityViolation[];
}

interface IndexedScope {
  readonly scopeId: string;
  readonly observation: RadonComplexityObservation;
  readonly direct: LineRange[];
  readonly descendant: LineRange[];
  readonly ambiguous: LineRange[];
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareObservations(
  left: RadonComplexityObservation,
  right: RadonComplexityObservation,
): number {
  return (
    left.line - right.line ||
    left.column - right.column ||
    left.endLine - right.endLine ||
    left.endColumn - right.endColumn ||
    compareText(left.name, right.name) ||
    left.complexity - right.complexity
  );
}

function compareViolations(
  left: RadonComplexityViolation,
  right: RadonComplexityViolation,
): number {
  return compareText(left.path, right.path) || compareObservations(left, right);
}

function strictlyContainsLineSpan(
  outer: RadonComplexityObservation,
  inner: RadonComplexityObservation,
): boolean {
  return (
    outer.line <= inner.line &&
    inner.endLine <= outer.endLine &&
    (outer.line < inner.line || inner.endLine < outer.endLine)
  );
}

function mergeLineRanges(ranges: readonly LineRange[]): readonly LineRange[] {
  if (ranges.length === 0) return Object.freeze([]);
  const sorted = [...ranges].sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );
  const merged: LineRange[] = [];
  for (const range of sorted) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end + 1) {
      merged[merged.length - 1] = { start: previous.start, end: Math.max(previous.end, range.end) };
    } else {
      merged.push({ start: range.start, end: range.end });
    }
  }
  return Object.freeze(merged.map((range) => Object.freeze(range)));
}

function sameStringList(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function mergeAmbiguousRanges(
  ranges: readonly RadonAmbiguousChangedRange[],
): readonly RadonAmbiguousChangedRange[] {
  if (ranges.length === 0) return Object.freeze([]);
  const merged: RadonAmbiguousChangedRange[] = [];
  for (const range of ranges) {
    const previous = merged.at(-1);
    if (
      previous &&
      range.start === previous.end + 1 &&
      previous.reason === range.reason &&
      sameStringList(previous.candidateScopeIds, range.candidateScopeIds)
    ) {
      merged[merged.length - 1] = Object.freeze({
        start: previous.start,
        end: range.end,
        reason: previous.reason,
        candidateScopeIds: previous.candidateScopeIds,
        candidateNames: previous.candidateNames,
      });
    } else {
      merged.push(Object.freeze(range));
    }
  }
  return Object.freeze(merged);
}

function classifyAmbiguityReason(minimal: readonly IndexedScope[]): RadonAmbiguityReason {
  const first = minimal[0]!.observation;
  const allSameLineSpan = minimal.every(
    (scope) => scope.observation.line === first.line && scope.observation.endLine === first.endLine,
  );
  return allSameLineSpan ? 'same_line_span' : 'crossing_spans';
}

function classifyOwnership(
  fileIsChanged: boolean,
  direct: readonly LineRange[],
  descendant: readonly LineRange[],
  ambiguous: readonly LineRange[],
): RadonScopeOwnership {
  if (!fileIsChanged) return 'unchanged_file';
  if (direct.length > 0 && ambiguous.length > 0) return 'direct_and_ambiguous';
  if (direct.length > 0) return 'direct';
  if (ambiguous.length > 0) return 'ambiguous';
  if (descendant.length > 0) return 'descendant_only';
  return 'unchanged';
}

function indexFileScopes(
  path: string,
  observations: readonly RadonComplexityObservation[],
): IndexedScope[] {
  const sorted = [...observations].sort(compareObservations);
  const seenKeys = new Map<string, number>();
  return sorted.map((observation) => {
    const baseKey = `${path}:${observation.line}:${observation.column}-${observation.endLine}:${observation.endColumn}:${observation.name}`;
    const occurrence = seenKeys.get(baseKey) ?? 0;
    seenKeys.set(baseKey, occurrence + 1);
    return {
      scopeId: `${baseKey}#${occurrence}`,
      observation: {
        name: observation.name,
        line: observation.line,
        column: observation.column,
        endLine: observation.endLine,
        endColumn: observation.endColumn,
        complexity: observation.complexity,
      },
      direct: [],
      descendant: [],
      ambiguous: [],
    };
  });
}

function attributeFileChangedRanges(
  changedRanges: readonly LineRange[],
  scopes: readonly IndexedScope[],
): {
  readonly ambiguousRanges: readonly RadonAmbiguousChangedRange[];
  readonly unattributedChangedRanges: readonly LineRange[];
} {
  const ambiguousRanges: RadonAmbiguousChangedRange[] = [];
  const unattributed: LineRange[] = [];

  for (const changedRange of changedRanges) {
    const overlapping = scopes.filter(
      (scope) =>
        scope.observation.line <= changedRange.end &&
        scope.observation.endLine >= changedRange.start,
    );
    if (overlapping.length === 0) {
      unattributed.push(changedRange);
      continue;
    }

    const boundarySet = new Set<number>([changedRange.start, changedRange.end + 1]);
    for (const scope of overlapping) {
      if (scope.observation.line > changedRange.start) boundarySet.add(scope.observation.line);
      if (scope.observation.endLine + 1 <= changedRange.end) {
        boundarySet.add(scope.observation.endLine + 1);
      }
    }
    const boundaries = [...boundarySet].sort((left, right) => left - right);

    for (let index = 0; index < boundaries.length - 1; index++) {
      const start = boundaries[index]!;
      const end = boundaries[index + 1]! - 1;
      const covering = overlapping.filter(
        (scope) => scope.observation.line <= start && scope.observation.endLine >= end,
      );
      if (covering.length === 0) {
        unattributed.push({ start, end });
        continue;
      }

      const minimal = covering.filter(
        (candidate) =>
          !covering.some(
            (other) =>
              other !== candidate &&
              strictlyContainsLineSpan(candidate.observation, other.observation),
          ),
      );
      const minimalSet = new Set(minimal);
      const segment = { start, end };

      if (minimal.length === 1) {
        minimal[0]!.direct.push(segment);
        for (const scope of covering) {
          if (scope !== minimal[0]) scope.descendant.push(segment);
        }
        continue;
      }

      for (const scope of minimal) {
        scope.ambiguous.push(segment);
      }
      for (const scope of covering) {
        if (!minimalSet.has(scope)) scope.descendant.push(segment);
      }
      ambiguousRanges.push(
        Object.freeze({
          start,
          end,
          reason: classifyAmbiguityReason(minimal),
          candidateScopeIds: Object.freeze(minimal.map((scope) => scope.scopeId)),
          candidateNames: Object.freeze(minimal.map((scope) => scope.observation.name)),
        }),
      );
    }
  }

  return {
    ambiguousRanges: mergeAmbiguousRanges(ambiguousRanges),
    unattributedChangedRanges: mergeLineRanges(unattributed),
  };
}

/**
 * Attributes changed line ranges to the innermost measured Radon scope.
 * Reuses `projectRadonComplexity` validation and changed-line indexing; never parses
 * source, runs Radon, or infers a complexity increase without a baseline.
 */
export function attributeRadonChangedScopes(
  input: RadonComplexityInput,
): RadonChangedScopeAttribution {
  const projected = projectRadonComplexity(input);
  const changedIndex = indexChangedLines(input.changedFiles);
  const reportByPath = new Map(input.reports.map((report) => [report.path, report] as const));

  const files: RadonAttributedFile[] = [];
  for (const path of projected.measuredFiles) {
    const report = reportByPath.get(path);
    if (!report || report.status !== 'measured') continue;

    const scopes = indexFileScopes(path, report.observations);
    const changedRanges = changedIndex.get(path);
    const fileIsChanged = changedRanges !== undefined;
    const { ambiguousRanges, unattributedChangedRanges } =
      changedRanges === undefined
        ? { ambiguousRanges: Object.freeze([]), unattributedChangedRanges: Object.freeze([]) }
        : attributeFileChangedRanges(changedRanges, scopes);

    files.push(
      Object.freeze({
        path,
        status: 'measured',
        scopes: Object.freeze(
          scopes.map((scope) => {
            const directChangedRanges = mergeLineRanges(scope.direct);
            const descendantChangedRanges = mergeLineRanges(scope.descendant);
            const ambiguousChangedRanges = mergeLineRanges(scope.ambiguous);
            return Object.freeze({
              scopeId: scope.scopeId,
              path,
              name: scope.observation.name,
              line: scope.observation.line,
              column: scope.observation.column,
              endLine: scope.observation.endLine,
              endColumn: scope.observation.endColumn,
              complexity: scope.observation.complexity,
              threshold: projected.threshold,
              exceedsThreshold: scope.observation.complexity > projected.threshold,
              toolVersion: projected.tool.version,
              source: 'static_tool',
              evidenceLevel: 'static_tool',
              ownership: classifyOwnership(
                fileIsChanged,
                directChangedRanges,
                descendantChangedRanges,
                ambiguousChangedRanges,
              ),
              directChangedRanges,
              descendantChangedRanges,
              ambiguousChangedRanges,
              baselineStatus: 'unavailable',
              complexityDeltaKnown: false,
            });
          }),
        ),
        ambiguousRanges,
        unattributedChangedRanges,
      }),
    );
  }

  const violations = Object.freeze([...projected.violations].sort(compareViolations));
  return Object.freeze({
    validatorVersion: RADON_CHANGED_SCOPE_ATTRIBUTION_VERSION,
    tool: projected.tool,
    threshold: projected.threshold,
    evidenceLevel: projected.evidenceLevel,
    baselineStatus: 'unavailable',
    files: Object.freeze(files),
    measuredFiles: projected.measuredFiles,
    parsingErrors: projected.parsingErrors,
    violations,
  });
}
