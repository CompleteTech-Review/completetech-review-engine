import { describe, expect, it } from 'vitest';
import { assembleTestpilotHeadEvidence } from '../src/testpilot-head-evidence.js';

const head = 'a'.repeat(40);
const binding = { installationId: 1, repositoryId: 2, repository: 'org/repo', head };
const inventory = {
  installationId: binding.installationId,
  repositoryId: binding.repositoryId,
  headSha: head,
  runs: [
    {
      id: 7,
      appId: 8,
      name: 'ci',
      headSha: head,
      status: 'completed' as const,
      conclusion: 'failure',
    },
  ],
};

type FileFixture = {
  path: string;
  changed: readonly (readonly [number, number])[];
};
type ReportFixture = {
  id: string;
  files: Readonly<Record<string, Readonly<Record<number, number>>>>;
};

const fileFixtures: readonly FileFixture[] = [
  { path: 'absent.ts', changed: [[1, 3]] },
  {
    path: 'adjacent.ts',
    changed: [
      [1, 2],
      [3, 4],
      [7, 7],
      [9, 9],
    ],
  },
  {
    path: 'separated.ts',
    changed: [
      [2, 3],
      [6, 8],
    ],
  },
];

// Explicit line-hit records exercise overlap, zero hits, and reported files with gaps.
const reportFixtures: readonly ReportFixture[] = [
  {
    id: 'alpha',
    files: {
      'adjacent.ts': { 1: 1, 2: 1, 3: 1, 5: 0, 7: 1 },
      'separated.ts': { 2: 1, 4: 1, 6: 1, 8: 0 },
      'absent.ts': { 1: 1 },
    },
  },
  {
    id: 'beta',
    files: {
      'adjacent.ts': { 2: 1, 4: 1, 6: 0, 7: 1 },
      'separated.ts': { 3: 1, 6: 1, 7: 1 },
    },
  },
  {
    id: 'gamma',
    files: {
      'adjacent.ts': { 1: 1, 3: 0 },
      'separated.ts': { 2: 0, 8: 1 },
      'absent.ts': { 2: 1, 3: 0 },
    },
  },
];

function lcov(report: ReportFixture): Uint8Array {
  const records = Object.entries(report.files).map(([path, lines]) => {
    const data = Object.entries(lines)
      .map(([line, hits]) => `DA:${line},${hits}`)
      .join('\n');
    return `SF:${path}\n${data}\nend_of_record`;
  });
  return Buffer.from(`${records.join('\n')}\n`);
}

function reports(fixtures: readonly ReportFixture[]) {
  return fixtures.map((fixture) => ({
    binding: { repository: binding.repository, head },
    testId: fixture.id,
    attribution: 'per-test' as const,
    format: 'lcov' as const,
    provenance: { toolName: 'coverage-fixture', toolVersion: '1', tier: 1 as const },
    bytes: lcov(fixture),
  }));
}

function expectedLines(file: FileFixture, fixtureReports: readonly ReportFixture[]) {
  const expected: {
    line: number;
    kind: 'covered' | 'unknown' | 'not_instrumented';
    testIds: string[];
  }[] = [];
  for (const [start, end] of file.changed)
    for (let line = start; line <= end; line++) {
      const testIds = fixtureReports
        .filter((report) => (report.files[file.path]?.[line] ?? 0) > 0)
        .map((report) => report.id)
        .sort();
      const observedEverywhere =
        fixtureReports.length > 0 &&
        fixtureReports.every((report) => Object.hasOwn(report.files, file.path));
      const hasZeroHit = fixtureReports.some((report) => report.files[file.path]?.[line] === 0);
      const kind = testIds.length
        ? 'covered'
        : observedEverywhere && !hasZeroHit
          ? 'not_instrumented'
          : 'unknown';
      expected.push({ line, kind, testIds });
    }
  return expected;
}

function expand(
  ranges: readonly {
    start: number;
    end: number;
    kind: 'covered' | 'unknown' | 'not_instrumented';
    testIds: readonly string[];
  }[],
) {
  return ranges.flatMap((range) =>
    Array.from({ length: range.end - range.start + 1 }, (_, offset) => ({
      line: range.start + offset,
      kind: range.kind,
      testIds: [...range.testIds],
    })),
  );
}

describe('TestPilot head evidence range parity', () => {
  it('matches the independent line oracle, is order stable, and does not promote failed checks', async () => {
    const changedFiles = fileFixtures.map((file) => ({
      path: file.path,
      lines: file.changed.map(([start, end]) => ({ start, end })),
    }));
    const expected = fileFixtures.map((file) => expectedLines(file, reportFixtures));
    const assemble = (order: readonly ReportFixture[]) =>
      assembleTestpilotHeadEvidence(binding, changedFiles, {
        checks: async (requestedHead) => {
          expect(requestedHead).toBe(head);
          return inventory;
        },
        coverage: async () => ({ binding, reports: reports(order) }),
      });

    const forward = await assemble(reportFixtures);
    const reverse = await assemble([...reportFixtures].reverse());
    expect(forward.checks).toEqual({ status: 'available', runs: inventory.runs });
    expect(forward.checks.status === 'available' && forward.checks.runs[0]?.conclusion).toBe(
      'failure',
    );
    expect(forward.evidenceLevel).toBe('model_inferred');
    expect(reverse).toEqual(forward);
    expect(forward.coverage.status).toBe('available');
    if (forward.coverage.status !== 'available') throw new Error('coverage missing');

    expect(forward.coverage.summary.changedLines).toBe(
      expected.reduce((sum, lines) => sum + lines.length, 0),
    );
    expect(forward.coverage.summary.coveredLines).toBe(
      expected.reduce(
        (sum, lines) => sum + lines.filter((line) => line.kind === 'covered').length,
        0,
      ),
    );
    expect(expected[1]).toContainEqual({ line: 9, kind: 'not_instrumented', testIds: [] });
    expect(forward.coverage.files.map((file) => file.path)).toEqual(
      fileFixtures.map((file) => file.path),
    );
    for (const [index, file] of forward.coverage.files.entries()) {
      const expanded = expand(file.ranges);
      expect(expanded).toEqual(expected[index]);
      expect(new Set(expanded.map((line) => line.line)).size).toBe(expanded.length);
      expect(
        expanded.every((line) => expected[index]!.some((wanted) => wanted.line === line.line)),
      ).toBe(true);
      for (const range of file.ranges) {
        expect(range.start).toBeLessThanOrEqual(range.end);
        expect(range.testIds).toEqual([...new Set(range.testIds)].sort());
      }
    }
  });
});
