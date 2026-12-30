import { describe, expect, it } from 'vitest';
import {
  attributeTestpilotShardLines,
  type TestpilotShardAttribution,
} from '../src/testpilot-shard-attribution.js';
import {
  composeTestpilotReportShards,
  TestpilotShardProvenanceMismatchError,
  type ExpectedTestShard,
  type TestCoverageShard,
} from '../src/testpilot-report-shards.js';

const binding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };
const changes = [{ path: 'a.ts', lines: [{ start: 1, end: 6 }] }];
const expected = (testId: string, shardId: string, executionId = 'exec-1'): ExpectedTestShard => ({
  binding,
  testId,
  shardId,
  executionId,
});
const shard = (
  testId: string,
  shardId: string,
  content: string,
  options: Partial<TestCoverageShard> = {},
): TestCoverageShard => ({
  binding,
  testId,
  shardId,
  executionId: 'exec-1',
  attribution: 'per-test',
  format: 'lcov',
  provenance,
  bytes: Buffer.from(content),
  ...options,
});
const attribute = (
  inventory: readonly ExpectedTestShard[],
  shards: readonly TestCoverageShard[],
): TestpilotShardAttribution =>
  attributeTestpilotShardLines(
    composeTestpilotReportShards(binding, changes, inventory, shards),
    changes,
  );

describe('TestPilot shard changed-line attribution', () => {
  it('keeps every covering test across mixed formats and overlapping shards, with exact totals', () => {
    const xml =
      '<coverage><packages><package><classes><class filename="a.ts"><lines><line number="1" hits="1"/><line number="3" hits="0"/></lines></class></classes></package></packages></coverage>';
    const result = attribute(
      [expected('test-a', 'lcov'), expected('test-a', 'xml'), expected('test-b', 'b')],
      [
        shard('test-a', 'lcov', 'SF:a.ts\nDA:1,1\nDA:2,0\nend_of_record\n'),
        shard('test-a', 'xml', xml, { format: 'cobertura-xml' }),
        shard('test-b', 'b', 'SF:a.ts\nDA:1,2\nDA:3,0\nend_of_record\n'),
      ],
    );
    expect(result.binding).toEqual(binding);
    expect(result.complete).toBe(true);
    expect(result.files[0]).toEqual({
      path: 'a.ts',
      covered: [{ start: 1, end: 1, testIds: ['test-a', 'test-b'] }],
      unknown: [{ start: 2, end: 3 }],
      notInstrumented: [{ start: 4, end: 6 }],
    });
    expect(result.summary).toEqual({
      changedLines: 6,
      coveredLines: 1,
      unknownLines: 2,
      notInstrumentedLines: 3,
    });
  });

  it('confirms lack of instrumentation only when every complete expected test reports the file', () => {
    const result = attribute(
      [expected('a', '1'), expected('b', '1')],
      [
        shard('a', '1', 'SF:a.ts\nDA:1,1\nend_of_record\n'),
        shard('b', '1', 'SF:a.ts\nDA:1,0\nend_of_record\n'),
      ],
    );
    expect(result.files[0]).toEqual({
      path: 'a.ts',
      covered: [{ start: 1, end: 1, testIds: ['a'] }],
      unknown: [],
      notInstrumented: [{ start: 2, end: 6 }],
    });

    const allUninstrumented = attribute(
      [expected('a', '1'), expected('b', '1')],
      [
        shard('a', '1', 'SF:a.ts\nDA:1,1\nend_of_record\n'),
        shard('b', '1', 'SF:a.ts\nDA:1,1\nend_of_record\n'),
      ],
    );
    expect(allUninstrumented.files[0]?.notInstrumented).toEqual([{ start: 2, end: 6 }]);
    expect(allUninstrumented.summary).toEqual({
      changedLines: 6,
      coveredLines: 1,
      unknownLines: 0,
      notInstrumentedLines: 5,
    });
  });

  it('keeps missing shards, absent files, zero hits, and an empty inventory unknown', () => {
    const partial = attribute(
      [expected('a', 'present'), expected('a', 'missing')],
      [shard('a', 'present', 'SF:a.ts\nDA:1,0\nend_of_record\n')],
    );
    expect(partial.complete).toBe(false);
    expect(partial.files[0]?.covered).toEqual([]);
    expect(partial.files[0]?.unknown).toEqual([{ start: 1, end: 6 }]);
    expect(partial.files[0]?.notInstrumented).toEqual([]);

    const absent = attribute(
      [expected('a', '1'), expected('b', '1')],
      [
        shard('a', '1', 'SF:other.ts\nDA:1,1\nend_of_record\n'),
        shard('b', '1', 'SF:other.ts\nDA:1,1\nend_of_record\n'),
      ],
    );
    expect(absent.files[0]?.unknown).toEqual([{ start: 1, end: 6 }]);
    expect(absent.files[0]?.notInstrumented).toEqual([]);
    const empty = attribute([], []);
    expect(empty.files[0]?.unknown).toEqual([{ start: 1, end: 6 }]);
    expect(empty.files[0]?.notInstrumented).toEqual([]);
  });

  it('rejects incompatible execution IDs before attribution', () => {
    expect(() =>
      attribute(
        [expected('a', '1', 'exec-a')],
        [shard('a', '1', 'SF:a.ts\nDA:1,1\nend_of_record\n', { executionId: 'exec-b' })],
      ),
    ).toThrow(TestpilotShardProvenanceMismatchError);
  });
});
