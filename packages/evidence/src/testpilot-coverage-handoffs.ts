import { repositoryRelativePath, type LineRange } from './changed-lines.js';
import { NormalizationError } from './sarif.js';
import {
  buildTestpilotLineMap,
  type LineMapBinding,
  type TestCoverageReport,
} from './testpilot-line-map.js';

export interface TestpilotSourceSpan {
  readonly path: string;
  readonly start: number;
  readonly end: number;
}

/** A caller-verified, line-for-line correspondence between unchanged source spans. */
export interface TestpilotSourceSpanMapping {
  readonly previous: TestpilotSourceSpan;
  readonly current: TestpilotSourceSpan;
}

export interface TestpilotCoverageHandoff {
  readonly previous: TestpilotSourceSpan;
  readonly current: TestpilotSourceSpan;
  readonly previousTestIds: readonly string[];
  readonly currentTestIds: readonly string[];
}

export interface TestpilotCoverageHandoffs {
  readonly previousBinding: LineMapBinding;
  readonly currentBinding: LineMapBinding;
  /** Number of corresponding source lines with nonempty, disjoint covering test sets. */
  readonly handoffLines: number;
  readonly handoffs: readonly TestpilotCoverageHandoff[];
}

export interface TestpilotBoundCoverage {
  readonly binding: LineMapBinding;
  readonly reports: readonly TestCoverageReport[];
}

const MAX_MAPPINGS = 100_000;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function snapshotBinding(binding: LineMapBinding): LineMapBinding {
  return { repository: binding?.repository, head: binding?.head };
}

function spanLength(span: TestpilotSourceSpan): number {
  return span.end - span.start + 1;
}

function validateMappings(
  mappings: readonly TestpilotSourceSpanMapping[],
): readonly TestpilotSourceSpanMapping[] {
  if (!Array.isArray(mappings) || mappings.length > MAX_MAPPINGS)
    throw new NormalizationError(mappings?.length > MAX_MAPPINGS ? 'size_limit' : 'invalid_input');
  const captured: TestpilotSourceSpanMapping[] = [];
  for (let i = 0; i < mappings.length; i++) {
    if (!Object.hasOwn(mappings, i)) throw new NormalizationError('invalid_input');
    const item = mappings[i];
    if (!item || !item.previous || !item.current) throw new NormalizationError('invalid_input');
    const previous = {
      path: item.previous.path,
      start: item.previous.start,
      end: item.previous.end,
    };
    const current = { path: item.current.path, start: item.current.start, end: item.current.end };
    for (const span of [previous, current]) {
      if (
        typeof span.path !== 'string' ||
        repositoryRelativePath(span.path, 'invalid_input') !== span.path ||
        !Number.isSafeInteger(span.start) ||
        !Number.isSafeInteger(span.end) ||
        span.start < 1 ||
        span.end < span.start ||
        span.end >= Number.MAX_SAFE_INTEGER
      )
        throw new NormalizationError('invalid_input');
    }
    if (spanLength(previous) !== spanLength(current)) throw new NormalizationError('invalid_input');
    captured.push({ previous, current });
  }
  for (const side of ['previous', 'current'] as const) {
    const sorted = captured
      .map((item) => item[side])
      .sort((a, b) => compare(a.path, b.path) || a.start - b.start || a.end - b.end);
    for (let i = 1; i < sorted.length; i++) {
      const prior = sorted[i - 1]!;
      const next = sorted[i]!;
      if (prior.path === next.path && next.start <= prior.end)
        throw new NormalizationError('invalid_input');
    }
  }
  return captured.sort(
    (a, b) =>
      compare(a.previous.path, b.previous.path) ||
      a.previous.start - b.previous.start ||
      compare(a.current.path, b.current.path) ||
      a.current.start - b.current.start,
  );
}

function changedFilesFor(
  mappings: readonly TestpilotSourceSpanMapping[],
  side: 'previous' | 'current',
) {
  const byPath = new Map<string, LineRange[]>();
  for (const item of mappings) {
    const span = item[side];
    const ranges = byPath.get(span.path) ?? [];
    ranges.push({ start: span.start, end: span.end });
    byPath.set(span.path, ranges);
  }
  return [...byPath].sort(([a], [b]) => compare(a, b)).map(([path, lines]) => ({ path, lines }));
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function intervalsWithin(
  ranges: readonly {
    readonly start: number;
    readonly end: number;
    readonly testIds: readonly string[];
  }[],
  span: TestpilotSourceSpan,
): { readonly start: number; readonly end: number; readonly testIds: readonly string[] }[] {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (ranges[middle]!.end < span.start) low = middle + 1;
    else high = middle;
  }
  const result: { start: number; end: number; testIds: readonly string[] }[] = [];
  for (let i = low; i < ranges.length && ranges[i]!.start <= span.end; i++) {
    const range = ranges[i]!;
    result.push({
      start: Math.max(range.start, span.start) - span.start,
      end: Math.min(range.end, span.end) - span.start,
      testIds: range.testIds,
    });
  }
  return result;
}

