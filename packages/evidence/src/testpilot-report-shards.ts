import { types } from 'node:util';
import { indexChangedLines, type ChangedFile, type LineRange } from './changed-lines.js';
import { COVERAGE_MAX_BYTES, normalizeCoverage, type CoverageFormat } from './coverage.js';
import { NormalizationError, type TrustedToolProvenance } from './sarif.js';
import { TestpilotBindingMismatchError, type LineMapBinding } from './testpilot-line-map.js';

/** One shard entry in a caller-supplied, independently verified expected inventory. */
export interface ExpectedTestShard {
  readonly binding: LineMapBinding;
  readonly testId: string;
  readonly executionId: string;
  readonly shardId: string;
}

/** One independently attributed per-test coverage shard. Never inferred from file names or TN. */
export interface TestCoverageShard {
  readonly binding: LineMapBinding;
  readonly testId: string;
  readonly executionId: string;
  readonly shardId: string;
  readonly attribution: 'per-test';
  readonly format: CoverageFormat;
  readonly provenance: TrustedToolProvenance;
  readonly bytes: Uint8Array;
  readonly repositoryRoot?: string;
}

export interface MissingTestShard {
  readonly testId: string;
  readonly executionId: string;
  readonly shardId: string;
}

export interface TestShardStatus {
  readonly testId: string;
  readonly executionId: string;
  readonly complete: boolean;
  readonly expectedShardIds: readonly string[];
  readonly receivedShardIds: readonly string[];
  readonly missingShardIds: readonly string[];
}

export interface TestShardFileStatus {
  readonly testId: string;
  readonly executionId: string;
  readonly complete: boolean;
  readonly reported: boolean;
  readonly uncovered: readonly LineRange[];
  readonly notInstrumented: readonly LineRange[];
}

export interface ShardedCoveredRange extends LineRange {
  readonly testIds: readonly string[];
}

export interface ShardedMappedFile {
  readonly path: string;
  readonly covered: readonly ShardedCoveredRange[];
  readonly tests: readonly TestShardFileStatus[];
}

export interface ShardMapSummary {
  readonly changedLines: number;
  readonly coveredLines: number;
  readonly expectedShards: number;
  readonly receivedShards: number;
  readonly missingShards: number;
}

export interface TestpilotShardLineMap {
  readonly binding: LineMapBinding;
  readonly complete: boolean;
  readonly summary: ShardMapSummary;
  readonly tests: readonly TestShardStatus[];
  readonly missing: readonly MissingTestShard[];
  readonly files: readonly ShardedMappedFile[];
}

export type TestShardExclusivityStatus = 'complete' | 'uncertain_missing_shards';

export interface TestShardExclusiveFileRanges {
  readonly path: string;
  readonly exclusiveCovered: readonly LineRange[];
}

export interface TestShardExclusiveRanges {
  readonly shardId: string;
  readonly files: readonly TestShardExclusiveFileRanges[];
}

export interface TestExclusiveShardReport {
  readonly testId: string;
  readonly executionId: string;
  readonly complete: boolean;
  readonly exclusivityStatus: TestShardExclusivityStatus;
  readonly expectedShardIds: readonly string[];
  readonly receivedShardIds: readonly string[];
  readonly missingShardIds: readonly string[];
  readonly shards: readonly TestShardExclusiveRanges[];
}

export interface TestpilotShardExclusiveRangeMap {
  readonly binding: LineMapBinding;
  readonly complete: boolean;
  readonly lineMap: TestpilotShardLineMap;
  readonly tests: readonly TestExclusiveShardReport[];
}

/** Two entries for the same shard identity disagree on provenance, metadata, or content. */
export class TestpilotShardConflictError extends NormalizationError {
  constructor() {
    super('invalid_input');
    this.name = 'TestpilotShardConflictError';
  }
}

/** A shard's execution provenance does not match the expected inventory for its test. */
export class TestpilotShardProvenanceMismatchError extends NormalizationError {
  constructor() {
    super('invalid_input');
    this.name = 'TestpilotShardProvenanceMismatchError';
  }
}

const MAX_SHARDS = 64;
const MAX_WORK = 1_000_000;
const MAX_FILE_SHARDS = 100_000;
const MAX_ASSOCIATIONS = 100_000;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/#@+-]{0,255}$/u;

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function validId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

function validBinding(binding: LineMapBinding): boolean {
  return (
    !!binding &&
    typeof binding.repository === 'string' &&
    /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/u.test(binding.repository) &&
    typeof binding.head === 'string' &&
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(binding.head)
  );
}

