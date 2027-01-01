import { indexChangedLines, type ChangedFile, type LineRange } from './changed-lines.js';
import { NormalizationError } from './sarif.js';
import {
  composeTestpilotReportShards,
  type ExpectedTestShard,
  type TestCoverageShard,
} from './testpilot-report-shards.js';
import type { LineMapBinding } from './testpilot-line-map.js';

export interface SuiteTestMembership {
  readonly suiteId: string;
  readonly testId: string;
  readonly executionId: string;
}
export interface SuiteWithdrawalRange extends LineRange {
  readonly remainingCoverage: 'partial' | 'none';
}
export interface SuiteWithdrawalFile {
  readonly path: string;
  readonly losses: readonly SuiteWithdrawalRange[];
  readonly preExisting: {
    readonly uncovered: readonly LineRange[];
    readonly notInstrumented: readonly LineRange[];
  };
}
export interface TestpilotSuiteWithdrawalImpact {
  readonly binding: LineMapBinding;
  readonly suiteId: string;
  readonly complete: boolean;
  readonly files: readonly SuiteWithdrawalFile[];
}

const identity = (testId: string, executionId: string): string => `${testId}\0${executionId}`;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Evaluates one caller-selected suite withdrawal from per-test joint coverage evidence. */
export function assessTestpilotSuiteWithdrawalImpact(
  binding: LineMapBinding,
  changedFiles: readonly ChangedFile[],
  expected: readonly ExpectedTestShard[],
  shards: readonly TestCoverageShard[],
  membership: readonly SuiteTestMembership[],
  suiteId: string,
): TestpilotSuiteWithdrawalImpact {
  if (typeof suiteId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/#@+-]{0,255}$/u.test(suiteId))
    throw new NormalizationError('invalid_input');
  const pairToInternal = new Map<string, string>();
  const testPairs = new Set<string>();
  for (const entry of expected) testPairs.add(identity(entry.testId, entry.executionId));
  const orderedPairs = [...testPairs].sort(compare);
  orderedPairs.forEach((key, index) => pairToInternal.set(key, `suite-test-${index}`));
  const memberByPair = new Map<string, string>();
  for (const item of membership) {
    if (
      !item ||
      typeof item.testId !== 'string' ||
      typeof item.executionId !== 'string' ||
      typeof item.suiteId !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._:/#@+-]{0,255}$/u.test(item.suiteId)
    )
      throw new NormalizationError('invalid_input');
    const key = identity(item.testId, item.executionId);
    if (!testPairs.has(key) || memberByPair.has(key)) throw new NormalizationError('invalid_input');
    memberByPair.set(key, item.suiteId);
  }
  if (memberByPair.size !== testPairs.size) throw new NormalizationError('invalid_input');
  const remapExpected = expected.map((entry) => ({
    ...entry,
    testId: pairToInternal.get(identity(entry.testId, entry.executionId))!,
  }));
  const remapShards = shards.map((entry) => ({
    ...entry,
    testId: pairToInternal.get(identity(entry.testId, entry.executionId))!,
  }));
  const composed = composeTestpilotReportShards(binding, changedFiles, remapExpected, remapShards);
  const completeByPair = new Map(composed.tests.map((test) => [test.testId, test.complete]));
  const changes = indexChangedLines(changedFiles);
  const files = composed.files.map((file) => {
    const events: {
      at: number;
      suiteComplete: number;
      outsideComplete: number;
      outsideAny: number;
    }[] = [];
    for (const range of file.covered) {
      for (const internalId of range.testIds) {
        const pair = orderedPairs[Number(internalId.slice('suite-test-'.length))]!;
        const isSuite = memberByPair.get(pair) === suiteId;
        const isComplete = completeByPair.get(internalId)!;
        const fields = isSuite ? (isComplete ? [1, 0, 0] : [0, 0, 0]) : [0, isComplete ? 1 : 0, 1];
        events.push({
          at: range.start,
          suiteComplete: fields[0]!,
          outsideComplete: fields[1]!,
          outsideAny: fields[2]!,
        });
        events.push({
          at: range.end + 1,
          suiteComplete: -fields[0]!,
          outsideComplete: -fields[1]!,
          outsideAny: -fields[2]!,
        });
      }
    }
    events.sort((a, b) => a.at - b.at);
    const losses: SuiteWithdrawalRange[] = [];
    let suiteHits = 0;
    let outsideComplete = 0;
    let outsideAny = 0;
    let prior = 0;
    let i = 0;
    while (i < events.length) {
      const at = events[i]!.at;
      if (suiteHits > 0 && outsideComplete === 0 && at > prior) {
        const next = {
          start: prior,
          end: at - 1,
          remainingCoverage: outsideAny > 0 ? ('partial' as const) : ('none' as const),
        };
        const last = losses.at(-1);
        if (
          last &&
          last.end + 1 === next.start &&
          last.remainingCoverage === next.remainingCoverage
        )
          losses[losses.length - 1] = { ...last, end: next.end };
        else losses.push(next);
      }
      while (i < events.length && events[i]!.at === at) {
        suiteHits += events[i]!.suiteComplete;
        outsideComplete += events[i]!.outsideComplete;
        outsideAny += events[i]!.outsideAny;
        i++;
      }
      prior = at;
    }
    // A hit interval can extend only across reported coverage. Clamp defensively to changed intervals.
    const changed = changes.get(file.path) ?? [];
    const bounded = losses.flatMap((loss) =>
      changed.flatMap((range) => {
        const start = Math.max(loss.start, range.start);
        const end = Math.min(loss.end, range.end);
        return start <= end ? [{ ...loss, start, end }] : [];
      }),
    );
    const priorFile = file;
    const uncovered: LineRange[] = [];
    const notInstrumented: LineRange[] = [];
    for (const test of priorFile.tests) {
      if (test.reported) uncovered.push(...test.uncovered);
    }
    const coveredUnion = file.covered.map(({ start, end }) => ({ start, end }));
    const merge = (ranges: LineRange[]): LineRange[] => {
      const sorted = ranges.sort((a, b) => a.start - b.start);
      const result: LineRange[] = [];
      for (const r of sorted) {
        const last = result.at(-1);
        if (last && r.start <= last.end + 1)
          result[result.length - 1] = { start: last.start, end: Math.max(last.end, r.end) };
        else result.push(r);
      }
      return result;
    };
    const subtract = (src: readonly LineRange[], cuts: readonly LineRange[]): LineRange[] => {
      const result: LineRange[] = [];
      for (const range of src) {
        let cursor = range.start;
        for (const cut of cuts) {
          if (cut.end < cursor || cut.start > range.end) continue;
          if (cut.start > cursor) result.push({ start: cursor, end: cut.start - 1 });
          cursor = Math.max(cursor, cut.end + 1);
        }
        if (cursor <= range.end) result.push({ start: cursor, end: range.end });
      }
      return result;
    };
    const noHit = subtract(changed, coveredUnion);
    const uncoveredRanges = subtract(merge(uncovered), coveredUnion);
    notInstrumented.push(...subtract(noHit, uncoveredRanges));
    return {
      path: file.path,
      losses: bounded,
      preExisting: { uncovered: uncoveredRanges, notInstrumented: merge(notInstrumented) },
    };
  });
  return { binding: composed.binding, suiteId, complete: composed.complete, files };
}
