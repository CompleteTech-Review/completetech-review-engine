import { describe, expect, it } from 'vitest';
import { TestpilotBindingMismatchError, type LineMapBinding } from '../src/testpilot-line-map.js';
import type { TestpilotHunkFile } from '../src/testpilot-hunk-attribution.js';
import {
  TestpilotShardConflictError,
  TestpilotShardProvenanceMismatchError,
  type ExpectedTestShard,
  type TestCoverageShard,
} from '../src/testpilot-report-shards.js';
import { buildTestpilotShardCoverageConfidence } from '../src/testpilot-shard-coverage-confidence.js';
import { buildTestpilotShardedHunkConfidence } from '../src/testpilot-sharded-hunk-confidence.js';

const binding: LineMapBinding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };

const expectedShard = (
  testId: string,
  shardId: string,
  executionId = 'exec-1',
  overrideBinding: LineMapBinding = binding,
): ExpectedTestShard => ({
  binding: overrideBinding,
  testId,
  executionId,
  shardId,
});

const shard = (
  testId: string,
  shardId: string,
  content: string,
  overrides: Partial<TestCoverageShard> = {},
): TestCoverageShard => ({
  binding,
  testId,
  executionId: 'exec-1',
  shardId,
  attribution: 'per-test',
  format: 'lcov',
  provenance,
  bytes: Buffer.from(content),
  ...overrides,
});

const coberturaDoc = (
  files: readonly { filePath: string; lines: readonly { line: number; hits: number }[] }[],
): string =>
  `<coverage><packages><package><classes>${files
    .map(
      ({ filePath, lines }) =>
        `<class filename="${filePath}"><lines>${lines
          .map(({ line, hits }) => `<line number="${line}" hits="${hits}"/>`)
          .join('')}</lines></class>`,
    )
    .join('')}</classes></package></packages></coverage>`;

