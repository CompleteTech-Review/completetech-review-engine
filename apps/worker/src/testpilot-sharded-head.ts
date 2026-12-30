import {
  composeTestpilotReportShards,
  TestpilotBindingMismatchError,
  type ChangedFile,
  type ExpectedTestShard,
  type LineMapBinding,
  type LineRange,
  type TestCoverageShard,
} from '@ctr/evidence';

export interface TestpilotShardedBinding extends LineMapBinding {
  readonly installationId: number;
  readonly repositoryId: number;
}

export type ShardedCoverageSource = Readonly<{
  binding: TestpilotShardedBinding;
  expected: readonly ExpectedTestShard[];
  shards: readonly TestCoverageShard[];
}>;

export type TestpilotCoverageRange = {
  start: number;
  end: number;
  kind: 'covered' | 'unknown' | 'not_instrumented';
  testIds: readonly string[];
};

export type TestpilotCoverageUnavailable = {
  status: 'unavailable';
  reason: 'source_unavailable' | 'binding_mismatch' | 'invalid_data';
};

export type TestpilotProjectedCoverage =
  | {
      status: 'available';
      summary: { changedLines: number; coveredLines: number };
      files: readonly { path: string; ranges: readonly TestpilotCoverageRange[] }[];
    }
  | TestpilotCoverageUnavailable;

export interface ProjectableCoverageFile {
  readonly path: string;
  readonly covered: readonly (LineRange & { readonly testIds: readonly string[] })[];
  readonly entries: readonly {
    readonly reported: boolean;
    readonly notInstrumented: readonly LineRange[];
  }[];
}

/**
 * Projects mapped coverage ranges onto changed lines. Shared by both the
 * unsharded (`buildTestpilotLineMap`) and sharded (`composeTestpilotReportShards`)
 * coverage paths so identical inputs produce identical ranges.
 */
export function projectTestpilotCoverageFiles(
  changes: readonly ChangedFile[],
  files: readonly ProjectableCoverageFile[],
): readonly { path: string; ranges: readonly TestpilotCoverageRange[] }[] {
  return files.map((file) => {
    const events: {
      at: number;
      change?: number;
      covered?: readonly string[] | null;
      uninstrumented?: number;
    }[] = [];
    for (const change of changes.filter((item) => item.path === file.path))
      for (const range of change.lines)
        events.push({ at: range.start, change: 1 }, { at: range.end + 1, change: -1 });
    for (const range of file.covered)
      events.push(
        { at: range.start, covered: range.testIds },
        { at: range.end + 1, covered: null },
      );
    for (const entry of file.entries) {
      if (!entry.reported) continue;
      for (const range of entry.notInstrumented)
        events.push(
          { at: range.start, uninstrumented: 1 },
          { at: range.end + 1, uninstrumented: -1 },
        );
    }
    events.sort((a, b) => a.at - b.at);
    const ranges: TestpilotCoverageRange[] = [];
    let activeChanges = 0,
      uninstrumented = 0,
      covered: readonly string[] = [],
      previous = 0,
      i = 0;
    while (i < events.length) {
      const at = events[i]!.at;
      if (activeChanges > 0 && at > previous) {
        const kind = covered.length
          ? 'covered'
          : file.entries.length > 0 && uninstrumented === file.entries.length
            ? 'not_instrumented'
            : 'unknown';
        const ids = kind === 'covered' ? covered : [];
        const last = ranges.at(-1);
        if (
          last &&
          last.end + 1 === previous &&
          last.kind === kind &&
          last.testIds.length === ids.length &&
          last.testIds.every((id, index) => id === ids[index])
        )
          last.end = at - 1;
        else ranges.push({ start: previous, end: at - 1, kind, testIds: ids });
      }
      while (i < events.length && events[i]!.at === at) {
        const event = events[i++]!;
        activeChanges += event.change ?? 0;
        uninstrumented += event.uninstrumented ?? 0;
        if (event.covered !== undefined) covered = event.covered ?? [];
      }
      previous = at;
    }
    return { path: file.path, ranges };
  });
}

/**
 * Composes sharded per-test coverage reports against a caller-supplied trusted
 * expected shard inventory. Incomplete or conflicting shard sets return
 * unavailable coverage so callers can retain valid check observations.
 */
export function composeShardedTestpilotCoverage(
  binding: LineMapBinding,
  changes: readonly ChangedFile[],
  expected: readonly ExpectedTestShard[],
  shards: readonly TestCoverageShard[],
): TestpilotProjectedCoverage {
  try {
    const map = composeTestpilotReportShards(binding, changes, expected, shards);
    if (!map.complete) return { status: 'unavailable', reason: 'invalid_data' };
    const files = projectTestpilotCoverageFiles(
      changes,
      map.files.map((file) => ({
        path: file.path,
        covered: file.covered,
        entries: file.tests,
      })),
    );
    return {
      status: 'available',
      summary: {
        changedLines: map.summary.changedLines,
        coveredLines: map.summary.coveredLines,
      },
      files,
    };
  } catch (error) {
    return {
      status: 'unavailable',
      reason: error instanceof TestpilotBindingMismatchError ? 'binding_mismatch' : 'invalid_data',
    };
  }
}

/**
 * Builds a coverage source bound to a snapshotted trusted expected shard
 * inventory. Only the shard deliveries are read asynchronously; the expected
 * inventory is copied once at creation time and cannot be replaced by a
 * delivery payload or mutated by the caller afterwards.
 */
export function createTestpilotShardedCoverageSource(
  binding: TestpilotShardedBinding,
  expected: readonly ExpectedTestShard[],
  readShards: () => Promise<readonly TestCoverageShard[]>,
): () => Promise<ShardedCoverageSource> {
  const bindingSnapshot: TestpilotShardedBinding = {
    installationId: binding.installationId,
    repositoryId: binding.repositoryId,
    repository: binding.repository,
    head: binding.head,
  };
  const expectedSnapshot: readonly ExpectedTestShard[] = Array.isArray(expected)
    ? expected.map((entry) => ({
        binding: {
          repository: entry?.binding?.repository,
          head: entry?.binding?.head,
        },
        testId: entry?.testId,
        executionId: entry?.executionId,
        shardId: entry?.shardId,
      }))
    : expected;
  return async () => ({
    binding: bindingSnapshot,
    expected: expectedSnapshot,
    shards: await readShards(),
  });
}
