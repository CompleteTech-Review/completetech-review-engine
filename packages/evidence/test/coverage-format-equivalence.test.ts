import { describe, expect, it } from 'vitest';
import { normalizeCoverage, type CoverageFormat } from '../src/coverage.js';
import { NormalizationError, type TrustedToolProvenance } from '../src/sarif.js';

const provenance: TrustedToolProvenance = {
  toolName: 'coverage-adapter',
  toolVersion: '2.4.1',
  tier: 1,
};
const repositoryRoot = '/ci/worktree';
const changes = [
  {
    path: 'src/a.ts',
    lines: [
      { start: 2, end: 4 },
      { start: 7, end: 8 },
    ],
  },
  { path: 'src/omitted.ts', lines: [{ start: 1, end: 2 }] },
] as const;

// Expected normalized hits for the oracle below; the report fixtures are written separately.
const hits = new Map<string, Map<number, number>>([
  [
    'src/a.ts',
    new Map([
      [2, 1],
      [3, 0],
      [7, 3],
      [8, 0],
    ]),
  ],
  ['src/unchanged.ts', new Map([[1, 1]])],
]);

function lcovReport(): string {
  return [
    'SF:/ci/worktree/src/a.ts',
    'DA:2,0',
    'DA:3,0',
    'end_of_record',
    'SF:./src/a.ts',
    'DA:2,1',
    'DA:7,3',
    'DA:8,0',
    'end_of_record',
    'SF:src/unchanged.ts',
    'DA:1,1',
    'end_of_record',
    '',
  ].join('\n');
}

function coberturaClass(filename: string, entries: readonly [number, number][]): string {
  return `<class filename="${filename}"><lines>${entries
    .map(([number, count]) => `<line number="${number}" hits="${count}"/>`)
    .join('')}</lines></class>`;
}

function coberturaReport(): string {
  return `<coverage><packages><package><classes>${coberturaClass('/ci/worktree/src/a.ts', [
    [2, 0],
    [3, 0],
  ])}${coberturaClass('./src/a.ts', [
    [2, 1],
    [7, 3],
    [8, 0],
  ])}${coberturaClass('src/unchanged.ts', [[1, 1]])}</classes></package></packages></coverage>`;
}

function ranges(numbers: readonly number[]): { start: number; end: number }[] {
  const result: { start: number; end: number }[] = [];
  for (const number of numbers) {
    const previous = result.at(-1);
    if (previous && previous.end + 1 === number) previous.end = number;
    else result.push({ start: number, end: number });
  }
  return result;
}

function oracle() {
  return changes.map(({ path, lines }) => {
    const fileHits = hits.get(path);
    const covered: number[] = [];
    const uncovered: number[] = [];
    const notInstrumented: number[] = [];
    for (const range of lines) {
      for (let line = range.start; line <= range.end; line++) {
        const count = fileHits?.get(line);
        if (count === undefined) notInstrumented.push(line);
        else if (count > 0) covered.push(line);
        else uncovered.push(line);
      }
    }
    return {
      path,
      reported: fileHits !== undefined,
      covered: ranges(covered),
      uncovered: ranges(uncovered),
      notInstrumented: ranges(notInstrumented),
    };
  });
}

describe('coverage format equivalence', () => {
  it('normalizes paired Tier 1 reports to the independent changed-line oracle', () => {
    const expectedFiles = oracle();
    const expectedSummary = {
      reportedFiles: 2,
      changedLines: 7,
      changedLinesCovered: 2,
      changedLinesUncovered: 2,
      changedLinesNotInstrumented: 3,
    };
    const results = (['lcov', 'cobertura-xml'] as const).map((format) =>
      normalizeCoverage(
        Buffer.from(format === 'lcov' ? lcovReport() : coberturaReport()),
        provenance,
        changes,
        { format, repositoryRoot },
      ),
    );

    for (const result of results) {
      expect(result.summary).toEqual(expectedSummary);
      expect(result.files).toEqual(expectedFiles);
      expect(result.source).toBe('test');
      expect(result.evidenceLevel).toBe('test_reproduced');
      expect(result.tier).toBe(1);
      expect(result.tool).toEqual({ name: 'coverage-adapter', version: '2.4.1' });
    }
    expect(results[0]!.files).toEqual(results[1]!.files);
    expect(results[0]!.summary).toEqual(results[1]!.summary);
  });

  it.each([
    ['lcov', 'SF:src/a.ts\nDA:0,1\nend_of_record\n'],
    [
      'cobertura-xml',
      '<coverage><packages><package><classes><class filename="src/a.ts"><lines><line number="0" hits="1"/></lines></class></classes></package></packages></coverage>',
    ],
  ] as const)('rejects invalid %s line locations', (format, report) => {
    expect(() =>
      normalizeCoverage(
        Buffer.from(report),
        provenance,
        [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }],
        { format: format as CoverageFormat },
      ),
    ).toThrowError(NormalizationError);
  });
});
