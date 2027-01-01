import { describe, expect, it } from 'vitest';
import type { TestCoverageReport } from '../src/testpilot-line-map.js';
import { buildTestpilotHunkAttribution } from '../src/testpilot-hunk-attribution.js';
import { buildTestpilotTestFootprint } from '../src/testpilot-test-footprint.js';

const binding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };
const paths = ['src/alpha.ts', 'src/beta.ts'] as const;
const hunks = [
  { id: 'shared', start: 1, end: 2 },
  { id: 'shared-next', start: 3, end: 4 },
  { id: 'sparse', start: 8, end: 10 },
] as const;
const changedFiles = paths.map((path) => ({ path, hunks }));
const report = (testId: string, content: string): TestCoverageReport => ({
  binding,
  testId,
  attribution: 'per-test',
  format: 'lcov',
  provenance,
  bytes: Buffer.from(content),
});

type Triple = `${string}|${string}|${string}`;
function footprintTriples(
  footprint: ReturnType<typeof buildTestpilotTestFootprint>,
  changes: typeof changedFiles,
): Set<Triple> {
  const triples = new Set<Triple>();
  for (const test of footprint.tests)
    for (const file of test.files) {
      const fileHunks = changes.find((candidate) => candidate.path === file.path)?.hunks ?? [];
      for (const hunk of fileHunks)
        if (file.covered.some((range) => range.start <= hunk.end && range.end >= hunk.start))
          triples.add(`${file.path}|${hunk.id}|${test.testId}`);
    }
  return triples;
}

function hunkTriples(result: ReturnType<typeof buildTestpilotHunkAttribution>): Set<Triple> {
  return new Set(
    result.files.flatMap((file) =>
      file.hunks.flatMap((hunk) =>
        hunk.testIds.map((testId) => `${file.path}|${hunk.id}|${testId}` as Triple),
      ),
    ),
  );
}

function scores(actual: Set<Triple>, expected: Set<Triple>) {
  const truePositives = [...actual].filter((triple) => expected.has(triple)).length;
  return {
    truePositives,
    precision: truePositives / actual.size,
    recall: truePositives / expected.size,
  };
}

function evaluate(reports: TestCoverageReport[]) {
  const lineChanges = changedFiles.map(({ path, hunks: ranges }) => ({ path, lines: ranges }));
  const footprint = buildTestpilotTestFootprint(binding, lineChanges, reports);
  const attribution = buildTestpilotHunkAttribution(binding, changedFiles, reports);
  return { footprint, attribution, triples: hunkTriples(attribution) };
}

describe('TestPilot hunk and test footprint replay', () => {
  it('preserves test totals and hunk percentages and measures path/hunk/test handoff accuracy', () => {
    const cleanReports = [
      report(
        'test-alpha',
        'SF:src/alpha.ts\nDA:1,1\nDA:3,1\nDA:9,1\nend_of_record\nSF:src/beta.ts\nend_of_record\n',
      ),
      report(
        'test-beta',
        'SF:src/alpha.ts\nend_of_record\nSF:src/beta.ts\nDA:1,1\nDA:3,1\nDA:9,1\nend_of_record\n',
      ),
    ];
    const expected = new Set<Triple>([
      'src/alpha.ts|shared|test-alpha',
      'src/alpha.ts|shared-next|test-alpha',
      'src/alpha.ts|sparse|test-alpha',
      'src/beta.ts|shared|test-beta',
      'src/beta.ts|shared-next|test-beta',
      'src/beta.ts|sparse|test-beta',
    ]);
    const clean = evaluate(cleanReports);

    expect(clean.footprint.summary).toEqual({
      changedLines: 14,
      coveredLines: 6,
      changedFiles: 2,
      tests: 2,
    });
    expect(clean.footprint.tests.map(({ testId, coveredLines }) => [testId, coveredLines])).toEqual(
      [
        ['test-alpha', 3],
        ['test-beta', 3],
      ],
    );
    expect(
      clean.attribution.files.flatMap((file) =>
        file.hunks.map(({ id, coveredLines, changedLines }) => [
          file.path,
          id,
          coveredLines,
          changedLines,
        ]),
      ),
    ).toEqual([
      ['src/alpha.ts', 'shared', 1, 2],
      ['src/alpha.ts', 'shared-next', 1, 2],
      ['src/alpha.ts', 'sparse', 1, 3],
      ['src/beta.ts', 'shared', 1, 2],
      ['src/beta.ts', 'shared-next', 1, 2],
      ['src/beta.ts', 'sparse', 1, 3],
    ]);

    const byFootprint = footprintTriples(clean.footprint, changedFiles);
    expect(byFootprint).toEqual(expected);
    expect(clean.triples).toEqual(expected);
    expect(scores(clean.triples, expected)).toEqual({ truePositives: 6, precision: 1, recall: 1 });

    // Equivalent ordering and LCOV record layout must not change the handoff.
    const rearranged = evaluate([...cleanReports].reverse());
    expect(rearranged.triples).toEqual(clean.triples);
    expect(rearranged.footprint.tests).toEqual(clean.footprint.tests);

    // Exchange the two source path labels in the reports. Per-test totals and each
    // path/hunk aggregate percentage stay fixed, while test/path associations invert.
    const swapped = evaluate(
      cleanReports.map((entry) =>
        report(
          entry.testId,
          Buffer.from(entry.bytes)
            .toString('utf8')
            .replaceAll('src/alpha.ts', 'src/TEMP.ts')
            .replaceAll('src/beta.ts', 'src/alpha.ts')
            .replaceAll('src/TEMP.ts', 'src/beta.ts'),
        ),
      ),
    );
    expect(swapped.footprint.tests.map(({ coveredLines }) => coveredLines)).toEqual([3, 3]);
    expect(
      swapped.attribution.files.map((file) =>
        file.hunks.map(({ coveredLines, changedLines }) => coveredLines / changedLines),
      ),
    ).toEqual(
      clean.attribution.files.map((file) =>
        file.hunks.map(({ coveredLines, changedLines }) => coveredLines / changedLines),
      ),
    );
    expect(swapped.triples).not.toEqual(expected);
    expect(scores(swapped.triples, expected)).toEqual({
      truePositives: 0,
      precision: 0,
      recall: 0,
    });
    expect(footprintTriples(swapped.footprint, changedFiles)).toEqual(swapped.triples);
  });
});