function assertMatchingBinding(expected: LineMapBinding, candidate: LineMapBinding): void {
  if (!validBinding(candidate)) throw new NormalizationError('invalid_input');
  if (candidate.repository !== expected.repository || candidate.head !== expected.head)
    throw new TestpilotBindingMismatchError();
}

function shardKey(testId: string, shardId: string): string {
  return `${testId}\0${shardId}`;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameShardSnapshot(a: TestCoverageShard, b: TestCoverageShard): boolean {
  return (
    a.binding.repository === b.binding.repository &&
    a.binding.head === b.binding.head &&
    a.testId === b.testId &&
    a.executionId === b.executionId &&
    a.shardId === b.shardId &&
    a.format === b.format &&
    a.repositoryRoot === b.repositoryRoot &&
    a.provenance.toolName === b.provenance.toolName &&
    a.provenance.toolVersion === b.provenance.toolVersion &&
    a.provenance.tier === b.provenance.tier &&
    bytesEqual(a.bytes, b.bytes)
  );
}

function unionRanges(ranges: readonly LineRange[]): readonly LineRange[] {
  if (ranges.length === 0) return [];
  const sorted = [...ranges].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: LineRange[] = [sorted[0]!];
  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i]!;
    const last = merged[merged.length - 1]!;
    if (next.start <= last.end + 1)
      merged[merged.length - 1] = {
        start: last.start,
        end: next.end > last.end ? next.end : last.end,
      };
    else merged.push(next);
  }
  return merged;
}

function subtractRanges(
  source: readonly LineRange[],
  exclude: readonly LineRange[],
): readonly LineRange[] {
  if (source.length === 0 || exclude.length === 0) return source;
  const result: LineRange[] = [];
  let exIndex = 0;
  for (const range of source) {
    let cursor = range.start;
    while (exIndex < exclude.length && exclude[exIndex]!.end < cursor) exIndex++;
    while (exIndex < exclude.length && exclude[exIndex]!.start <= range.end) {
      const cut = exclude[exIndex]!;
      if (cut.start > cursor) result.push({ start: cursor, end: cut.start - 1 });
      if (cut.end >= range.end) {
        cursor = range.end + 1;
        break;
      }
      cursor = cut.end + 1;
      exIndex++;
    }
    if (cursor <= range.end) result.push({ start: cursor, end: range.end });
  }
  return result;
}

function boundedCount(input: readonly unknown[]): number {
  if (!Array.isArray(input)) throw new NormalizationError('invalid_input');
  const count = input.length;
  if (!Number.isSafeInteger(count) || count < 0) throw new NormalizationError('invalid_input');
  if (count > MAX_SHARDS) throw new NormalizationError('size_limit');
  return count;
}

/**
 * Composes independently attributed per-test coverage shards against a caller-supplied
 * expected shard inventory, normalizing each report through `normalizeCoverage`.
 */
type NormalizedShardEntry = {
  shardId: string;
  files: ReturnType<typeof normalizeCoverage>['files'];
};