describe('TestPilot sharded hunk confidence', () => {
  it('intersects mixed LCOV and Cobertura confidence ranges with adjacent hunks and reconciles with file summary', () => {
    const hunkFiles: TestpilotHunkFile[] = [
      {
        path: 'src/a.ts',
        hunks: [
          { id: 'hunk-1', start: 1, end: 2 },
          { id: 'hunk-2', start: 3, end: 4 },
          { id: 'hunk-3', start: 5, end: 6 },
          { id: 'hunk-4', start: 7, end: 8 },
        ],
      },
      {
        path: 'src/b.ts',
        hunks: [{ id: 'hunk-1', start: 1, end: 3 }],
      },
    ];
    const lineFiles = hunkFiles.map(({ path, hunks }) => ({ path, lines: hunks }));

    const expected = [
      expectedShard('test-complete', 's-lcov', 'exec-c'),
      expectedShard('test-complete', 's-cob', 'exec-c'),
      expectedShard('test-incomplete', 's-1', 'exec-i'),
      expectedShard('test-incomplete', 's-2', 'exec-i'),
    ];

    // src/a.ts:
    //   1: incomplete only (hunk-1)
    //   2: complete + incomplete (hunk-1) -> mixed hunk (1 complete, 1 incomplete-only)
    //   3: complete + incomplete (hunk-2)
    //   4: complete only (hunk-2) -> complete_test_covered hunk
    //   5: incomplete only (hunk-3)
    //   6: zero-hit (hunk-3) -> incomplete_tests_only hunk (1 incomplete-only, 1 unobserved)
    //   7: zero-hit (hunk-4)
    //   8: uninstrumented (hunk-4) -> no_observed_hits hunk (2 unobserved)
    // src/b.ts:
    //   1: complete only
    //   2: zero-hit
    //   3: uninstrumented
    const lcovComplete = shard(
      'test-complete',
      's-lcov',
      'SF:src/a.ts\nDA:2,1\nDA:3,1\nDA:6,0\nend_of_record\n',
      { executionId: 'exec-c' },
    );
    const cobComplete = shard(
      'test-complete',
      's-cob',
      coberturaDoc([
        {
          filePath: 'src/a.ts',
          lines: [
            { line: 3, hits: 3 },
            { line: 4, hits: 2 },
            { line: 7, hits: 0 },
          ],
        },
        {
          filePath: 'src/b.ts',
          lines: [
            { line: 1, hits: 1 },
            { line: 2, hits: 0 },
          ],
        },
      ]),
      { executionId: 'exec-c', format: 'cobertura-xml' },
    );
    const incompleteShard = shard(
      'test-incomplete',
      's-1',
      'SF:src/a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:5,1\nDA:6,0\nend_of_record\n',
      { executionId: 'exec-i' },
    );
    const shards = [lcovComplete, cobComplete, incompleteShard];

    const fileConfidence = buildTestpilotShardCoverageConfidence(
      binding,
      lineFiles,
      expected,
      shards,
    );
    const result = buildTestpilotShardedHunkConfidence(binding, hunkFiles, expected, shards);

    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.binding).toEqual(binding);
    expect(result.complete).toBe(false);
    expect(result.tests).toEqual(fileConfidence.tests);
    expect(result.missing).toEqual([
      { testId: 'test-incomplete', executionId: 'exec-i', shardId: 's-2' },
    ]);
    expect(result.summary).toEqual({
      ...fileConfidence.summary,
      unobservedLines: 5,
    });
    expect(
      result.summary.completeTestCoveredLines +
        result.summary.incompleteOnlyCoveredLines +
        result.summary.unobservedLines,
    ).toBe(result.summary.changedLines);

    expect(result.files).toEqual([
      {
        path: 'src/a.ts',
        changedLines: 8,
        coveredLines: 5,
        completeTestCoveredLines: 3,
        incompleteOnlyCoveredLines: 2,
        unobservedLines: 3,
        hunks: [
          {
            id: 'hunk-1',
            start: 1,
            end: 2,
            confidence: 'mixed',
            hasIncompleteOnlyCoverage: true,
            changedLines: 2,
            coveredLines: 2,
            completeTestCoveredLines: 1,
            incompleteOnlyCoveredLines: 1,
            unobservedLines: 0,
            completeTestIds: ['test-complete'],
            incompleteTestIds: ['test-incomplete'],
            ranges: [
              {
                start: 1,
                end: 1,
                confidence: 'incomplete_tests_only',
                completeTestIds: [],
                incompleteTestIds: ['test-incomplete'],
              },
              {
                start: 2,
                end: 2,
                confidence: 'complete_test_covered',
                completeTestIds: ['test-complete'],
                incompleteTestIds: ['test-incomplete'],
              },
            ],
          },
          {
            id: 'hunk-2',
            start: 3,
            end: 4,
            confidence: 'complete_test_covered',
            hasIncompleteOnlyCoverage: false,
            changedLines: 2,
            coveredLines: 2,
            completeTestCoveredLines: 2,
            incompleteOnlyCoveredLines: 0,
            unobservedLines: 0,
            completeTestIds: ['test-complete'],
            incompleteTestIds: ['test-incomplete'],
            ranges: [
              {
                start: 3,
                end: 3,
                confidence: 'complete_test_covered',
                completeTestIds: ['test-complete'],
                incompleteTestIds: ['test-incomplete'],
              },
              {
                start: 4,
                end: 4,
                confidence: 'complete_test_covered',
                completeTestIds: ['test-complete'],
                incompleteTestIds: [],
              },
            ],
          },
          {
            id: 'hunk-3',
            start: 5,
            end: 6,
            confidence: 'incomplete_tests_only',
            hasIncompleteOnlyCoverage: true,
            changedLines: 2,
            coveredLines: 1,
            completeTestCoveredLines: 0,
            incompleteOnlyCoveredLines: 1,
            unobservedLines: 1,
            completeTestIds: [],
            incompleteTestIds: ['test-incomplete'],
            ranges: [
              {
                start: 5,
                end: 5,
                confidence: 'incomplete_tests_only',
                completeTestIds: [],
                incompleteTestIds: ['test-incomplete'],
              },
            ],
          },
          {
            id: 'hunk-4',
            start: 7,
            end: 8,
            confidence: 'no_observed_hits',
            hasIncompleteOnlyCoverage: false,
            changedLines: 2,
            coveredLines: 0,
            completeTestCoveredLines: 0,
            incompleteOnlyCoveredLines: 0,
            unobservedLines: 2,
            completeTestIds: [],
            incompleteTestIds: [],
            ranges: [],
          },
        ],
      },
      {
        path: 'src/b.ts',
        changedLines: 3,
        coveredLines: 1,
        completeTestCoveredLines: 1,
        incompleteOnlyCoveredLines: 0,
        unobservedLines: 2,
        hunks: [
          {
            id: 'hunk-1',
            start: 1,
            end: 3,
            confidence: 'complete_test_covered',
            hasIncompleteOnlyCoverage: false,
            changedLines: 3,
            coveredLines: 1,
            completeTestCoveredLines: 1,
            incompleteOnlyCoveredLines: 0,
            unobservedLines: 2,
            completeTestIds: ['test-complete'],
            incompleteTestIds: [],
            ranges: [
              {
                start: 1,
                end: 1,
                confidence: 'complete_test_covered',
                completeTestIds: ['test-complete'],
                incompleteTestIds: [],
              },
            ],
          },
        ],
      },
    ]);

    for (let i = 0; i < result.files.length; i++) {
      const hunkFile = result.files[i]!;
      const confFile = fileConfidence.files[i]!;
      expect(hunkFile.path).toBe(confFile.path);
      expect(hunkFile.coveredLines).toBe(confFile.coveredLines);
      expect(hunkFile.completeTestCoveredLines).toBe(confFile.completeTestCoveredLines);
      expect(hunkFile.incompleteOnlyCoveredLines).toBe(confFile.incompleteOnlyCoveredLines);
      expect(hunkFile.hunks.reduce((sum, hunk) => sum + hunk.completeTestCoveredLines, 0)).toBe(
        confFile.completeTestCoveredLines,
      );
      expect(hunkFile.hunks.reduce((sum, hunk) => sum + hunk.incompleteOnlyCoveredLines, 0)).toBe(
        confFile.incompleteOnlyCoveredLines,
      );
      expect(hunkFile.hunks.reduce((sum, hunk) => sum + hunk.unobservedLines, 0)).toBe(
        hunkFile.unobservedLines,
      );
    }
  });

  it('deduplicates duplicate shard deliveries and duplicate hits while rejecting conflicts', () => {
    const hunkFiles: TestpilotHunkFile[] = [
      { path: 'a.ts', hunks: [{ id: 'h-1', start: 1, end: 3 }] },
    ];
    const expected = [
      expectedShard('test-a', 'shard-1', 'exec-a'),
      expectedShard('test-a', 'shard-2', 'exec-a'),
    ];
    const s1 = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,2\nDA:2,5\nend_of_record\n', {
      executionId: 'exec-a',
    });
    const duplicate = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,2\nDA:2,5\nend_of_record\n', {
      executionId: 'exec-a',
    });

    const result = buildTestpilotShardedHunkConfidence(binding, hunkFiles, expected, [
      s1,
      duplicate,
    ]);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.complete).toBe(false);
    expect(result.summary.receivedShards).toBe(1);
    expect(result.summary.missingShards).toBe(1);
    expect(result.files[0]?.hunks[0]).toMatchObject({
      confidence: 'incomplete_tests_only',
      hasIncompleteOnlyCoverage: true,
      changedLines: 3,
      coveredLines: 2,
      completeTestCoveredLines: 0,
      incompleteOnlyCoveredLines: 2,
      unobservedLines: 1,
      completeTestIds: [],
      incompleteTestIds: ['test-a'],
    });

    const conflicting = shard('test-a', 'shard-1', 'SF:a.ts\nDA:1,0\nDA:2,5\nend_of_record\n', {
      executionId: 'exec-a',
    });
    expect(() =>
      buildTestpilotShardedHunkConfidence(binding, hunkFiles, expected, [s1, conflicting]),
    ).toThrow(TestpilotShardConflictError);
  });

  it('keeps absent-shard hunks unobserved without inferring failure', () => {
    const hunkFiles: TestpilotHunkFile[] = [
      { path: 'a.ts', hunks: [{ id: 'h-1', start: 1, end: 3 }] },
    ];
    const expected = [expectedShard('test-a', 'shard-1', 'exec-a')];

    const result = buildTestpilotShardedHunkConfidence(binding, hunkFiles, expected, []);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.complete).toBe(false);
    expect(result.missing).toEqual([
      { testId: 'test-a', executionId: 'exec-a', shardId: 'shard-1' },
    ]);
    expect(result.summary).toMatchObject({
      changedLines: 3,
      coveredLines: 0,
      completeTestCoveredLines: 0,
      incompleteOnlyCoveredLines: 0,
      unobservedLines: 3,
      expectedShards: 1,
      receivedShards: 0,
      missingShards: 1,
      completeTests: 0,
      incompleteTests: 1,
    });
    expect(result.files[0]?.hunks[0]).toEqual({
      id: 'h-1',
      start: 1,
      end: 3,
      confidence: 'no_observed_hits',
      hasIncompleteOnlyCoverage: false,
      changedLines: 3,
      coveredLines: 0,
      completeTestCoveredLines: 0,
      incompleteOnlyCoveredLines: 0,
      unobservedLines: 3,
      completeTestIds: [],
      incompleteTestIds: [],
      ranges: [],
    });
    expect(JSON.stringify(result)).not.toMatch(/fail/i);
  });

  it('keeps a complete test overlapping an incomplete test classified as complete_test_covered', () => {
    const hunkFiles: TestpilotHunkFile[] = [
      {
        path: 'a.ts',
        hunks: [
          { id: 'h-1', start: 1, end: 2 },
          { id: 'h-2', start: 3, end: 4 },
        ],
      },
    ];
    const expected = [
      expectedShard('test-complete', 's-1', 'exec-c'),
      expectedShard('test-partial', 's-1', 'exec-p'),
      expectedShard('test-partial', 's-2', 'exec-p'),
    ];
    const completeShard = shard(
      'test-complete',
      's-1',
      'SF:a.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:4,1\nend_of_record\n',
      { executionId: 'exec-c' },
    );
    const partialShard = shard('test-partial', 's-1', 'SF:a.ts\nDA:2,1\nDA:3,1\nend_of_record\n', {
      executionId: 'exec-p',
    });

    const result = buildTestpilotShardedHunkConfidence(binding, hunkFiles, expected, [
      completeShard,
      partialShard,
    ]);
    expect(result.complete).toBe(false);
    expect(result.missing).toEqual([
      { testId: 'test-partial', executionId: 'exec-p', shardId: 's-2' },
    ]);
    expect(
      result.files[0]?.hunks.map((h) => ({
        id: h.id,
        confidence: h.confidence,
        hasIncompleteOnlyCoverage: h.hasIncompleteOnlyCoverage,
        completeTestCoveredLines: h.completeTestCoveredLines,
        incompleteOnlyCoveredLines: h.incompleteOnlyCoveredLines,
        completeTestIds: h.completeTestIds,
        incompleteTestIds: h.incompleteTestIds,
      })),
    ).toEqual([
      {
        id: 'h-1',
        confidence: 'complete_test_covered',
        hasIncompleteOnlyCoverage: false,
        completeTestCoveredLines: 2,
        incompleteOnlyCoveredLines: 0,
        completeTestIds: ['test-complete'],
        incompleteTestIds: ['test-partial'],
      },
      {
        id: 'h-2',
        confidence: 'complete_test_covered',
        hasIncompleteOnlyCoverage: false,
        completeTestCoveredLines: 2,
        incompleteOnlyCoveredLines: 0,
        completeTestIds: ['test-complete'],
        incompleteTestIds: ['test-partial'],
      },
    ]);
  });

  it('produces identical output for shuffled files, hunks, expected shards, and received shards', () => {
    const hunkFilesA: TestpilotHunkFile[] = [
      {
        path: 'a.ts',
        hunks: [
          { id: 'h-1', start: 1, end: 2 },
          { id: 'h-2', start: 3, end: 4 },
        ],
      },
      {
        path: 'b.ts',
        hunks: [{ id: 'h-b', start: 5, end: 6 }],
      },
    ];
    const hunkFilesB: TestpilotHunkFile[] = [
      {
        path: 'b.ts',
        hunks: [{ id: 'h-b', start: 5, end: 6 }],
      },
      {
        path: 'a.ts',
        hunks: [
          { id: 'h-2', start: 3, end: 4 },
          { id: 'h-1', start: 1, end: 2 },
        ],
      },
    ];
    const expectedA = [
      expectedShard('test-a', 's-1', 'exec-a'),
      expectedShard('test-b', 's-1', 'exec-b'),
      expectedShard('test-b', 's-2', 'exec-b'),
    ];
    const expectedB = [expectedA[2]!, expectedA[0]!, expectedA[1]!];

    const sA = shard('test-a', 's-1', 'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\n', {
      executionId: 'exec-a',
    });
    const sB = shard(
      'test-b',
      's-1',
      'SF:a.ts\nDA:2,1\nDA:3,1\nend_of_record\nSF:b.ts\nDA:5,1\nend_of_record\n',
      { executionId: 'exec-b' },
    );

    const first = buildTestpilotShardedHunkConfidence(binding, hunkFilesA, expectedA, [sA, sB]);
    const second = buildTestpilotShardedHunkConfidence(binding, hunkFilesB, expectedB, [sB, sA]);
    expect(second).toEqual(first);
  });

  it('rejects stale heads, provenance mismatches, duplicate hunk IDs, and overlapping hunks', () => {
    const validHunks: TestpilotHunkFile[] = [
      { path: 'a.ts', hunks: [{ id: 'h-1', start: 1, end: 2 }] },
    ];
    const expected = [expectedShard('test-a', 's-1', 'exec-1')];
    const staleShard = shard('test-a', 's-1', 'SF:a.ts\nDA:1,1\nend_of_record\n', {
      binding: { ...binding, head: 'b'.repeat(40) },
    });

    expect(() =>
      buildTestpilotShardedHunkConfidence(binding, validHunks, expected, [staleShard]),
    ).toThrow(TestpilotBindingMismatchError);

    const wrongExec = shard('test-a', 's-1', 'SF:a.ts\nDA:1,1\nend_of_record\n', {
      executionId: 'exec-other',
    });
    expect(() =>
      buildTestpilotShardedHunkConfidence(binding, validHunks, expected, [wrongExec]),
    ).toThrow(TestpilotShardProvenanceMismatchError);

    expect(() =>
      buildTestpilotShardedHunkConfidence(
        binding,
        [
          {
            path: 'a.ts',
            hunks: [
              { id: 'dup', start: 1, end: 2 },
              { id: 'dup', start: 3, end: 4 },
            ],
          },
        ],
        expected,
        [],
      ),
    ).toThrow('invalid_changed_lines');

    expect(() =>
      buildTestpilotShardedHunkConfidence(
        binding,
        [
          {
            path: 'a.ts',
            hunks: [
              { id: 'h-1', start: 1, end: 3 },
              { id: 'h-2', start: 3, end: 4 },
            ],
          },
        ],
        expected,
        [],
      ),
    ).toThrow('invalid_changed_lines');
  });
});
