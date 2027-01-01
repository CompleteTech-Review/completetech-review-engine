import { describe, expect, it } from 'vitest';
import {
  assessRaceWatchShardInventory,
  type RaceWatchShardIdentity,
  type RaceWatchShardReport,
} from '../src/racewatch-shard-inventory.js';
import type { RaceWatchDetectorReport } from '../src/racewatch-detector-pairs.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const pair = [
  { path: 'internal/cache.go', line: 18, column: 4, mode: 'write' as const },
  { path: 'internal/cache.go', line: 37, column: 9, mode: 'read' as const },
] as const;
const finding = {
  fingerprint: 'race-a',
  headSha: scope.headSha,
  evidenceLevel: 'static_tool' as const,
  accesses: pair,
};
const identity = (
  detector: RaceWatchShardIdentity['detector'] = 'go-race-detector',
  runId = 'run-1',
  shardId = 'shard-1',
): RaceWatchShardIdentity => ({ detector, runId, shardId });
const report = (
  accesses: RaceWatchDetectorReport['findings'][number]['accesses'] = [
    { source: 'build/cache.go', line: 37, column: 9, mode: 'read' as const },
    { source: 'build/cache.go', line: 18, column: 4, mode: 'write' as const },
  ],
  overrides: Partial<RaceWatchDetectorReport> = {},
): RaceWatchDetectorReport => ({
  ...scope,
  tool: 'go-race-detector' as const,
  independentlyAttested: true,
  processSucceeded: true,
  sourceMappings: { 'build/cache.go': 'internal/cache.go' },
  findings: [{ fingerprint: 'race-a', accesses }],
  ...overrides,
});
const shard = (id: RaceWatchShardIdentity, detectorReport = report()): RaceWatchShardReport => ({
  ...id,
  report: detectorReport,
});

describe('RaceWatch shard inventory', () => {
  it('assesses a complete reversed access pair', () => {
    const id = identity();
    const result = assessRaceWatchShardInventory(scope, [finding], {
      expected: [id],
      reports: [shard(id)],
    });
    expect(result.findings[0]?.evidenceLevel).toBe('test_reproduced');
  });

  it('does not promote from missing coverage or combine half matches across shards', () => {
    const first = identity('go-race-detector', 'run-1', 'left');
    const second = identity('go-race-detector', 'run-1', 'right');
    const leftHalf = report([
      { source: 'build/cache.go', line: 18, column: 4, mode: 'write' },
      { source: 'build/cache.go', line: 99, column: 1, mode: 'read' },
    ]);
    const rightHalf = report([
      { source: 'build/cache.go', line: 98, column: 1, mode: 'write' },
      { source: 'build/cache.go', line: 37, column: 9, mode: 'read' },
    ]);
    const split = assessRaceWatchShardInventory(scope, [finding], {
      expected: [first, second],
      reports: [shard(first, leftHalf), shard(second, rightHalf)],
    });
    expect(split.findings[0]?.evidenceLevel).toBe('static_tool');

    const missing = assessRaceWatchShardInventory(scope, [finding], {
      expected: [first, second],
      reports: [shard(first, report())],
    });
    expect(missing.findings[0]?.evidenceLevel).toBe('static_tool');
    expect(missing.card).toBe('RaceWatch observation availability is unknown.');
  });

  it('keys same-named shards independently across detector runs', () => {
    const go = identity('go-race-detector', 'go-run', '0');
    const tsan = identity('thread-sanitizer', 'tsan-run', '0');
    const emptyTsan = report([], { tool: 'thread-sanitizer', findings: [] });
    const result = assessRaceWatchShardInventory(scope, [finding], {
      expected: [go, tsan],
      reports: [shard(go), shard(tsan, emptyTsan)],
    });
    expect(result.findings[0]?.evidenceLevel).toBe('test_reproduced');
    expect(result.card).toBe('RaceWatch observations available.');
  });

  it('accepts reordered duplicate reports and rejects conflicting repeats', () => {
    const id = identity();
    const reversed = report([
      { source: 'build/cache.go', line: 18, column: 4, mode: 'write' },
      { source: 'build/cache.go', line: 37, column: 9, mode: 'read' },
    ]);
    expect(() =>
      assessRaceWatchShardInventory(scope, [finding], {
        expected: [id],
        reports: [shard(id), shard(id, reversed)],
      }),
    ).not.toThrow();
    expect(() =>
      assessRaceWatchShardInventory(scope, [finding], {
        expected: [id],
        reports: [shard(id), shard(id, report([], { findings: [] }))],
      }),
    ).toThrow();
  });

  it('rejects stale head reports', () => {
    const id = identity();
    expect(() =>
      assessRaceWatchShardInventory(scope, [finding], {
        expected: [id],
        reports: [shard(id, report(undefined, { headSha: 'b'.repeat(40) }))],
      }),
    ).toThrow();
  });

  it('counts a successful empty shard as covered while preserving no-observation messaging', () => {
    const id = identity();
    const result = assessRaceWatchShardInventory(scope, [], {
      expected: [id],
      reports: [shard(id, report([], { findings: [] }))],
    });
    expect(result.card).toBe('No RaceWatch observations available.');
  });
});
