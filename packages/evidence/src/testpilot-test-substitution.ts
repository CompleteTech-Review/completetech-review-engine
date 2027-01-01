import { type ChangedFile, type LineRange, repositoryRelativePath } from './changed-lines.js';
import { NormalizationError } from './sarif.js';
import {
  buildTestpilotLineMap,
  TestpilotBindingMismatchError,
  type LineMapBinding,
  type TestCoverageReport,
} from './testpilot-line-map.js';

export const TEST_SUBSTITUTION_MAX_TESTS = 64;
export const TEST_SUBSTITUTION_MAX_CORRESPONDENCES = 10_000;
export const TEST_SUBSTITUTION_MAX_EXPANDED_LINES = 50_000;
export const TEST_SUBSTITUTION_MAX_OUTPUT_RANGES = 100_000;

const TEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/#@+-]{0,255}$/u;
const REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/u;
const HEAD_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Independently supplied test inventory for one head of a repository. */
export interface SubstitutionInventory {
  readonly binding: LineMapBinding;
  readonly testIds: readonly string[];
  readonly complete: boolean;
}

/** One caller-authorized per-test coverage report set at a single repository head. */
export interface SubstitutionSideInput {
  readonly binding: LineMapBinding;
  readonly reports: readonly TestCoverageReport[];
  readonly inventory?: SubstitutionInventory;
}

/** Explicit one-to-one source line correspondence between two heads of one repository. */
export interface SourceLineCorrespondence {
  readonly beforePath: string;
  readonly beforeStart: number;
  readonly beforeEnd: number;
  readonly afterPath: string;
  readonly afterStart: number;
  readonly afterEnd: number;
}

export interface TestSubstitutionInput {
  readonly before: SubstitutionSideInput;
  readonly after: SubstitutionSideInput;
  readonly correspondences: readonly SourceLineCorrespondence[];
}

export type SubstitutionLineState = 'covered' | 'uncovered' | 'not_instrumented';

export type SubstitutionClassification =
  'substituted' | 'retained' | 'uncovered' | 'not_instrumented' | 'incomplete_inventory';

export interface SubstitutionRange {
  readonly beforePath: string;
  readonly beforeStart: number;
  readonly beforeEnd: number;
  readonly afterPath: string;
  readonly afterStart: number;
  readonly afterEnd: number;
  readonly classification: SubstitutionClassification;
  readonly beforeState: SubstitutionLineState;
  readonly afterState: SubstitutionLineState;
  readonly beforeTestIds: readonly string[];
  readonly afterTestIds: readonly string[];
  readonly retainedTestIds: readonly string[];
}

export interface SubstitutionSideSummary {
  readonly binding: LineMapBinding;
  readonly inventoryComplete: boolean;
  readonly inventoryTestIds: readonly string[];
  readonly reportTestIds: readonly string[];
  readonly coveredLines: number;
}

export interface TestSubstitutionSummary {
  readonly mappedLines: number;
  readonly beforeCoveredLines: number;
  readonly afterCoveredLines: number;
  readonly totalCoveredLinesConstant: boolean;
  readonly substitutedLines: number;
  readonly retainedLines: number;
  readonly uncoveredLines: number;
  readonly notInstrumentedLines: number;
  readonly incompleteInventoryLines: number;
  readonly inventoryComplete: boolean;
}

export interface TestSubstitutionResult {
  readonly evidenceLevel: 'model_inferred';
  readonly executionClaimed: false;
  readonly renameInferenceClaimed: false;
  readonly before: SubstitutionSideSummary;
  readonly after: SubstitutionSideSummary;
  readonly summary: TestSubstitutionSummary;
  readonly ranges: readonly SubstitutionRange[];
  readonly substitutedRanges: readonly SubstitutionRange[];
}

interface SideSnapshot {
  readonly binding: LineMapBinding;
  readonly reports: readonly TestCoverageReport[];
  readonly reportTestIds: readonly string[];
  readonly inventoryTestIds: readonly string[];
  readonly inventoryComplete: boolean;
}

interface LineStateSegment {
  readonly start: number;
  readonly end: number;
  readonly state: SubstitutionLineState;
  readonly testIds: readonly string[];
}

function validBinding(binding: LineMapBinding): boolean {
  return (
    !!binding &&
    typeof binding.repository === 'string' &&
    REPOSITORY_PATTERN.test(binding.repository) &&
    typeof binding.head === 'string' &&
    HEAD_PATTERN.test(binding.head)
  );
}

