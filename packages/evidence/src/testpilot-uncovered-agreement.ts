import { indexChangedLines, type ChangedFile, type LineRange } from './changed-lines.js';
import { NormalizationError } from './sarif.js';
import {
  buildTestpilotLineMap,
  type LineMapBinding,
  type TestCoverageReport,
} from './testpilot-line-map.js';

/** Matches the association limit enforced by `buildTestpilotLineMap`. */
const UNCOVERED_AGREEMENT_MAX_ASSOCIATIONS = 100_000;

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export type UncoveredAgreementKind =
  'unanimous_zero_hit' | 'partial_zero_hit' | 'instrumentation_gap' | 'no_reports';

export interface UncoveredAgreementRange extends LineRange {
  readonly agreement: UncoveredAgreementKind;
  readonly zeroHitTestIds: readonly string[];
  readonly absentFileTestIds: readonly string[];
  readonly uninstrumentedTestIds: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface UncoveredAgreementFile {
  readonly path: string;
  readonly ranges: readonly UncoveredAgreementRange[];
}

export interface UncoveredAgreementSummary {
  readonly changedLines: number;
  readonly coveredLines: number;
  readonly uncoveredLines: number;
  readonly unanimousZeroHitLines: number;
  readonly partialZeroHitLines: number;
  readonly instrumentationGapLines: number;
  readonly noReportsLines: number;
  readonly changedFiles: number;
  readonly tests: number;
  readonly evidenceLevel: 'model_inferred';
}

export interface TestpilotUncoveredAgreement {
  readonly binding: LineMapBinding;
  readonly evidenceLevel: 'model_inferred';
  readonly summary: UncoveredAgreementSummary;
  readonly files: readonly UncoveredAgreementFile[];
}

interface MutableUncoveredAgreementRange {
  readonly start: number;
  end: number;
  readonly agreement: UncoveredAgreementKind;
  readonly zeroHitTestIds: readonly string[];
  readonly absentFileTestIds: readonly string[];
  readonly uninstrumentedTestIds: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

type SweepEvent =
  | { readonly at: number; readonly kind: 'changed' | 'covered'; readonly add: boolean }
  | {
      readonly at: number;
      readonly kind: 'zero' | 'uninstrumented';
      readonly add: boolean;
      readonly testId: string;
    };

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function classifyAgreement(totalTests: number, zeroHitCount: number): UncoveredAgreementKind {
  if (totalTests === 0) return 'no_reports';
  if (zeroHitCount === totalTests) return 'unanimous_zero_hit';
  if (zeroHitCount > 0) return 'partial_zero_hit';
  return 'instrumentation_gap';
}

/**
 * Partitions uncovered changed lines from `buildTestpilotLineMap` by exact per-test
 * attribution: explicit zero hits, absent files and uninstrumented lines.
 *
 * Uses a sweep-line over interval boundaries rather than expanding files into
 * individual lines. Covered lines are excluded from the output ranges and counted
 * only in `summary.coveredLines` so callers can verify the exact partition of
 * `summary.changedLines`. Adjacent uncovered ranges are coalesced only when their
 * agreement category and all three test-ID lists match exactly.
 *
 * All binding, provenance, attribution, byte-size and work-limit validation is
 * preserved via `buildTestpilotLineMap`, and every output carries the
 * `model_inferred` ceiling. This helper never infers test failures or invokes Checks.
 */
export function buildTestpilotUncoveredAgreement(
  binding: LineMapBinding,
  changedFiles: readonly ChangedFile[],
  reports: readonly TestCoverageReport[],
): TestpilotUncoveredAgreement {
  const changes = indexChangedLines(changedFiles);
  const stableChanges: ChangedFile[] = [...changes].map(([path, lines]) => ({ path, lines }));
  const lineMap = buildTestpilotLineMap(binding, stableChanges, reports);

  let associations = 0;
  let uncoveredLines = 0;
  let unanimousZeroHitLines = 0;
  let partialZeroHitLines = 0;
  let instrumentationGapLines = 0;
  let noReportsLines = 0;

  function countAssociations(count: number): void {
    associations += count;
    if (associations > UNCOVERED_AGREEMENT_MAX_ASSOCIATIONS)
      throw new NormalizationError('size_limit');
  }

  const files: UncoveredAgreementFile[] = lineMap.files.map((file) => {
    const changedRanges = changes.get(file.path) ?? [];
    const totalTests = file.reports.length;
    const absentFileTestIds = file.reports
      .filter((report) => !report.reported)
      .map((report) => report.testId);

    const events: SweepEvent[] = [];
    for (const range of changedRanges) {
      events.push(
        { at: range.start, kind: 'changed', add: true },
        { at: range.end + 1, kind: 'changed', add: false },
      );
    }
    for (const range of file.covered) {
      events.push(
        { at: range.start, kind: 'covered', add: true },
        { at: range.end + 1, kind: 'covered', add: false },
      );
    }
    for (const report of file.reports) {
      if (!report.reported) continue;
      for (const range of report.uncovered) {
        events.push(
          { at: range.start, kind: 'zero', add: true, testId: report.testId },
          { at: range.end + 1, kind: 'zero', add: false, testId: report.testId },
        );
      }
      for (const range of report.notInstrumented) {
        events.push(
          { at: range.start, kind: 'uninstrumented', add: true, testId: report.testId },
          { at: range.end + 1, kind: 'uninstrumented', add: false, testId: report.testId },
        );
      }
    }
    events.sort((a, b) => a.at - b.at);

    const ranges: MutableUncoveredAgreementRange[] = [];
    let changedDepth = 0;
    let coveredDepth = 0;
    const activeZero = new Set<string>();
    const activeUninstrumented = new Set<string>();
    let previous = 0;
    let index = 0;

    while (index < events.length) {
      const at = events[index]!.at;
      if (changedDepth > 0 && coveredDepth === 0 && at > previous) {
        const start = previous;
        const end = at - 1;
        const length = end - start + 1;
        const zeroHitTestIds = [...activeZero].sort(compare);
        const uninstrumentedTestIds = [...activeUninstrumented].sort(compare);
        const agreement = classifyAgreement(totalTests, zeroHitTestIds.length);

        uncoveredLines += length;
        if (agreement === 'unanimous_zero_hit') unanimousZeroHitLines += length;
        else if (agreement === 'partial_zero_hit') partialZeroHitLines += length;
        else if (agreement === 'instrumentation_gap') instrumentationGapLines += length;
        else noReportsLines += length;

        const last = ranges.at(-1);
        if (
          last &&
          last.end + 1 === start &&
          last.agreement === agreement &&
          sameIds(last.zeroHitTestIds, zeroHitTestIds) &&
          sameIds(last.absentFileTestIds, absentFileTestIds) &&
          sameIds(last.uninstrumentedTestIds, uninstrumentedTestIds)
        ) {
          last.end = end;
        } else {
          countAssociations(
            Math.max(
              1,
              zeroHitTestIds.length + absentFileTestIds.length + uninstrumentedTestIds.length,
            ),
          );
          ranges.push({
            start,
            end,
            agreement,
            zeroHitTestIds,
            absentFileTestIds,
            uninstrumentedTestIds,
            evidenceLevel: 'model_inferred',
          });
        }
      }

      while (index < events.length && events[index]!.at === at) {
        const event = events[index++]!;
        switch (event.kind) {
          case 'changed':
            changedDepth += event.add ? 1 : -1;
            break;
          case 'covered':
            coveredDepth += event.add ? 1 : -1;
            break;
          case 'zero':
            if (event.add) activeZero.add(event.testId);
            else activeZero.delete(event.testId);
            break;
          case 'uninstrumented':
            if (event.add) activeUninstrumented.add(event.testId);
            else activeUninstrumented.delete(event.testId);
            break;
        }
      }
      previous = at;
    }

    return { path: file.path, ranges };
  });

  return {
    binding: lineMap.binding,
    evidenceLevel: 'model_inferred',
    summary: {
      changedLines: lineMap.summary.changedLines,
      coveredLines: lineMap.summary.coveredLines,
      uncoveredLines,
      unanimousZeroHitLines,
      partialZeroHitLines,
      instrumentationGapLines,
      noReportsLines,
      changedFiles: lineMap.files.length,
      tests: lineMap.files[0]?.reports.length ?? reports.length,
      evidenceLevel: 'model_inferred',
    },
    files,
  };
}