function composeTestpilotReportShardsCore(
  binding: LineMapBinding,
  changedFiles: readonly ChangedFile[],
  expected: readonly ExpectedTestShard[],
  shards: readonly TestCoverageShard[],
): {
  lineMap: TestpilotShardLineMap;
  sortedPaths: readonly string[];
  normalizedByTest: Map<string, NormalizedShardEntry[]>;
} {
  const bindingSnapshot = { repository: binding?.repository, head: binding?.head };
  if (!validBinding(bindingSnapshot)) throw new NormalizationError('invalid_input');
  const expectedCount = boundedCount(expected);
  const shardCount = boundedCount(shards);

  const changes = indexChangedLines(changedFiles);
  let changedLines = 0;
  for (const ranges of changes.values())
    for (const range of ranges) {
      if (range.end >= Number.MAX_SAFE_INTEGER)
        throw new NormalizationError('invalid_changed_lines');
      changedLines += range.end - range.start + 1;
    }
  if (changedLines * shardCount > MAX_WORK || changes.size * shardCount > MAX_FILE_SHARDS)
    throw new NormalizationError('size_limit');
  const stableChanges: ChangedFile[] = [...changes].map(([path, lines]) => ({ path, lines }));

  const expectedByKey = new Map<string, ExpectedTestShard>();
  const expectedByTest = new Map<string, { executionId: string; shardIds: string[] }>();

  for (let index = 0; index < expectedCount; index++) {
    if (!Object.hasOwn(expected, index)) throw new NormalizationError('invalid_input');
    const entry = expected[index];
    if (!entry) throw new NormalizationError('invalid_input');
    const sourceBinding = entry.binding;
    const entryBinding = { repository: sourceBinding?.repository, head: sourceBinding?.head };
    assertMatchingBinding(bindingSnapshot, entryBinding);
    const { testId, executionId, shardId } = entry;
    if (!validId(testId) || !validId(executionId) || !validId(shardId))
      throw new NormalizationError('invalid_input');

    const key = shardKey(testId, shardId);
    const existing = expectedByKey.get(key);
    if (existing) {
      if (existing.executionId !== executionId) throw new TestpilotShardConflictError();
      throw new NormalizationError('invalid_input');
    }

    const testGroup = expectedByTest.get(testId);
    if (testGroup) {
      if (testGroup.executionId !== executionId) throw new TestpilotShardProvenanceMismatchError();
      testGroup.shardIds.push(shardId);
    } else {
      expectedByTest.set(testId, { executionId, shardIds: [shardId] });
    }
    expectedByKey.set(key, { binding: entryBinding, testId, executionId, shardId });
  }

  const receivedByKey = new Map<string, TestCoverageShard>();
  let totalBytes = 0;

  for (let index = 0; index < shardCount; index++) {
    if (!Object.hasOwn(shards, index)) throw new NormalizationError('invalid_input');
    const shard = shards[index];
    if (!shard) throw new NormalizationError('invalid_input');
    const sourceBinding = shard.binding;
    const shardBinding = { repository: sourceBinding?.repository, head: sourceBinding?.head };
    assertMatchingBinding(bindingSnapshot, shardBinding);

    const { testId, executionId, shardId, attribution, format, repositoryRoot } = shard;
    if (
      attribution !== 'per-test' ||
      !validId(testId) ||
      !validId(executionId) ||
      !validId(shardId)
    )
      throw new NormalizationError('invalid_input');

    const key = shardKey(testId, shardId);
    const expectedEntry = expectedByKey.get(key);
    if (!expectedEntry) throw new NormalizationError('invalid_input');
    if (expectedEntry.executionId !== executionId)
      throw new TestpilotShardProvenanceMismatchError();

    const reportBytes = shard.bytes;
    if (!types.isUint8Array(reportBytes)) throw new NormalizationError('invalid_input');
    const remaining = COVERAGE_MAX_BYTES - totalBytes;
    if (Reflect.get(Uint8Array.prototype, 'byteLength', reportBytes) > remaining)
      throw new NormalizationError('size_limit');
    const snapshot = new Uint8Array(reportBytes);
    if (snapshot.byteLength > remaining) throw new NormalizationError('size_limit');
    totalBytes += snapshot.byteLength;

    const sourceProvenance = shard.provenance;
    const provenance: TrustedToolProvenance = {
      toolName: sourceProvenance?.toolName,
      toolVersion: sourceProvenance?.toolVersion,
      tier: sourceProvenance?.tier,
    };

    const captured: TestCoverageShard = {
      binding: shardBinding,
      testId,
      executionId,
      shardId,
      attribution,
      format,
      provenance,
      bytes: snapshot,
      ...(repositoryRoot === undefined ? {} : { repositoryRoot }),
    };

    const prior = receivedByKey.get(key);
    if (prior) {
      if (!sameShardSnapshot(prior, captured)) throw new TestpilotShardConflictError();
      continue;
    }
    receivedByKey.set(key, captured);
  }

  const normalizedByTest = new Map<string, NormalizedShardEntry[]>();
  for (const shard of [...receivedByKey.values()].sort(
    (a, b) => compare(a.testId, b.testId) || compare(a.shardId, b.shardId),
  )) {
    const normalized = normalizeCoverage(shard.bytes, shard.provenance, stableChanges, {
      format: shard.format,
      ...(shard.repositoryRoot === undefined ? {} : { repositoryRoot: shard.repositoryRoot }),
    });
    let list = normalizedByTest.get(shard.testId);
    if (!list) {
      list = [];
      normalizedByTest.set(shard.testId, list);
    }
    list.push({ shardId: shard.shardId, files: normalized.files });
  }

  const sortedTestIds = [...expectedByTest.keys()].sort(compare);
  const missing: MissingTestShard[] = [];
  const tests: TestShardStatus[] = [];

  for (const testId of sortedTestIds) {
    const group = expectedByTest.get(testId)!;
    const expectedShardIds = [...group.shardIds].sort(compare);
    const receivedShardIds: string[] = [];
    const missingShardIds: string[] = [];
    for (const shardId of expectedShardIds) {
      if (receivedByKey.has(shardKey(testId, shardId))) receivedShardIds.push(shardId);
      else {
        missingShardIds.push(shardId);
        missing.push({ testId, executionId: group.executionId, shardId });
      }
    }
    tests.push({
      testId,
      executionId: group.executionId,
      complete: missingShardIds.length === 0,
      expectedShardIds,
      receivedShardIds,
      missingShardIds,
    });
  }

  const testComplete = new Map(tests.map((entry) => [entry.testId, entry.complete]));
  let coveredLines = 0;
  let associations = 0;
  function countAssociations(count: number): void {
    associations += count;
    if (associations > MAX_ASSOCIATIONS) throw new NormalizationError('size_limit');
  }

  const sortedPaths = [...changes.keys()].sort(compare);
  const files: ShardedMappedFile[] = sortedPaths.map((path, fileIndex) => {
    const changedRanges = changes.get(path)!;
    const events: { at: number; testId: string; add: boolean }[] = [];
    const testStatuses: TestShardFileStatus[] = [];

    for (const testId of sortedTestIds) {
      const group = expectedByTest.get(testId)!;
      const complete = testComplete.get(testId)!;
      const shardsForTest = normalizedByTest.get(testId) ?? [];

      let reported = false;
      const coveredParts: LineRange[] = [];
      const uncoveredParts: LineRange[] = [];

      for (const entry of shardsForTest) {
        const file = entry.files[fileIndex]!;
        if (!file.reported) continue;
        reported = true;
        for (const range of file.covered) coveredParts.push(range);
        for (const range of file.uncovered) uncoveredParts.push(range);
      }

      if (!reported) {
        testStatuses.push({
          testId,
          executionId: group.executionId,
          complete,
          reported: false,
          uncovered: [],
          notInstrumented: [],
        });
        continue;
      }

      const covered = unionRanges(coveredParts);
      const uncovered = subtractRanges(unionRanges(uncoveredParts), covered);
      const instrumented = unionRanges([...covered, ...uncovered]);
      const notInstrumented = subtractRanges(changedRanges, instrumented);

      countAssociations(uncovered.length + notInstrumented.length);
      for (const range of covered) {
        events.push(
          { at: range.start, testId, add: true },
          { at: range.end + 1, testId, add: false },
        );
      }

      testStatuses.push({
        testId,
        executionId: group.executionId,
        complete,
        reported: true,
        uncovered,
        notInstrumented,
      });
    }

    events.sort((a, b) => a.at - b.at || compare(a.testId, b.testId));
    const covered: ShardedCoveredRange[] = [];
    const active = new Set<string>();
    let previous = 0;
    let i = 0;
    while (i < events.length) {
      const at = events[i]!.at;
      if (active.size && at > previous) {
        countAssociations(active.size);
        covered.push({ start: previous, end: at - 1, testIds: [...active].sort(compare) });
        coveredLines += at - previous;
      }
      while (i < events.length && events[i]!.at === at) {
        const event = events[i++]!;
        if (event.add) active.add(event.testId);
        else active.delete(event.testId);
      }
      previous = at;
    }

    return { path, covered, tests: testStatuses };
  });

  return {
    lineMap: {
      binding: bindingSnapshot,
      complete: missing.length === 0,
      summary: {
        changedLines,
        coveredLines,
        expectedShards: expectedByKey.size,
        receivedShards: receivedByKey.size,
        missingShards: missing.length,
      },
      tests,
      missing,
      files,
    },
    sortedPaths,
    normalizedByTest,
  };
}