function snapshotBinding(source: LineMapBinding): LineMapBinding {
  const snapshot = { repository: source?.repository, head: source?.head };
  if (!validBinding(snapshot)) throw new NormalizationError('invalid_input');
  return Object.freeze(snapshot);
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function intersectSorted(a: readonly string[], b: readonly string[]): readonly string[] {
  if (a.length === 0 || b.length === 0) return EMPTY_IDS;
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const cmp = compare(a[i]!, b[j]!);
    if (cmp === 0) {
      out.push(a[i]!);
      i++;
      j++;
    } else if (cmp < 0) {
      i++;
    } else {
      j++;
    }
  }
  return out.length === 0 ? EMPTY_IDS : Object.freeze(out);
}

const EMPTY_IDS: readonly string[] = Object.freeze([]);

function snapshotSide(side: SubstitutionSideInput): SideSnapshot {
  if (!side || typeof side !== 'object') throw new NormalizationError('invalid_input');
  const binding = snapshotBinding(side.binding);
  const rawReports = side.reports;
  if (!Array.isArray(rawReports)) throw new NormalizationError('invalid_input');
  const reportCount = rawReports.length;
  if (!Number.isSafeInteger(reportCount) || reportCount < 0)
    throw new NormalizationError('invalid_input');
  if (reportCount > TEST_SUBSTITUTION_MAX_TESTS) throw new NormalizationError('size_limit');

  const seenReportIds = new Set<string>();
  const reports: TestCoverageReport[] = [];
  for (let i = 0; i < reportCount; i++) {
    if (!Object.hasOwn(rawReports, i)) throw new NormalizationError('invalid_input');
    const entry = rawReports[i];
    if (!entry) throw new NormalizationError('invalid_input');
    const reportBinding = snapshotBinding(entry.binding);
    if (reportBinding.repository !== binding.repository || reportBinding.head !== binding.head)
      throw new TestpilotBindingMismatchError();
    const testId = entry.testId;
    if (typeof testId !== 'string' || !TEST_ID_PATTERN.test(testId) || seenReportIds.has(testId))
      throw new NormalizationError('invalid_input');
    seenReportIds.add(testId);
    const repositoryRoot = entry.repositoryRoot;
    reports.push({
      binding: reportBinding,
      testId,
      attribution: entry.attribution,
      format: entry.format,
      provenance: entry.provenance,
      bytes: entry.bytes,
      ...(repositoryRoot === undefined ? {} : { repositoryRoot }),
    });
  }
  const reportTestIds = Object.freeze([...seenReportIds].sort(compare));

  const rawInventory = side.inventory;
  if (rawInventory === undefined) {
    return {
      binding,
      reports,
      reportTestIds,
      inventoryTestIds: EMPTY_IDS,
      inventoryComplete: false,
    };
  }
  if (!rawInventory || typeof rawInventory !== 'object')
    throw new NormalizationError('invalid_input');
  const inventoryBinding = snapshotBinding(rawInventory.binding);
  if (inventoryBinding.repository !== binding.repository || inventoryBinding.head !== binding.head)
    throw new TestpilotBindingMismatchError();
  const completeFlag = rawInventory.complete;
  if (typeof completeFlag !== 'boolean') throw new NormalizationError('invalid_input');
  const rawTestIds = rawInventory.testIds;
  if (!Array.isArray(rawTestIds)) throw new NormalizationError('invalid_input');
  const invCount = rawTestIds.length;
  if (!Number.isSafeInteger(invCount) || invCount < 0)
    throw new NormalizationError('invalid_input');
  if (invCount > TEST_SUBSTITUTION_MAX_TESTS) throw new NormalizationError('size_limit');
  const seenInvIds = new Set<string>();
  const invIds: string[] = [];
  for (let i = 0; i < invCount; i++) {
    if (!Object.hasOwn(rawTestIds, i)) throw new NormalizationError('invalid_input');
    const id = rawTestIds[i];
    if (typeof id !== 'string' || !TEST_ID_PATTERN.test(id) || seenInvIds.has(id))
      throw new NormalizationError('invalid_input');
    seenInvIds.add(id);
    invIds.push(id);
  }
  const inventoryTestIds = Object.freeze(invIds.sort(compare));
  const inventoryComplete = completeFlag && sameStringArray(inventoryTestIds, reportTestIds);
  return { binding, reports, reportTestIds, inventoryTestIds, inventoryComplete };
}

function validLineNumber(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value < Number.MAX_SAFE_INTEGER
  );
}

function assertNoOverlaps(byPath: Map<string, LineRange[]>): void {
  for (const ranges of byPath.values()) {
    ranges.sort((a, b) => a.start - b.start || a.end - b.end);
    for (let i = 1; i < ranges.length; i++) {
      if (ranges[i]!.start <= ranges[i - 1]!.end) throw new NormalizationError('invalid_input');
    }
  }
}

