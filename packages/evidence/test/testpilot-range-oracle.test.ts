import { describe, expect, it } from 'vitest';
import { buildTestpilotLineMap, type TestCoverageReport } from '../src/testpilot-line-map.js';

const binding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };

type FileFixture = {
  path: string;
  changed: readonly (readonly [number, number])[];
  reported: boolean;
  hits: ReadonlyMap<number, number>;
};
type TestFixture = { id: string; files: readonly FileFixture[] };

const fixture: readonly TestFixture[] = [
  {
    id: 'test-alpha',
    files: [
      {
        path: 'src/a.ts',
        changed: [
          [1, 3],
          [6, 8],
        ],
        reported: true,
        hits: new Map([
          [1, 1],
          [2, 1],
          [6, 0],
          [7, 1],
        ]),
      },
      {
        path: 'src/b.ts',
        changed: [
          [2, 4],
          [5, 6],
        ],
        reported: true,
        hits: new Map([
          [2, 1],
          [4, 1],
          [5, 1],
        ]),
      },
    ],
  },
  {
    id: 'test-beta',
    files: [
      {
        path: 'src/a.ts',
        changed: [
          [1, 3],
          [6, 8],
        ],
        reported: true,
        hits: new Map([
          [3, 1],
          [6, 1],
          [7, 1],
          [8, 0],
        ]),
      },
      {
        path: 'src/b.ts',
        changed: [
          [2, 4],
          [5, 6],
        ],
        reported: false,
        hits: new Map(),
      },
    ],
  },
  {
    id: 'test-gamma',
    files: [
      {
        path: 'src/a.ts',
        changed: [
          [1, 3],
          [6, 8],
        ],
        reported: true,
        hits: new Map([
          [2, 1],
          [3, 1],
          [7, 1],
          [8, 1],
        ]),
      },
      {
        path: 'src/b.ts',
        changed: [
          [2, 4],
          [5, 6],
        ],
        reported: true,
        hits: new Map([
          [3, 0],
          [6, 1],
        ]),
      },
    ],
  },
];

function lines(ranges: readonly (readonly [number, number])[]): number[] {
  return ranges.flatMap(([start, end]) =>
    Array.from({ length: end - start + 1 }, (_, i) => start + i),
  );
}

function lcov(test: TestFixture): string {
  return (
    test.files
      .filter((file) => file.reported)
      .map((file) => {
        const records = [...file.hits]
          .sort(([a], [b]) => a - b)
          .map(([line, hits]) => `DA:${line},${hits}`);
        return [`SF:${file.path}`, ...records, 'end_of_record'].join('\n');
      })
      .join('\n') + '\n'
  );
}

function expand(ranges: readonly { start: number; end: number; testIds: readonly string[] }[]) {
  const memberships = new Map<number, string[]>();
  for (const range of ranges)
    for (let line = range.start; line <= range.end; line++) {
      expect(memberships.has(line), `line ${line} appears in multiple compressed intervals`).toBe(
        false,
      );
      memberships.set(line, [...range.testIds]);
    }
  return memberships;
}

describe('TestPilot line-map sweep oracle', () => {
  it('matches independent line memberships and per-report distinctions at range boundaries', () => {
    const first = fixture[0]!.files;
    const changedFiles = first.map(({ path, changed }) => ({
      path,
      lines: changed.map(([start, end]) => ({ start, end })),
    }));
    const reports: TestCoverageReport[] = fixture.map((test) => ({
      binding,
      testId: test.id,
      attribution: 'per-test',
      format: 'lcov',
      provenance,
      bytes: Buffer.from(lcov(test)),
    }));

    // Deliberately reverse file order and report order; the result is canonical.
    const result = buildTestpilotLineMap(
      binding,
      [...changedFiles].reverse(),
      [...reports].reverse(),
    );
    const expectedChanged = first.flatMap((file) => lines(file.changed));
    const expectedCovered = new Map<string, Map<number, string[]>>();
    let coveredTotal = 0;

    for (const file of first) {
      const membership = new Map<number, string[]>();
      for (const line of lines(file.changed)) {
        const ids = fixture
          .filter((test) => {
            const reportFile = test.files.find((candidate) => candidate.path === file.path)!;
            return reportFile.reported && (reportFile.hits.get(line) ?? 0) > 0;
          })
          .map((test) => test.id)
          .sort();
        if (ids.length) {
          membership.set(line, ids);
          coveredTotal++;
        }
      }
      expectedCovered.set(file.path, membership);
    }

    expect(result.summary).toEqual({
      changedLines: expectedChanged.length,
      coveredLines: coveredTotal,
    });
    expect(result.files.map((file) => file.path)).toEqual(['src/a.ts', 'src/b.ts']);
    for (const actualFile of result.files) {
      const inputFile = first.find((file) => file.path === actualFile.path)!;
      const actualMembership = expand(actualFile.covered);
      const expectedMembership = expectedCovered.get(actualFile.path)!;
      expect([...actualMembership.keys()].sort((a, b) => a - b)).toEqual(
        [...expectedMembership.keys()].sort((a, b) => a - b),
      );
      for (const [line, ids] of expectedMembership) expect(actualMembership.get(line)).toEqual(ids);
      for (const line of actualMembership.keys()) expect(lines(inputFile.changed)).toContain(line); // gaps must never gain membership

      expect(actualFile.reports.map((report) => report.testId)).toEqual(
        fixture.map((test) => test.id),
      );
      for (const actualReport of actualFile.reports) {
        const inputReport = fixture.find((test) => test.id === actualReport.testId)!;
        const input = inputReport.files.find((file) => file.path === actualFile.path)!;
        expect(actualReport.reported).toBe(input.reported);
        const uncovered = input.reported
          ? lines(inputFile.changed).filter(
              (line) => input.hits.has(line) && (input.hits.get(line) ?? 0) === 0,
            )
          : [];
        const uninstrumented = input.reported
          ? lines(inputFile.changed).filter((line) => !input.hits.has(line))
          : [];
        expect(
          lines(actualReport.uncovered.map(({ start, end }) => [start, end] as const)),
        ).toEqual(uncovered);
        expect(
          lines(actualReport.notInstrumented.map(({ start, end }) => [start, end] as const)),
        ).toEqual(uninstrumented);
      }
    }
  });

  it('returns empty memberships and zero totals when no reports have hits', () => {
    const noHits: TestCoverageReport[] = [
      {
        binding,
        testId: 'test-no-hits',
        attribution: 'per-test',
        format: 'lcov',
        provenance,
        bytes: Buffer.from('SF:src/a.ts\nend_of_record\nSF:src/b.ts\nend_of_record\n'),
      },
    ];
    const result = buildTestpilotLineMap(
      binding,
      fixture[0]!.files.map(({ path, changed }) => ({
        path,
        lines: changed.map(([start, end]) => ({ start, end })),
      })),
      noHits,
    );
    expect(result.summary.coveredLines).toBe(0);
    expect(result.files.every((file) => file.covered.length === 0)).toBe(true);
  });
});
