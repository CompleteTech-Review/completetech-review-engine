import { indexChangedLines, type ChangedFile, type LineRange } from './changed-lines.js';
import { NormalizationError } from './sarif.js';
import type { TestpilotShardLineMap } from './testpilot-report-shards.js';

export interface TestpilotAttributedRange extends LineRange {
  readonly testIds: readonly string[];
}

export interface TestpilotShardAttribution {
  readonly binding: TestpilotShardLineMap['binding'];
  readonly complete: boolean;
  readonly summary: {
    readonly changedLines: number;
    readonly coveredLines: number;
    readonly unknownLines: number;
    readonly notInstrumentedLines: number;
  };
  readonly files: readonly {
    readonly path: string;
    readonly covered: readonly TestpilotAttributedRange[];
    readonly unknown: readonly LineRange[];
    readonly notInstrumented: readonly LineRange[];
  }[];
}

const MAX_ASSOCIATIONS = 100_000;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function union(ranges: readonly LineRange[]): LineRange[] {
  if (ranges.length === 0) return [];
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const result: LineRange[] = [{ ...sorted[0]! }];
  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i]!;
    const last = result[result.length - 1]!;
    if (next.start <= last.end + 1)
      result[result.length - 1] = { start: last.start, end: Math.max(last.end, next.end) };
    else result.push({ ...next });
  }
  return result;
}

function subtract(source: readonly LineRange[], excluded: readonly LineRange[]): LineRange[] {
  const result: LineRange[] = [];
  let exclusion = 0;
  for (const range of source) {
    let cursor = range.start;
    while (exclusion < excluded.length && excluded[exclusion]!.end < cursor) exclusion++;
    let current = exclusion;
    while (current < excluded.length && excluded[current]!.start <= range.end) {
      const cut = excluded[current]!;
      if (cut.start > cursor) result.push({ start: cursor, end: cut.start - 1 });
      cursor = Math.max(cursor, cut.end + 1);
      if (cursor > range.end) break;
      current++;
    }
    if (cursor <= range.end) result.push({ start: cursor, end: range.end });
  }
  return result;
}

function intersect(left: readonly LineRange[], right: readonly LineRange[]): LineRange[] {
  const result: LineRange[] = [];
  let j = 0;
  for (const range of left) {
    while (j < right.length && right[j]!.end < range.start) j++;
    for (let k = j; k < right.length && right[k]!.start <= range.end; k++) {
      const start = Math.max(range.start, right[k]!.start);
      const end = Math.min(range.end, right[k]!.end);
      if (start <= end) result.push({ start, end });
    }
  }
  return result;
}

function count(ranges: readonly LineRange[]): number {
  return ranges.reduce((total, range) => total + range.end - range.start + 1, 0);
}

/** Converts shard composition into conservative changed-line categories. */
export function attributeTestpilotShardLines(
  composed: TestpilotShardLineMap,
  changedFiles: readonly ChangedFile[],
): TestpilotShardAttribution {
  const changed = indexChangedLines(changedFiles);
  let associations = 0;
  const files = [...changed.keys()].sort(compare).map((path) => {
    const changedRanges = changed.get(path)!;
    const composedFile = composed.files.find((file) => file.path === path);
    if (!composedFile) throw new NormalizationError('invalid_input');
    const covered = intersect(
      changedRanges,
      composedFile.covered.map((range) => ({ start: range.start, end: range.end })),
    ).map((range) => ({
      ...range,
      testIds: composedFile.covered
        .filter((entry) => entry.start <= range.start && entry.end >= range.end)
        .flatMap((entry) => entry.testIds)
        .sort(compare),
    }));
    const coveredRanges = union(covered);
    let confirmed: LineRange[] = [];
    const expectedTests = composed.tests;
    if (expectedTests.length > 0) {
      const statuses = expectedTests.map((test) =>
        composedFile.tests.find((status) => status.testId === test.testId),
      );
      if (statuses.every((status) => status?.complete === true && status.reported === true)) {
        confirmed = union(statuses[0]!.notInstrumented);
        for (let i = 1; i < statuses.length && confirmed.length > 0; i++)
          confirmed = intersect(confirmed, union(statuses[i]!.notInstrumented));
      }
    }
    const notInstrumented = subtract(intersect(changedRanges, union(confirmed)), coveredRanges);
    const unknown = subtract(subtract(changedRanges, coveredRanges), notInstrumented);
    associations += covered.length + unknown.length + notInstrumented.length;
    if (associations > MAX_ASSOCIATIONS) throw new NormalizationError('size_limit');
    return { path, covered, unknown, notInstrumented };
  });
  const changedLines = files.reduce((total, file) => total + count(changed.get(file.path)!), 0);
  const coveredLines = files.reduce((total, file) => total + count(union(file.covered)), 0);
  const unknownLines = files.reduce((total, file) => total + count(file.unknown), 0);
  const notInstrumentedLines = files.reduce(
    (total, file) => total + count(file.notInstrumented),
    0,
  );
  return {
    binding: composed.binding,
    complete: composed.complete,
    summary: { changedLines, coveredLines, unknownLines, notInstrumentedLines },
    files,
  };
}