function snapshotCorrespondences(
  raw: readonly SourceLineCorrespondence[],
): readonly SourceLineCorrespondence[] {
  if (!Array.isArray(raw)) throw new NormalizationError('invalid_input');
  const count = raw.length;
  if (!Number.isSafeInteger(count) || count < 0) throw new NormalizationError('invalid_input');
  if (count > TEST_SUBSTITUTION_MAX_CORRESPONDENCES) throw new NormalizationError('size_limit');

  const captured: SourceLineCorrespondence[] = [];
  const beforeByPath = new Map<string, LineRange[]>();
  const afterByPath = new Map<string, LineRange[]>();
  let expandedLines = 0;

  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(raw, i)) throw new NormalizationError('invalid_input');
    const entry = raw[i];
    if (!entry || typeof entry !== 'object') throw new NormalizationError('invalid_input');
    const { beforePath, beforeStart, beforeEnd, afterPath, afterStart, afterEnd } = entry;
    if (
      typeof beforePath !== 'string' ||
      repositoryRelativePath(beforePath, 'invalid_input') !== beforePath ||
      typeof afterPath !== 'string' ||
      repositoryRelativePath(afterPath, 'invalid_input') !== afterPath ||
      !validLineNumber(beforeStart) ||
      !validLineNumber(beforeEnd) ||
      !validLineNumber(afterStart) ||
      !validLineNumber(afterEnd) ||
      beforeEnd < beforeStart ||
      afterEnd < afterStart ||
      beforeEnd - beforeStart !== afterEnd - afterStart
    )
      throw new NormalizationError('invalid_input');

    const length = beforeEnd - beforeStart + 1;
    expandedLines += length;
    if (expandedLines > TEST_SUBSTITUTION_MAX_EXPANDED_LINES)
      throw new NormalizationError('size_limit');

    let beforeList = beforeByPath.get(beforePath);
    if (!beforeList) {
      beforeList = [];
      beforeByPath.set(beforePath, beforeList);
    }
    beforeList.push({ start: beforeStart, end: beforeEnd });

    let afterList = afterByPath.get(afterPath);
    if (!afterList) {
      afterList = [];
      afterByPath.set(afterPath, afterList);
    }
    afterList.push({ start: afterStart, end: afterEnd });

    captured.push({ beforePath, beforeStart, beforeEnd, afterPath, afterStart, afterEnd });
  }

  assertNoOverlaps(beforeByPath);
  assertNoOverlaps(afterByPath);

  captured.sort(
    (a, b) =>
      compare(a.beforePath, b.beforePath) ||
      a.beforeStart - b.beforeStart ||
      a.beforeEnd - b.beforeEnd ||
      compare(a.afterPath, b.afterPath) ||
      a.afterStart - b.afterStart ||
      a.afterEnd - b.afterEnd,
  );
  return captured;
}

function buildChangedFiles(
  correspondences: readonly SourceLineCorrespondence[],
  side: 'before' | 'after',
): ChangedFile[] {
  const byPath = new Map<string, LineRange[]>();
  for (const c of correspondences) {
    const path = side === 'before' ? c.beforePath : c.afterPath;
    const range: LineRange =
      side === 'before'
        ? { start: c.beforeStart, end: c.beforeEnd }
        : { start: c.afterStart, end: c.afterEnd };
    let list = byPath.get(path);
    if (!list) {
      list = [];
      byPath.set(path, list);
    }
    list.push(range);
  }
  return [...byPath.entries()]
    .sort(([a], [b]) => compare(a, b))
    .map(([path, ranges]) => ({ path, lines: ranges }));
}

