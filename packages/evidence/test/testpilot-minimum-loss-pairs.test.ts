import { describe, expect, it } from 'vitest';
import {
  buildTestpilotLineMap,
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';
import { TestpilotIncompleteInventoryError } from '../src/testpilot-unique-line-coverage.js';
import {
  buildTestpilotMinimumLossPairs,
  MINIMUM_LOSS_PAIRS_MAX_OBSERVED_PAIRS,
  MINIMUM_LOSS_PAIRS_MAX_RANGES,
  MINIMUM_LOSS_PAIRS_MAX_TESTS,
} from '../src/testpilot-minimum-loss-pairs.js';

const repository = 'synthetic/test-pilot';
const head = 'a'.repeat(40);
const provenance = { toolName: 'synthetic-coverage', toolVersion: '1', tier: 1 as const };

function lcov(testId: string, content: string, reportHead = head): TestCoverageReport {
  return {
    binding: { repository, head: reportHead },
    testId,
    attribution: 'per-test',
    format: 'lcov',
    provenance,
    bytes: Buffer.from(content),
  };
}

function cobertura(
  testId: string,
  files: { path: string; lines: { number: number; hits: number }[] }[],
  reportHead = head,
): TestCoverageReport {
  const classes = files
    .map((file) => {
      const lines = file.lines
        .map((line) => `<line number="${line.number}" hits="${line.hits}"/>`)
        .join('');
      return `<class name="${file.path}" filename="${file.path}"><lines>${lines}</lines></class>`;
    })
    .join('');
  const xml = `<?xml version="1.0"?><coverage><packages><package name="pkg"><classes>${classes}</classes></package></packages></coverage>`;
  return {
    binding: { repository, head: reportHead },
    testId,
    attribution: 'per-test',
    format: 'cobertura-xml',
    provenance,
    bytes: Buffer.from(xml),
  };
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Brute-force removal oracle for small fixtures:
 * Computes which changed lines lose all observed hits when removing 1 test
 * versus removing a specific pair of 2 tests together.
 */
function bruteForceOracle(
  binding: { repository: string; head: string },
  changedFiles: { path: string; lines: { start: number; end: number }[] }[],
  reports: readonly TestCoverageReport[],
): {
  single: Map<string, Set<string>>;
  pair: Map<string, Set<string>>;
  threePlus: Set<string>;
  noHit: Set<string>;
} {
  const changedLines = new Set<string>();
  for (const file of changedFiles) {
    for (const range of file.lines) {
      for (let line = range.start; line <= range.end; line++) {
        changedLines.add(`${file.path}:${line}`);
      }
    }
  }

  const hitsByLine = new Map<string, Set<string>>();
  for (const lineKey of changedLines) hitsByLine.set(lineKey, new Set());

  for (const report of reports) {
    const singleMap = buildTestpilotLineMap(binding, changedFiles, [report]);
    for (const file of singleMap.files) {
      for (const covered of file.covered) {
        for (let line = covered.start; line <= covered.end; line++) {
          hitsByLine.get(`${file.path}:${line}`)?.add(report.testId);
        }
      }
    }
  }

  const testIds = reports.map((r) => r.testId).sort(compare);
  const single = new Map<string, Set<string>>();
  const pair = new Map<string, Set<string>>();
  const threePlus = new Set<string>();
  const noHit = new Set<string>();

  for (const [lineKey, contributors] of hitsByLine) {
    if (contributors.size === 0) {
      noHit.add(lineKey);
      continue;
    }

    const soloRemovals = testIds.filter((t) => {
      const remaining = [...contributors].filter((c) => c !== t);
      return remaining.length === 0;
    });
    if (soloRemovals.length === 1) {
      const t = soloRemovals[0]!;
      let set = single.get(t);
      if (!set) {
        set = new Set();
        single.set(t, set);
      }
      set.add(lineKey);
      continue;
    }

    let matchedPair = false;
    for (let i = 0; i < testIds.length; i++) {
      for (let j = i + 1; j < testIds.length; j++) {
        const a = testIds[i]!;
        const b = testIds[j]!;
        const remaining = [...contributors].filter((c) => c !== a && c !== b);
        if (remaining.length === 0) {
          const pairKey = `${a}\0${b}`;
          let set = pair.get(pairKey);
          if (!set) {
            set = new Set();
            pair.set(pairKey, set);
          }
          set.add(lineKey);
          matchedPair = true;
        }
      }
    }

    if (!matchedPair) {
      threePlus.add(lineKey);
    }
  }

  return { single, pair, threePlus, noHit };
}

describe('buildTestpilotMinimumLossPairs', () => {
  it('matches brute-force removal on mixed LCOV and Cobertura fixtures with overlapping hunks, adjacent ranges, zero hits, and reversed input', () => {
    const binding = { repository, head };
    const changedFiles = [
      {
        path: 'src/b.ts',
        lines: [
          { start: 10, end: 12 },
          { start: 13, end: 15 },
        ],
      },
      {
        path: 'src/a.ts',
        lines: [
          { start: 5, end: 8 },
          { start: 1, end: 4 },
        ],
      },
    ];

    const reports: TestCoverageReport[] = [
      cobertura('test-c', [
        {
          path: 'src/a.ts',
          lines: [
            { number: 2, hits: 1 },
            { number: 3, hits: 0 },
            { number: 4, hits: 2 },
            { number: 6, hits: 1 },
            { number: 7, hits: 3 },
          ],
        },
        {
          path: 'src/b.ts',
          lines: [
            { number: 11, hits: 1 },
            { number: 12, hits: 0 },
          ],
        },
      ]),
      lcov(
        'test-b',
        [
          'SF:src/a.ts',
          'DA:2,1',
          'DA:4,1',
          'DA:5,0',
          'DA:6,1',
          'DA:7,1',
          'end_of_record',
          'SF:src/b.ts',
          'DA:10,2',
          'DA:11,1',
          'DA:14,1',
          'end_of_record',
          '',
        ].join('\n'),
      ),
      lcov(
        'test-a',
        [
          'SF:src/a.ts',
          'DA:1,1',
          'DA:4,1',
          'DA:6,0',
          'DA:8,0',
          'end_of_record',
          'SF:src/b.ts',
          'DA:13,1',
          'DA:14,1',
          'DA:15,0',
          'end_of_record',
          '',
        ].join('\n'),
      ),
    ];

    const result = buildTestpilotMinimumLossPairs({
      binding,
      changedFiles,
      inventory: {
        binding,
        complete: true,
        testIds: ['test-c', 'test-b', 'test-a'],
      },
      reports,
    });

    const oracle = bruteForceOracle(binding, changedFiles, reports);

    // Check attribution & invariants
    expect(result.binding).toEqual(binding);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.executionClaimed).toBe(false);
    expect(result.suiteSelectionClaimed).toBe(false);
    expect(result.exclusivityClaimed).toBe(true);
    expect(result.inventoryTestIds).toEqual(['test-a', 'test-b', 'test-c']);

    // Compare single-test exposure against oracle
    const actualSingle = new Map<string, Set<string>>();
    for (const entry of result.singleTestExposure) {
      if (entry.exclusiveLineCount === 0) continue;
      const set = new Set<string>();
      for (const file of entry.exclusiveFiles) {
        for (const range of file.ranges) {
          for (let line = range.start; line <= range.end; line++) {
            set.add(`${file.path}:${line}`);
          }
        }
      }
      actualSingle.set(entry.testId, set);
    }
    expect(actualSingle).toEqual(oracle.single);

    // Compare pair-only loss against oracle
    const actualPair = new Map<string, Set<string>>();
    for (const entry of result.byPair) {
      const pairKey = `${entry.testIds[0]}\0${entry.testIds[1]}`;
      const set = new Set<string>();
      for (const file of entry.files) {
        for (const range of file.ranges) {
          for (let line = range.start; line <= range.end; line++) {
            set.add(`${file.path}:${line}`);
          }
        }
      }
      actualPair.set(pairKey, set);
    }
    expect(actualPair).toEqual(oracle.pair);

    // Verify 3-contributor line (src/a.ts:4) is never counted in any pair or single-test exposure
    for (const set of actualPair.values()) expect(set.has('src/a.ts:4')).toBe(false);
    for (const set of actualSingle.values()) expect(set.has('src/a.ts:4')).toBe(false);
    expect(oracle.threePlus).toEqual(new Set(['src/a.ts:4']));

    // Verify summary conservation invariants
    expect(result.summary.threeOrMoreContributorLines).toBe(1);
    expect(
      result.summary.singleTestLines +
        result.summary.pairOnlyLines +
        result.summary.threeOrMoreContributorLines +
        result.summary.noHitLines,
    ).toBe(result.summary.changedLines);
    expect(
      result.summary.singleTestLines +
        result.summary.pairOnlyLines +
        result.summary.threeOrMoreContributorLines,
    ).toBe(result.summary.coveredLines);
    expect(result.summary.observedPairCount).toBe(result.byPair.length);

    // Verify exact reversed-order invariance
    const forward = buildTestpilotMinimumLossPairs({
      binding,
      changedFiles: [
        { path: 'src/a.ts', lines: [{ start: 1, end: 8 }] },
        { path: 'src/b.ts', lines: [{ start: 10, end: 15 }] },
      ],
      inventory: {
        binding,
        complete: true,
        testIds: ['test-a', 'test-b', 'test-c'],
      },
      reports: [...reports].reverse(),
    });
    expect(result).toEqual(forward);
  });

  it('preserves canonical pair order, exact file paths, line boundaries, and separates single-test exposure from pair-only loss', () => {
    const binding = { repository, head };
    const changedFiles = [{ path: 'src/calc.ts', lines: [{ start: 1, end: 6 }] }];
    const reports = [
      lcov('z-test', 'SF:src/calc.ts\nDA:1,1\nDA:2,1\nDA:3,1\nDA:4,1\nDA:5,1\nend_of_record\n'),
      lcov('a-test', 'SF:src/calc.ts\nDA:2,1\nDA:3,1\nDA:4,1\nDA:5,0\nend_of_record\n'),
      lcov('m-test', 'SF:src/calc.ts\nDA:4,1\nDA:6,0\nend_of_record\n'),
    ];

    const result = buildTestpilotMinimumLossPairs({
      binding,
      changedFiles,
      inventory: { binding, complete: true, testIds: ['z-test', 'm-test', 'a-test'] },
      reports,
    });

    expect(result.files).toHaveLength(1);
    const file = result.files[0]!;
    expect(file.path).toBe('src/calc.ts');
    expect(file.singleTestRanges).toEqual([
      { start: 1, end: 1, testId: 'z-test' },
      { start: 5, end: 5, testId: 'z-test' },
    ]);
    expect(file.pairOnlyRanges).toEqual([{ start: 2, end: 3, testIds: ['a-test', 'z-test'] }]);
    expect(file.threeOrMoreContributorLineCount).toBe(1);
    expect(file.noHitRanges).toHaveLength(1);
    expect(file.noHitRanges[0]?.start).toBe(6);
    expect(file.noHitRanges[0]?.end).toBe(6);

    expect(result.byPair).toEqual([
      {
        testIds: ['a-test', 'z-test'],
        lineCount: 2,
        files: [
          {
            path: 'src/calc.ts',
            ranges: [{ start: 2, end: 3 }],
            lineCount: 2,
          },
        ],
      },
    ]);
    expect(result.summary).toEqual({
      changedLines: 6,
      coveredLines: 5,
      singleTestLines: 2,
      pairOnlyLines: 2,
      threeOrMoreContributorLines: 1,
      noHitLines: 1,
      observedPairCount: 1,
    });
  });

  it('bounds output to observed pairs without enumerating absent pairs', () => {
    const binding = { repository, head };
    const testIds = Array.from(
      { length: MINIMUM_LOSS_PAIRS_MAX_TESTS },
      (_, i) => `test-${String(i).padStart(2, '0')}`,
    );
    const changedFiles = [{ path: 'src/wide.ts', lines: [{ start: 1, end: 1 }] }];
    const reports = testIds.map((id) => {
      if (id === 'test-03' || id === 'test-42') {
        return lcov(id, 'SF:src/wide.ts\nDA:1,1\nend_of_record\n');
      }
      return lcov(id, 'SF:src/wide.ts\nDA:1,0\nend_of_record\n');
    });

    const result = buildTestpilotMinimumLossPairs({
      binding,
      changedFiles,
      inventory: { binding, complete: true, testIds },
      reports,
    });

    expect(result.summary.observedPairCount).toBe(1);
    expect(result.byPair).toHaveLength(1);
    expect(result.byPair[0]?.testIds).toEqual(['test-03', 'test-42']);
    expect(result.byPair[0]?.lineCount).toBe(1);
    expect(MINIMUM_LOSS_PAIRS_MAX_OBSERVED_PAIRS).toBe(2016);
    expect(MINIMUM_LOSS_PAIRS_MAX_RANGES).toBe(100_000);
  });

  it('returns zero observed pairs when no line has exactly two contributors', () => {
    const binding = { repository, head };
    const changedFiles = [{ path: 'src/none.ts', lines: [{ start: 1, end: 2 }] }];
    const reports = [
      lcov('t1', 'SF:src/none.ts\nDA:1,1\nDA:2,1\nend_of_record\n'),
      lcov('t2', 'SF:src/none.ts\nDA:2,1\nend_of_record\n'),
      lcov('t3', 'SF:src/none.ts\nDA:2,1\nend_of_record\n'),
    ];

    const result = buildTestpilotMinimumLossPairs({
      binding,
      changedFiles,
      inventory: { binding, complete: true, testIds: ['t1', 't2', 't3'] },
      reports,
    });

    expect(result.byPair).toEqual([]);
    expect(result.summary).toEqual({
      changedLines: 2,
      coveredLines: 2,
      singleTestLines: 1,
      pairOnlyLines: 0,
      threeOrMoreContributorLines: 1,
      noHitLines: 0,
      observedPairCount: 0,
    });
  });

  it('withholds exclusivity when inventory is incomplete or mismatched', () => {
    const binding = { repository, head };
    const changedFiles = [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }];
    const r1 = lcov('t1', 'SF:src/a.ts\nDA:1,1\nend_of_record\n');
    const r2 = lcov('t2', 'SF:src/a.ts\nDA:1,1\nend_of_record\n');

    expect(() =>
      buildTestpilotMinimumLossPairs({
        binding,
        changedFiles,
        inventory: { binding, complete: false, testIds: ['t1', 't2'] },
        reports: [r1, r2],
      }),
    ).toThrow(TestpilotIncompleteInventoryError);

    expect(() =>
      buildTestpilotMinimumLossPairs({
        binding,
        changedFiles,
        inventory: { binding, complete: true, testIds: ['t1', 't2'] },
        reports: [r1],
      }),
    ).toThrow(TestpilotIncompleteInventoryError);

    expect(() =>
      buildTestpilotMinimumLossPairs({
        binding,
        changedFiles,
        inventory: { binding, complete: true, testIds: ['t1'] },
        reports: [r1, r2],
      }),
    ).toThrow(TestpilotIncompleteInventoryError);
  });

  it('rejects binding mismatches, duplicate IDs, and excessive test counts', () => {
    const binding = { repository, head };
    const otherHead = 'b'.repeat(40);
    const changedFiles = [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }];
    const r1 = lcov('t1', 'SF:src/a.ts\nDA:1,1\nend_of_record\n');

    expect(() =>
      buildTestpilotMinimumLossPairs({
        binding,
        changedFiles,
        inventory: {
          binding: { repository, head: otherHead },
          complete: true,
          testIds: ['t1'],
        },
        reports: [r1],
      }),
    ).toThrow(TestpilotBindingMismatchError);

    expect(() =>
      buildTestpilotMinimumLossPairs({
        binding,
        changedFiles,
        inventory: { binding, complete: true, testIds: ['t1', 't1'] },
        reports: [r1],
      }),
    ).toThrow('invalid_input');

    expect(() =>
      buildTestpilotMinimumLossPairs({
        binding,
        changedFiles,
        inventory: {
          binding,
          complete: true,
          testIds: Array.from({ length: MINIMUM_LOSS_PAIRS_MAX_TESTS + 1 }, (_, i) => `t${i}`),
        },
        reports: [],
      }),
    ).toThrow('size_limit');
  });

  it('reads getter-backed bindings once and returns deeply frozen objects', () => {
    const binding = { repository, head };
    let headReads = 0;
    const getterBinding = {
      repository,
      get head() {
        headReads++;
        return headReads === 1 ? head : 'b'.repeat(40);
      },
    };
    const r1 = lcov('t1', 'SF:src/a.ts\nDA:1,1\nend_of_record\n');
    const r2 = lcov('t2', 'SF:src/a.ts\nDA:1,1\nend_of_record\n');

    const result = buildTestpilotMinimumLossPairs({
      binding: getterBinding,
      changedFiles: [{ path: 'src/a.ts', lines: [{ start: 1, end: 1 }] }],
      inventory: { binding, complete: true, testIds: ['t1', 't2'] },
      reports: [r1, r2],
    });

    expect(headReads).toBe(1);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.summary)).toBe(true);
    expect(Object.isFrozen(result.files)).toBe(true);
    expect(Object.isFrozen(result.byPair)).toBe(true);
    expect(Object.isFrozen(result.byPair[0])).toBe(true);
    expect(Object.isFrozen(result.byPair[0]?.testIds)).toBe(true);
    expect(Object.isFrozen(result.byPair[0]?.files)).toBe(true);
    expect(Object.isFrozen(result.singleTestExposure)).toBe(true);
  });
});