/**
 * Composes independently attributed per-test coverage shards against a caller-supplied
 * expected shard inventory, normalizing each report through `normalizeCoverage`.
 */
export function composeTestpilotReportShards(
  binding: LineMapBinding,
  changedFiles: readonly ChangedFile[],
  expected: readonly ExpectedTestShard[],
  shards: readonly TestCoverageShard[],
): TestpilotShardLineMap {
  return composeTestpilotReportShardsCore(binding, changedFiles, expected, shards).lineMap;
}

/**
 * Composes per-test coverage shards and reports changed line ranges covered exclusively
 * by a single received shard within each complete test execution.
 *
 * Missing expected shards are reported as `uncertain_missing_shards` and suppress
 * definitive exclusivity for that test until its inventory is complete.
 * This never infers a passing test or recommends dropping shards.
 */
export function analyzeTestpilotShardExclusiveRanges(
  binding: LineMapBinding,
  changedFiles: readonly ChangedFile[],
  expected: readonly ExpectedTestShard[],
  shards: readonly TestCoverageShard[],
): TestpilotShardExclusiveRangeMap {
  const { lineMap, sortedPaths, normalizedByTest } = composeTestpilotReportShardsCore(
    binding,
    changedFiles,
    expected,
    shards,
  );

  let intervalBudget = 0;
  let exclusiveAssociations = 0;
  function countIntervals(count: number): void {
    intervalBudget += count;
    if (intervalBudget > MAX_ASSOCIATIONS) throw new NormalizationError('size_limit');
  }
  function countExclusiveAssociations(count: number): void {
    exclusiveAssociations += count;
    if (exclusiveAssociations > MAX_ASSOCIATIONS) throw new NormalizationError('size_limit');
  }

  const tests: TestExclusiveShardReport[] = lineMap.tests.map((testStatus) => {
    const shardsForTest = normalizedByTest.get(testStatus.testId) ?? [];

    if (!testStatus.complete) {
      return {
        testId: testStatus.testId,
        executionId: testStatus.executionId,
        complete: false,
        exclusivityStatus: 'uncertain_missing_shards',
        expectedShardIds: testStatus.expectedShardIds,
        receivedShardIds: testStatus.receivedShardIds,
        missingShardIds: testStatus.missingShardIds,
        shards: shardsForTest.map((entry) => ({ shardId: entry.shardId, files: [] })),
      };
    }

    const filesByShard = new Map<string, TestShardExclusiveFileRanges[]>();
    for (const entry of shardsForTest) filesByShard.set(entry.shardId, []);

    for (let fileIndex = 0; fileIndex < sortedPaths.length; fileIndex++) {
      const path = sortedPaths[fileIndex]!;
      const events: { at: number; shardId: string; add: boolean }[] = [];

      for (const entry of shardsForTest) {
        const file = entry.files[fileIndex]!;
        if (!file.reported || file.covered.length === 0) continue;
        const merged = unionRanges(file.covered);
        countIntervals(merged.length);
        for (const range of merged) {
          if (range.end >= Number.MAX_SAFE_INTEGER)
            throw new NormalizationError('invalid_changed_lines');
          events.push(
            { at: range.start, shardId: entry.shardId, add: true },
            { at: range.end + 1, shardId: entry.shardId, add: false },
          );
        }
      }

      if (events.length === 0) continue;
      events.sort((a, b) => a.at - b.at || compare(a.shardId, b.shardId));

      const exclusiveByShard = new Map<string, LineRange[]>();
      const active = new Set<string>();
      let previous = 0;
      let i = 0;
      while (i < events.length) {
        const at = events[i]!.at;
        if (active.size === 1 && at > previous) {
          const [onlyShardId] = active;
          if (onlyShardId !== undefined) {
            let list = exclusiveByShard.get(onlyShardId);
            if (!list) {
              list = [];
              exclusiveByShard.set(onlyShardId, list);
            }
            const last = list[list.length - 1];
            if (last && previous <= last.end + 1) {
              list[list.length - 1] = { start: last.start, end: at - 1 };
            } else {
              countExclusiveAssociations(1);
              list.push({ start: previous, end: at - 1 });
            }
          }
        }
        while (i < events.length && events[i]!.at === at) {
          const event = events[i++]!;
          if (event.add) active.add(event.shardId);
          else active.delete(event.shardId);
        }
        previous = at;
      }

      for (const entry of shardsForTest) {
        const exclusiveCovered = exclusiveByShard.get(entry.shardId);
        if (exclusiveCovered && exclusiveCovered.length > 0) {
          filesByShard.get(entry.shardId)!.push({ path, exclusiveCovered });
        }
      }
    }

    return {
      testId: testStatus.testId,
      executionId: testStatus.executionId,
      complete: true,
      exclusivityStatus: 'complete',
      expectedShardIds: testStatus.expectedShardIds,
      receivedShardIds: testStatus.receivedShardIds,
      missingShardIds: testStatus.missingShardIds,
      shards: shardsForTest.map((entry) => ({
        shardId: entry.shardId,
        files: filesByShard.get(entry.shardId) ?? [],
      })),
    };
  });

  return {
    binding: lineMap.binding,
    complete: lineMap.complete,
    lineMap,
    tests,
  };
}