function buildFileSegments(
  changedRanges: readonly LineRange[],
  covered: readonly {
    readonly start: number;
    readonly end: number;
    readonly testIds: readonly string[];
  }[],
  reports: readonly {
    readonly reported: boolean;
    readonly uncovered: readonly LineRange[];
  }[],
): readonly LineStateSegment[] {
  interface Event {
    readonly at: number;
    readonly kind: 'changed' | 'covered' | 'uncovered';
    readonly delta: 1 | -1;
    readonly testIds?: readonly string[];
  }
  const events: Event[] = [];
  for (const r of changedRanges) {
    events.push({ at: r.start, kind: 'changed', delta: 1 });
    events.push({ at: r.end + 1, kind: 'changed', delta: -1 });
  }
  for (const r of covered) {
    events.push({ at: r.start, kind: 'covered', delta: 1, testIds: r.testIds });
    events.push({ at: r.end + 1, kind: 'covered', delta: -1 });
  }
  for (const report of reports) {
    if (!report.reported) continue;
    for (const r of report.uncovered) {
      events.push({ at: r.start, kind: 'uncovered', delta: 1 });
      events.push({ at: r.end + 1, kind: 'uncovered', delta: -1 });
    }
  }
  events.sort((a, b) => a.at - b.at);

  const segments: LineStateSegment[] = [];
  let inChanged = 0;
  let activeUncovered = 0;
  let activeCoveredIds: readonly string[] | undefined;
  let previous = 0;
  let i = 0;
  while (i < events.length) {
    const at = events[i]!.at;
    if (inChanged > 0 && at > previous) {
      const state: SubstitutionLineState =
        activeCoveredIds !== undefined
          ? 'covered'
          : activeUncovered > 0
            ? 'uncovered'
            : 'not_instrumented';
      const testIds = activeCoveredIds ?? EMPTY_IDS;
      const last = segments.at(-1);
      if (
        last &&
        last.end + 1 === previous &&
        last.state === state &&
        sameStringArray(last.testIds, testIds)
      ) {
        segments[segments.length - 1] = { start: last.start, end: at - 1, state, testIds };
      } else {
        segments.push({ start: previous, end: at - 1, state, testIds });
      }
    }
    while (i < events.length && events[i]!.at === at) {
      const event = events[i++]!;
      if (event.kind === 'changed') inChanged += event.delta;
      else if (event.kind === 'covered') {
        activeCoveredIds = event.delta === 1 ? Object.freeze([...event.testIds!]) : undefined;
      } else {
        activeUncovered += event.delta;
      }
    }
    previous = at;
  }
  return segments;
}

/**
 * Compares two caller-authorized per-test coverage report sets across two heads
 * of the same repository using explicit one-to-one source line correspondences.
 *
 * Classifies mapped lines into compact ranges distinguishing disjoint test
 * substitution, retained coverage by at least one stable test ID, explicit
 * zero-hit uncovered lines, missing instrumentation, and incomplete inventories.
 * Never infers test renames and never executes tests.
 */