function append(
  output: TestpilotCoverageHandoff[],
  previousPath: string,
  previousStart: number,
  previousEnd: number,
  currentPath: string,
  currentStart: number,
  currentEnd: number,
  previousTestIds: readonly string[],
  currentTestIds: readonly string[],
): void {
  const prior = output.at(-1);
  if (
    prior &&
    prior.previous.path === previousPath &&
    prior.current.path === currentPath &&
    prior.previous.end + 1 === previousStart &&
    prior.current.end + 1 === currentStart &&
    sameIds(prior.previousTestIds, previousTestIds) &&
    sameIds(prior.currentTestIds, currentTestIds)
  ) {
    output[output.length - 1] = {
      ...prior,
      previous: { ...prior.previous, end: previousEnd },
      current: { ...prior.current, end: currentEnd },
    };
    return;
  }
  output.push({
    previous: { path: previousPath, start: previousStart, end: previousEnd },
    current: { path: currentPath, start: currentStart, end: currentEnd },
    previousTestIds,
    currentTestIds,
  });
}

/** Compares attributed coverage on two explicitly bound heads over caller-matched unchanged spans. */
export function buildTestpilotCoverageHandoffs(input: {
  readonly previous: TestpilotBoundCoverage;
  readonly current: TestpilotBoundCoverage;
  readonly mappings: readonly TestpilotSourceSpanMapping[];
}): TestpilotCoverageHandoffs {
  if (!input?.previous || !input.current) throw new NormalizationError('invalid_input');
  const previousBinding = snapshotBinding(input.previous.binding);
  const currentBinding = snapshotBinding(input.current.binding);
  if (
    previousBinding.repository !== currentBinding.repository ||
    previousBinding.head === currentBinding.head
  )
    throw new NormalizationError('invalid_input');
  const mappings = validateMappings(input.mappings);
  const previous = buildTestpilotLineMap(
    previousBinding,
    changedFilesFor(mappings, 'previous'),
    input.previous.reports,
  );
  const current = buildTestpilotLineMap(
    currentBinding,
    changedFilesFor(mappings, 'current'),
    input.current.reports,
  );
  const oldFiles = new Map(previous.files.map((file) => [file.path, file]));
  const newFiles = new Map(current.files.map((file) => [file.path, file]));
  const handoffs: TestpilotCoverageHandoff[] = [];

  for (const mapping of mappings) {
    const oldSpan = mapping.previous;
    const newSpan = mapping.current;
    const oldRanges = oldFiles.get(oldSpan.path)?.covered ?? [];
    const newRanges = newFiles.get(newSpan.path)?.covered ?? [];
    const oldIntervals = intervalsWithin(oldRanges, oldSpan);
    const newIntervals = intervalsWithin(newRanges, newSpan);
    let oldIndex = 0;
    let newIndex = 0;
    while (oldIndex < oldIntervals.length && newIndex < newIntervals.length) {
      const oldRange = oldIntervals[oldIndex]!;
      const newRange = newIntervals[newIndex]!;
      const start = Math.max(oldRange.start, newRange.start);
      const end = Math.min(oldRange.end, newRange.end);
      if (
        start <= end &&
        oldRange.testIds.length &&
        newRange.testIds.length &&
        !oldRange.testIds.some((id) => newRange.testIds.includes(id))
      ) {
        append(
          handoffs,
          oldSpan.path,
          oldSpan.start + start,
          oldSpan.start + end,
          newSpan.path,
          newSpan.start + start,
          newSpan.start + end,
          oldRange.testIds,
          newRange.testIds,
        );
      }
      if (oldRange.end <= newRange.end) oldIndex++;
      if (newRange.end <= oldRange.end) newIndex++;
    }
  }
  const handoffLines = handoffs.reduce((sum, item) => sum + spanLength(item.previous), 0);
  return { previousBinding, currentBinding, handoffLines, handoffs };
}
