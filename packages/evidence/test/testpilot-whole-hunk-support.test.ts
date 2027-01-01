import { describe, expect, it } from 'vitest';
import { buildTestpilotHunkAttribution } from '../src/testpilot-hunk-attribution.js';
import {
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';
import { NormalizationError } from '../src/sarif.js';
import { buildTestpilotWholeHunkSupport } from '../src/testpilot-whole-hunk-support.js';

const binding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };

const lcovReport = (testId: string, content: string): TestCoverageReport => ({
  binding,
  testId,
  attribution: 'per-test',
  format: 'lcov',
  provenance,
  bytes: Buffer.from(content),
});

const lcovFile = (path: string, hitLines: readonly number[], zeroLines: readonly number[] = []) => {
  const entries = [
    ...hitLines.map((line) => `DA:${line},1`),
    ...zeroLines.map((line) => `DA:${line},0`),
  ];
  return `SF:${path}\n${entries.join('\n')}\nend_of_record\n`;
};

const permutations = <T>(items: readonly T[]): T[][] => {
  if (items.length <= 1) return [[...items]];
  const result: T[][] = [];
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const perm of permutations(rest)) {
      result.push([items[i]!, ...perm]);
    }
  }
  return result;
};

describe('buildTestpilotWholeHunkSupport', () => {
  it('distinguishes complementary partial tests from a test covering both adjacent hunks', () => {
    const changes = [
      {
        path: 'src/a.ts',
        hunks: [
          { id: 'hunk-1', start: 1, end: 4 },
          { id: 'hunk-2', start: 5, end: 6 },
        ],
      },
    ];
    const reports = [
      lcovReport('test-left', lcovFile('src/a.ts', [1, 2])),
      lcovReport('test-right', lcovFile('src/a.ts', [3, 4])),
      lcovReport('test-span', lcovFile('src/a.ts', [1, 2, 3, 4, 5, 6])),
    ];

    const result = buildTestpilotWholeHunkSupport(binding, changes, reports);
    const attribution = buildTestpilotHunkAttribution(binding, changes, reports);

    expect(result.binding).toEqual(binding);
    expect(result.summary).toEqual({
      changedLines: 6,
      coveredLines: 6,
      hunkCount: 2,
      wholeHunkCount: 2,
    });
    expect(result.files).toEqual([
      {
        path: 'src/a.ts',
        hunks: [
          {
            id: 'hunk-1',
            start: 1,
            end: 4,
            changedLines: 4,
            coveredLines: 4,
            completeTestIds: ['test-span'],
            partialTestIds: ['test-left', 'test-right'],
            tests: [
              { testId: 'test-left', coveredLines: 2, complete: false },
              { testId: 'test-right', coveredLines: 2, complete: false },
              { testId: 'test-span', coveredLines: 4, complete: true },
            ],
          },
          {
            id: 'hunk-2',
            start: 5,
            end: 6,
            changedLines: 2,
            coveredLines: 2,
            completeTestIds: ['test-span'],
            partialTestIds: [],
            tests: [{ testId: 'test-span', coveredLines: 2, complete: true }],
          },
        ],
      },
    ]);

    // Reconcile union totals and touching test IDs with buildTestpilotHunkAttribution.
    expect(result.summary.changedLines).toBe(attribution.summary.changedLines);
    expect(result.summary.coveredLines).toBe(attribution.summary.coveredLines);
    for (let f = 0; f < result.files.length; f++) {
      const wholeFile = result.files[f]!;
      const attrFile = attribution.files[f]!;
      expect(wholeFile.path).toBe(attrFile.path);
      for (let h = 0; h < wholeFile.hunks.length; h++) {
        const wholeHunk = wholeFile.hunks[h]!;
        const attrHunk = attrFile.hunks[h]!;
        expect(wholeHunk.id).toBe(attrHunk.id);
        expect(wholeHunk.changedLines).toBe(attrHunk.changedLines);
        expect(wholeHunk.coveredLines).toBe(attrHunk.coveredLines);
        expect([...wholeHunk.completeTestIds, ...wholeHunk.partialTestIds].sort()).toEqual(
          attrHunk.testIds,
        );
      }
    }
  });

  it('reports no complete test when complementary tests only cover the union without a single full test', () => {
    const changes = [
      {
        path: 'src/split.ts',
        hunks: [{ id: 'h1', start: 10, end: 13 }],
      },
    ];
    const reports = [
      lcovReport('test-a', lcovFile('src/split.ts', [10, 11])),
      lcovReport('test-b', lcovFile('src/split.ts', [12, 13])),
    ];

    const result = buildTestpilotWholeHunkSupport(binding, changes, reports);
    const attribution = buildTestpilotHunkAttribution(binding, changes, reports);

    expect(result.summary).toEqual({
      changedLines: 4,
      coveredLines: 4,
      hunkCount: 1,
      wholeHunkCount: 0,
    });
    expect(result.files[0]!.hunks[0]).toEqual({
      id: 'h1',
      start: 10,
      end: 13,
      changedLines: 4,
      coveredLines: 4,
      completeTestIds: [],
      partialTestIds: ['test-a', 'test-b'],
      tests: [
        { testId: 'test-a', coveredLines: 2, complete: false },
        { testId: 'test-b', coveredLines: 2, complete: false },
      ],
    });
    expect(result.summary.coveredLines).toBe(attribution.summary.coveredLines);
  });

  it('leaves a hunk with an uninstrumented gap incomplete even when all instrumented lines are hit', () => {
    const changes = [
      {
        path: 'src/gap.ts',
        hunks: [{ id: 'gap-hunk', start: 1, end: 4 }],
      },
    ];
    // Line 3 is omitted from DA records (uninstrumented gap).
    const reports = [
      lcovReport('test-hit-instrumented', lcovFile('src/gap.ts', [1, 2, 4])),
      lcovReport('test-partial', lcovFile('src/gap.ts', [1], [2, 4])),
    ];

    const result = buildTestpilotWholeHunkSupport(binding, changes, reports);
    const attribution = buildTestpilotHunkAttribution(binding, changes, reports);

    expect(result.summary).toEqual({
      changedLines: 4,
      coveredLines: 3,
      hunkCount: 1,
      wholeHunkCount: 0,
    });
    expect(result.files[0]!.hunks[0]).toEqual({
      id: 'gap-hunk',
      start: 1,
      end: 4,
      changedLines: 4,
      coveredLines: 3,
      completeTestIds: [],
      partialTestIds: ['test-hit-instrumented', 'test-partial'],
      tests: [
        { testId: 'test-hit-instrumented', coveredLines: 3, complete: false },
        { testId: 'test-partial', coveredLines: 1, complete: false },
      ],
    });
    expect(result.summary.coveredLines).toBe(attribution.summary.coveredLines);
  });

  it('isolates coverage across multiple files and supports repeated hunk IDs in different files', () => {
    const changes = [
      {
        path: 'src/z.ts',
        hunks: [
          { id: 'same-id', start: 1, end: 3 },
          { id: 'empty', start: 20, end: 21 },
        ],
      },
      {
        path: 'src/a.ts',
        hunks: [{ id: 'same-id', start: 1, end: 3 }],
      },
    ];
    const reports = [
      lcovReport('test-a-full', lcovFile('src/a.ts', [1, 2, 3]) + lcovFile('src/z.ts', [1, 2])),
      lcovReport('test-z-full', lcovFile('src/z.ts', [1, 2, 3]) + lcovFile('src/a.ts', [2])),
    ];

    const result = buildTestpilotWholeHunkSupport(binding, changes, reports);
    const attribution = buildTestpilotHunkAttribution(binding, changes, reports);

    expect(result.summary).toEqual({
      changedLines: 8,
      coveredLines: 6,
      hunkCount: 3,
      wholeHunkCount: 2,
    });
    expect(result.files.map((f) => f.path)).toEqual(['src/a.ts', 'src/z.ts']);
    expect(result.files[0]!.hunks[0]).toEqual({
      id: 'same-id',
      start: 1,
      end: 3,
      changedLines: 3,
      coveredLines: 3,
      completeTestIds: ['test-a-full'],
      partialTestIds: ['test-z-full'],
      tests: [
        { testId: 'test-a-full', coveredLines: 3, complete: true },
        { testId: 'test-z-full', coveredLines: 1, complete: false },
      ],
    });
    expect(result.files[1]!.hunks).toEqual([
      {
        id: 'same-id',
        start: 1,
        end: 3,
        changedLines: 3,
        coveredLines: 3,
        completeTestIds: ['test-z-full'],
        partialTestIds: ['test-a-full'],
        tests: [
          { testId: 'test-a-full', coveredLines: 2, complete: false },
          { testId: 'test-z-full', coveredLines: 3, complete: true },
        ],
      },
      {
        id: 'empty',
        start: 20,
        end: 21,
        changedLines: 2,
        coveredLines: 0,
        completeTestIds: [],
        partialTestIds: [],
        tests: [],
      },
    ]);
    expect(result.summary.changedLines).toBe(attribution.summary.changedLines);
    expect(result.summary.coveredLines).toBe(attribution.summary.coveredLines);
  });

  it('produces identical output across all report permutations', () => {
    const changes = [
      {
        path: 'src/perm.ts',
        hunks: [
          { id: 'h-a', start: 1, end: 2 },
          { id: 'h-b', start: 3, end: 5 },
        ],
      },
    ];
    const baseReports = [
      lcovReport('test-1', lcovFile('src/perm.ts', [1, 2])),
      lcovReport('test-2', lcovFile('src/perm.ts', [2, 3, 4])),
      lcovReport('test-3', lcovFile('src/perm.ts', [1, 2, 3, 4, 5])),
    ];

    const perms = permutations(baseReports);
    const baseline = buildTestpilotWholeHunkSupport(binding, changes, perms[0]!);
    for (const perm of perms.slice(1)) {
      expect(buildTestpilotWholeHunkSupport(binding, changes, perm)).toEqual(baseline);
    }
  });

  it('handles zero reports with all hunks preserved and empty support lists', () => {
    const changes = [
      {
        path: 'src/empty.ts',
        hunks: [{ id: 'h1', start: 5, end: 9 }],
      },
    ];
    const result = buildTestpilotWholeHunkSupport(binding, changes, []);
    expect(result).toEqual({
      binding,
      summary: { changedLines: 5, coveredLines: 0, hunkCount: 1, wholeHunkCount: 0 },
      files: [
        {
          path: 'src/empty.ts',
          hunks: [
            {
              id: 'h1',
              start: 5,
              end: 9,
              changedLines: 5,
              coveredLines: 0,
              completeTestIds: [],
              partialTestIds: [],
              tests: [],
            },
          ],
        },
      ],
    });
  });

  it('counts each changed line once per test even when a report repeats DA records', () => {
    const changes = [
      {
        path: 'src/dup.ts',
        hunks: [{ id: 'h1', start: 1, end: 3 }],
      },
    ];
    const reports = [
      lcovReport('test-dup', 'SF:src/dup.ts\nDA:1,2\nDA:1,5\nDA:2,1\nDA:2,3\nend_of_record\n'),
    ];
    const result = buildTestpilotWholeHunkSupport(binding, changes, reports);
    expect(result.files[0]!.hunks[0]).toEqual({
      id: 'h1',
      start: 1,
      end: 3,
      changedLines: 3,
      coveredLines: 2,
      completeTestIds: [],
      partialTestIds: ['test-dup'],
      tests: [{ testId: 'test-dup', coveredLines: 2, complete: false }],
    });
  });

  it('handles large changed hunk ranges without expanding lines', () => {
    const changes = [
      {
        path: 'src/large.ts',
        hunks: [{ id: 'big', start: 1, end: 50_000 }],
      },
    ];
    const result = buildTestpilotWholeHunkSupport(binding, changes, []);
    expect(result.summary).toEqual({
      changedLines: 50_000,
      coveredLines: 0,
      hunkCount: 1,
      wholeHunkCount: 0,
    });
    expect(result.files[0]!.hunks[0]!.changedLines).toBe(50_000);
  });

  it('rejects reports bound to the wrong head or repository', () => {
    const changes = [{ path: 'src/a.ts', hunks: [{ id: 'h', start: 1, end: 1 }] }];
    const wrongHead: TestCoverageReport = {
      ...lcovReport('test-a', lcovFile('src/a.ts', [1])),
      binding: { ...binding, head: 'b'.repeat(40) },
    };
    const wrongRepo: TestCoverageReport = {
      ...lcovReport('test-a', lcovFile('src/a.ts', [1])),
      binding: { ...binding, repository: 'other/repo' },
    };

    expect(() => buildTestpilotWholeHunkSupport(binding, changes, [wrongHead])).toThrow(
      TestpilotBindingMismatchError,
    );
    expect(() => buildTestpilotWholeHunkSupport(binding, changes, [wrongRepo])).toThrow(
      TestpilotBindingMismatchError,
    );
  });

  it('rejects invalid hunk inputs, duplicate hunk IDs and overlapping hunks', () => {
    expect(() =>
      buildTestpilotWholeHunkSupport(
        binding,
        [
          {
            path: 'src/a.ts',
            hunks: [
              { id: 'dup', start: 1, end: 2 },
              { id: 'dup', start: 3, end: 4 },
            ],
          },
        ],
        [],
      ),
    ).toThrow(NormalizationError);

    expect(() =>
      buildTestpilotWholeHunkSupport(
        binding,
        [
          {
            path: 'src/a.ts',
            hunks: [
              { id: 'first', start: 1, end: 3 },
              { id: 'second', start: 3, end: 4 },
            ],
          },
        ],
        [],
      ),
    ).toThrow('invalid_changed_lines');

    expect(() =>
      buildTestpilotWholeHunkSupport(
        binding,
        [{ path: 'src/a.ts', hunks: [{ id: '-bad', start: 1, end: 2 }] }],
        [],
      ),
    ).toThrow('invalid_changed_lines');

    expect(() =>
      buildTestpilotWholeHunkSupport(
        binding,
        [{ path: 'src/a.ts', hunks: [{ id: 'bad-range', start: 5, end: 3 }] }],
        [],
      ),
    ).toThrow('invalid_changed_lines');

    expect(() =>
      buildTestpilotWholeHunkSupport(
        binding,
        [{ path: 'src/a.ts', hunks: [{ id: 'zero-start', start: 0, end: 1 }] }],
        [],
      ),
    ).toThrow('invalid_changed_lines');
  });

  it('rejects sparse changedFiles and hunks arrays', () => {
    const sparseFiles = new Array(1);
    expect(() => buildTestpilotWholeHunkSupport(binding, sparseFiles, [])).toThrow(
      'invalid_changed_lines',
    );
    const sparseHunks = new Array(1);
    expect(() =>
      buildTestpilotWholeHunkSupport(binding, [{ path: 'src/a.ts', hunks: sparseHunks }], []),
    ).toThrow('invalid_changed_lines');
  });
});