export function detectTestpilotTestSubstitution(
  input: TestSubstitutionInput,
): TestSubstitutionResult {
  if (!input || typeof input !== 'object') throw new NormalizationError('invalid_input');
  const before = snapshotSide(input.before);
  const after = snapshotSide(input.after);
  if (before.binding.repository !== after.binding.repository)
    throw new TestpilotBindingMismatchError();

  const correspondences = snapshotCorrespondences(input.correspondences);
  const beforeChangedFiles = buildChangedFiles(correspondences, 'before');
  const afterChangedFiles = buildChangedFiles(correspondences, 'after');

  const beforeMap = buildTestpilotLineMap(before.binding, beforeChangedFiles, before.reports);
  const afterMap = buildTestpilotLineMap(after.binding, afterChangedFiles, after.reports);

  const beforeChangedByPath = new Map<string, readonly LineRange[]>();
  for (const file of beforeChangedFiles) beforeChangedByPath.set(file.path, file.lines);
  const afterChangedByPath = new Map<string, readonly LineRange[]>();
  for (const file of afterChangedFiles) afterChangedByPath.set(file.path, file.lines);

  const beforeSegmentsByPath = new Map<string, readonly LineStateSegment[]>();
  for (const file of beforeMap.files) {
    beforeSegmentsByPath.set(
      file.path,
      buildFileSegments(beforeChangedByPath.get(file.path) ?? [], file.covered, file.reports),
    );
  }
  const afterSegmentsByPath = new Map<string, readonly LineStateSegment[]>();
  for (const file of afterMap.files) {
    afterSegmentsByPath.set(
      file.path,
      buildFileSegments(afterChangedByPath.get(file.path) ?? [], file.covered, file.reports),
    );
  }

  const allInventoriesComplete = before.inventoryComplete && after.inventoryComplete;
  const ranges: SubstitutionRange[] = [];

  for (const corr of correspondences) {
    const offset = corr.afterStart - corr.beforeStart;
    const bSegs = beforeSegmentsByPath.get(corr.beforePath) ?? [];
    const aSegs = afterSegmentsByPath.get(corr.afterPath) ?? [];

    let bi = 0;
    while (bi < bSegs.length && bSegs[bi]!.end < corr.beforeStart) bi++;
    let ai = 0;
    while (ai < aSegs.length && aSegs[ai]!.end < corr.afterStart) ai++;

    let cursor = corr.beforeStart;
    while (cursor <= corr.beforeEnd) {
      const bSeg = bSegs[bi]!;
      const aSeg = aSegs[ai]!;
      const segEnd = Math.min(corr.beforeEnd, bSeg.end, aSeg.end - offset);

      const retainedTestIds =
        bSeg.state === 'covered' && aSeg.state === 'covered'
          ? intersectSorted(bSeg.testIds, aSeg.testIds)
          : EMPTY_IDS;

      let classification: SubstitutionClassification;
      if (bSeg.state === 'covered' && aSeg.state === 'covered') {
        if (retainedTestIds.length > 0) classification = 'retained';
        else if (allInventoriesComplete) classification = 'substituted';
        else classification = 'incomplete_inventory';
      } else if (
        (bSeg.state !== 'covered' && !before.inventoryComplete) ||
        (aSeg.state !== 'covered' && !after.inventoryComplete)
      ) {
        classification = 'incomplete_inventory';
      } else if (bSeg.state === 'not_instrumented' || aSeg.state === 'not_instrumented') {
        classification = 'not_instrumented';
      } else {
        classification = 'uncovered';
      }

      const last = ranges.at(-1);
      const afterStart = cursor + offset;
      const afterEnd = segEnd + offset;
      if (
        last &&
        last.beforePath === corr.beforePath &&
        last.afterPath === corr.afterPath &&
        last.beforeEnd + 1 === cursor &&
        last.afterEnd + 1 === afterStart &&
        last.classification === classification &&
        last.beforeState === bSeg.state &&
        last.afterState === aSeg.state &&
        sameStringArray(last.beforeTestIds, bSeg.testIds) &&
        sameStringArray(last.afterTestIds, aSeg.testIds) &&
        sameStringArray(last.retainedTestIds, retainedTestIds)
      ) {
        ranges[ranges.length - 1] = Object.freeze({
          ...last,
          beforeEnd: segEnd,
          afterEnd,
        });
      } else {
        if (ranges.length >= TEST_SUBSTITUTION_MAX_OUTPUT_RANGES)
          throw new NormalizationError('size_limit');
        ranges.push(
          Object.freeze({
            beforePath: corr.beforePath,
            beforeStart: cursor,
            beforeEnd: segEnd,
            afterPath: corr.afterPath,
            afterStart,
            afterEnd,
            classification,
            beforeState: bSeg.state,
            afterState: aSeg.state,
            beforeTestIds: bSeg.testIds,
            afterTestIds: aSeg.testIds,
            retainedTestIds,
          }),
        );
      }

      cursor = segEnd + 1;
      if (bSeg.end < cursor) bi++;
      if (aSeg.end < cursor + offset) ai++;
    }
  }

  let mappedLines = 0;
  let substitutedLines = 0;
  let retainedLines = 0;
  let uncoveredLines = 0;
  let notInstrumentedLines = 0;
  let incompleteInventoryLines = 0;
  const substitutedRanges: SubstitutionRange[] = [];

  for (const r of ranges) {
    const len = r.beforeEnd - r.beforeStart + 1;
    mappedLines += len;
    if (r.classification === 'substituted') {
      substitutedLines += len;
      substitutedRanges.push(r);
    } else if (r.classification === 'retained') {
      retainedLines += len;
    } else if (r.classification === 'uncovered') {
      uncoveredLines += len;
    } else if (r.classification === 'not_instrumented') {
      notInstrumentedLines += len;
    } else {
      incompleteInventoryLines += len;
    }
  }

  return Object.freeze({
    evidenceLevel: 'model_inferred',
    executionClaimed: false,
    renameInferenceClaimed: false,
    before: Object.freeze({
      binding: before.binding,
      inventoryComplete: before.inventoryComplete,
      inventoryTestIds: before.inventoryTestIds,
      reportTestIds: before.reportTestIds,
      coveredLines: beforeMap.summary.coveredLines,
    }),
    after: Object.freeze({
      binding: after.binding,
      inventoryComplete: after.inventoryComplete,
      inventoryTestIds: after.inventoryTestIds,
      reportTestIds: after.reportTestIds,
      coveredLines: afterMap.summary.coveredLines,
    }),
    summary: Object.freeze({
      mappedLines,
      beforeCoveredLines: beforeMap.summary.coveredLines,
      afterCoveredLines: afterMap.summary.coveredLines,
      totalCoveredLinesConstant: beforeMap.summary.coveredLines === afterMap.summary.coveredLines,
      substitutedLines,
      retainedLines,
      uncoveredLines,
      notInstrumentedLines,
      incompleteInventoryLines,
      inventoryComplete: allInventoriesComplete,
    }),
    ranges: Object.freeze(ranges),
    substitutedRanges: Object.freeze(substitutedRanges),
  });
}
