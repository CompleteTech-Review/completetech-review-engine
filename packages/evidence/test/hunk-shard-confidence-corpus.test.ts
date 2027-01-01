import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildTestpilotHunkAttribution } from '../src/testpilot-hunk-attribution.js';
import { TestpilotBindingMismatchError, type LineMapBinding } from '../src/testpilot-line-map.js';
import { buildTestpilotShardCoverageConfidence } from '../src/testpilot-shard-coverage-confidence.js';
import type { ExpectedTestShard, TestCoverageShard } from '../src/testpilot-report-shards.js';

interface CorpusCase {
  id: string;
  head: string;
  changedFiles: { path: string; hunks: { id: string; start: number; end: number }[] }[];
  expectedShards: { testId: string; executionId: string; shardId: string }[];
  shards: { testId: string; executionId: string; shardId: string; content: string }[];
  reports: { testId: string; content: string }[];
  expected: {
    hunkMemberships: { path: string; hunkId: string; testId: string }[];
    incompleteOnlyLines: { path: string; line: number; testId: string }[];
    confidence: {
      changedLines: number;
      coveredLines: number;
      completeTestCoveredLines: number;
      incompleteOnlyCoveredLines: number;
      completeTests: number;
      incompleteTests: number;
    };
    cleanFalsePositives: number;
  };
}

const corpus = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/hunk-shard-confidence-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as { cases: CorpusCase[] };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };

describe('TestPilot hunk and shard confidence corpus', () => {
  for (const sample of corpus.cases) {
    it(`scores independently labeled case ${sample.id} with one-to-one matches`, () => {
      const binding: LineMapBinding = { repository: 'org/repo', head: sample.head };
      const changed = sample.changedFiles.map(({ path, hunks }) => ({
        path,
        lines: hunks.map(({ start, end }) => ({ start, end })),
      }));
      const expectedShards: ExpectedTestShard[] = sample.expectedShards.map((entry) => ({
        ...entry,
        binding,
      }));
      const shards: TestCoverageShard[] = sample.shards.map((entry) => ({
        ...entry,
        binding,
        attribution: 'per-test',
        format: 'lcov',
        provenance,
        bytes: Buffer.from(entry.content),
      }));
      const reports = sample.reports.map((entry) => ({
        binding,
        testId: entry.testId,
        attribution: 'per-test' as const,
        format: 'lcov' as const,
        provenance,
        bytes: Buffer.from(entry.content),
      }));

      const confidence = buildTestpilotShardCoverageConfidence(
        binding,
        changed,
        expectedShards,
        shards,
      );
      const attribution = buildTestpilotHunkAttribution(binding, sample.changedFiles, reports);
      const observedMemberships = attribution.files.flatMap((file) =>
        file.hunks.flatMap((hunk) =>
          hunk.testIds.map((testId) => ({
            path: file.path,
            hunkId: hunk.id,
            testId,
          })),
        ),
      );
      const expectedMemberships = sample.expected.hunkMemberships;
      const matched = expectedMemberships.filter((label) =>
        observedMemberships.some(
          (item) =>
            item.path === label.path &&
            item.hunkId === label.hunkId &&
            item.testId === label.testId,
        ),
      );
      const falsePositives = observedMemberships.filter(
        (item) =>
          !expectedMemberships.some(
            (label) =>
              label.path === item.path &&
              label.hunkId === item.hunkId &&
              label.testId === item.testId,
          ),
      );
      const precision =
        observedMemberships.length === 0 ? 1 : matched.length / observedMemberships.length;
      const recall =
        expectedMemberships.length === 0 ? 1 : matched.length / expectedMemberships.length;

      expect(matched).toHaveLength(expectedMemberships.length);
      expect(falsePositives).toEqual([]);
      expect(precision).toBe(1);
      expect(recall).toBe(1);
      expect(falsePositives.length).toBe(sample.expected.cleanFalsePositives);
      expect(confidence.summary).toMatchObject(sample.expected.confidence);
      if (sample.id === 'coalesced-adjacent-and-late-completion') {
        expect(confidence.summary.receivedShards).toBe(3);
        const withoutLate = buildTestpilotShardCoverageConfidence(
          binding,
          changed,
          expectedShards,
          shards.filter((entry) => entry.shardId !== 'late'),
        );
        expect(withoutLate.summary.coveredLines).toBe(confidence.summary.coveredLines);
        expect(withoutLate.summary.incompleteOnlyCoveredLines).toBe(5);
        expect(confidence.summary.incompleteOnlyCoveredLines).toBe(2);
      }

      const incompleteOnlyLines = confidence.files.flatMap((file) =>
        file.ranges
          .filter((range) => range.confidence === 'incomplete_tests_only')
          .flatMap((range) =>
            range.incompleteTestIds.flatMap((testId) =>
              Array.from({ length: range.end - range.start + 1 }, (_, offset) => ({
                path: file.path,
                line: range.start + offset,
                testId,
              })),
            ),
          ),
      );
      expect(incompleteOnlyLines).toEqual(sample.expected.incompleteOnlyLines);
      expect(attribution.summary.changedLines).toBe(confidence.summary.changedLines);
      expect(attribution.summary.coveredLines).toBe(confidence.summary.coveredLines);
      expect(
        attribution.files
          .flatMap((file) => file.hunks)
          .reduce((sum, hunk) => sum + hunk.changedLines, 0),
      ).toBe(confidence.summary.changedLines);
    });
  }

  it('rejects a head mismatch independently from a valid zero-coverage result', () => {
    const binding: LineMapBinding = { repository: 'org/repo', head: 'a'.repeat(40) };
    const mismatch: LineMapBinding = { repository: 'org/repo', head: 'c'.repeat(40) };
    expect(() =>
      buildTestpilotHunkAttribution(
        binding,
        [{ path: 'src/x.ts', hunks: [{ id: 'x', start: 1, end: 1 }] }],
        [
          {
            binding: mismatch,
            testId: 't',
            attribution: 'per-test',
            format: 'lcov',
            provenance,
            bytes: Buffer.from(''),
          },
        ],
      ),
    ).toThrow(TestpilotBindingMismatchError);
    const zero = buildTestpilotHunkAttribution(
      binding,
      [{ path: 'src/x.ts', hunks: [{ id: 'x', start: 1, end: 1 }] }],
      [],
    );
    expect(zero.summary).toEqual({ changedLines: 1, coveredLines: 0 });
  });
});
