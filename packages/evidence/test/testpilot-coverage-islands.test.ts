import { describe, expect, it } from 'vitest';
import { NormalizationError } from '../src/sarif.js';
import { buildTestpilotCoverageIslands } from '../src/testpilot-coverage-islands.js';
import {
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';

const binding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };
const report = (
  testId: string,
  content: string,
  format: TestCoverageReport['format'] = 'lcov',
): TestCoverageReport => ({
  binding,
  testId,
  attribution: 'per-test',
  format,
  provenance,
  bytes: Buffer.from(content),
});

describe('testpilot coverage islands', () => {
  it('joins files through a bridge test and counts overlapping coverage once', () => {
    const changes = [
      { path: 'b.ts', lines: [{ start: 1, end: 4 }] },
      { path: 'a.ts', lines: [{ start: 1, end: 4 }] },
    ];
    const testA = report('test-a', 'SF:a.ts\nDA:1,1\nDA:2,3\nDA:3,0\nend_of_record\n');
    const bridge = report(
      'test-bridge',
      'SF:a.ts\nDA:2,1\nDA:3,1\nend_of_record\nSF:b.ts\nDA:1,2\nDA:2,1\nend_of_record\n',
    );
    const testB = report('test-b', 'SF:b.ts\nDA:2,1\nDA:4,1\nend_of_record\n');

    const forward = buildTestpilotCoverageIslands(binding, changes, [testA, bridge, testB]);
    const reversed = buildTestpilotCoverageIslands(binding, [...changes].reverse(), [
      testB,
      testA,
      bridge,
    ]);

    expect(reversed).toEqual(forward);
    expect(forward.binding).toEqual(binding);
    expect(forward.summary).toEqual({
      changedLines: 8,
      coveredLines: 6,
      changedFiles: 2,
      linkedFiles: 2,
      unlinkedFiles: 0,
      testsWithHits: 3,
      islands: 1,
    });
    expect(forward.islands).toEqual([
      {
        files: ['a.ts', 'b.ts'],
        testIds: ['test-a', 'test-b', 'test-bridge'],
        coveredLines: 6,
      },
    ]);
    expect(forward.unlinkedFiles).toEqual([]);
    expect(Object.isFrozen(forward)).toBe(true);
    expect(Object.isFrozen(forward.binding)).toBe(true);
    expect(Object.isFrozen(forward.islands)).toBe(true);
    expect(Object.isFrozen(forward.islands[0])).toBe(true);
    expect(Object.isFrozen(forward.islands[0]?.files)).toBe(true);
    expect(Object.isFrozen(forward.islands[0]?.testIds)).toBe(true);
    expect(Object.isFrozen(forward.unlinkedFiles)).toBe(true);
  });

  it('keeps disjoint suites and identical line numbers in different paths separate', () => {
    const changes = [
      { path: 'alpha.ts', lines: [{ start: 1, end: 3 }] },
      { path: 'beta.ts', lines: [{ start: 1, end: 3 }] },
      { path: 'gamma.ts', lines: [{ start: 1, end: 3 }] },
    ];
    const alphaTest = report('test-alpha', 'SF:alpha.ts\nDA:1,1\nDA:2,1\nDA:3,1\nend_of_record\n');
    const betaTest = report('test-beta', 'SF:beta.ts\nDA:1,1\nDA:2,1\nDA:3,1\nend_of_record\n');
    const gammaTest = report('test-gamma', 'SF:gamma.ts\nDA:2,4\nend_of_record\n');

    const result = buildTestpilotCoverageIslands(binding, changes, [
      gammaTest,
      alphaTest,
      betaTest,
    ]);

    expect(result.summary).toEqual({
      changedLines: 9,
      coveredLines: 7,
      changedFiles: 3,
      linkedFiles: 3,
      unlinkedFiles: 0,
      testsWithHits: 3,
      islands: 3,
    });
    expect(result.islands).toEqual([
      { files: ['alpha.ts'], testIds: ['test-alpha'], coveredLines: 3 },
      { files: ['beta.ts'], testIds: ['test-beta'], coveredLines: 3 },
      { files: ['gamma.ts'], testIds: ['test-gamma'], coveredLines: 1 },
    ]);
    expect(result.unlinkedFiles).toEqual([]);
  });

  it('does not connect groups with zero-hit records and lists files lacking positive edges', () => {
    const changes = [
      { path: 'a.ts', lines: [{ start: 1, end: 2 }] },
      { path: 'b.ts', lines: [{ start: 1, end: 2 }] },
      { path: 'zero-only.ts', lines: [{ start: 1, end: 2 }] },
      { path: 'unreported.ts', lines: [{ start: 1, end: 1 }] },
    ];
    const hitA = report('test-a', 'SF:a.ts\nDA:1,1\nend_of_record\n');
    const hitB = report('test-b', 'SF:b.ts\nDA:1,1\nend_of_record\n');
    const zeroBridge = report(
      'test-zero',
      [
        'SF:a.ts',
        'DA:1,0',
        'DA:2,0',
        'end_of_record',
        'SF:b.ts',
        'DA:1,0',
        'DA:2,0',
        'end_of_record',
        'SF:zero-only.ts',
        'DA:1,0',
        'DA:2,0',
        'end_of_record',
      ].join('\n'),
    );

    const result = buildTestpilotCoverageIslands(binding, changes, [zeroBridge, hitB, hitA]);

    expect(result.summary).toEqual({
      changedLines: 7,
      coveredLines: 2,
      changedFiles: 4,
      linkedFiles: 2,
      unlinkedFiles: 2,
      testsWithHits: 2,
      islands: 2,
    });
    expect(result.islands).toEqual([
      { files: ['a.ts'], testIds: ['test-a'], coveredLines: 1 },
      { files: ['b.ts'], testIds: ['test-b'], coveredLines: 1 },
    ]);
    expect(result.unlinkedFiles).toEqual(['unreported.ts', 'zero-only.ts']);
  });

  it('ignores positive hits outside changed lines', () => {
    const changes = [
      { path: 'a.ts', lines: [{ start: 10, end: 12 }] },
      { path: 'b.ts', lines: [{ start: 10, end: 12 }] },
    ];
    const outsideBridge = report(
      'test-outside',
      'SF:a.ts\nDA:1,5\nDA:10,0\nend_of_record\nSF:b.ts\nDA:1,5\nDA:11,0\nend_of_record\n',
    );
    const onlyA = report('test-a', 'SF:a.ts\nDA:10,1\nend_of_record\n');

    const result = buildTestpilotCoverageIslands(binding, changes, [outsideBridge, onlyA]);

    expect(result.summary).toEqual({
      changedLines: 6,
      coveredLines: 1,
      changedFiles: 2,
      linkedFiles: 1,
      unlinkedFiles: 1,
      testsWithHits: 1,
      islands: 1,
    });
    expect(result.islands).toEqual([{ files: ['a.ts'], testIds: ['test-a'], coveredLines: 1 }]);
    expect(result.unlinkedFiles).toEqual(['b.ts']);
  });

  it('handles sparse LCOV and equivalent Cobertura inputs identically', () => {
    const changes = [
      { path: 'src/a.ts', lines: [{ start: 1, end: 5 }] },
      { path: 'src/b.ts', lines: [{ start: 1, end: 5 }] },
    ];
    const lcov = report(
      'test-shared',
      'SF:src/a.ts\nDA:1,1\nDA:3,0\nDA:5,2\nend_of_record\nSF:src/b.ts\nDA:2,1\nend_of_record\n',
      'lcov',
    );
    const cobertura = report(
      'test-shared',
      [
        '<coverage><packages><package><classes>',
        '<class filename="src/a.ts"><lines>',
        '<line number="1" hits="1"/>',
        '<line number="3" hits="0"/>',
        '<line number="5" hits="2"/>',
        '</lines></class>',
        '<class filename="src/b.ts"><lines>',
        '<line number="2" hits="1"/>',
        '</lines></class>',
        '</classes></package></packages></coverage>',
      ].join(''),
      'cobertura-xml',
    );

    const fromLcov = buildTestpilotCoverageIslands(binding, changes, [lcov]);
    const fromCobertura = buildTestpilotCoverageIslands(binding, changes, [cobertura]);

    expect(fromCobertura).toEqual(fromLcov);
    expect(fromLcov.islands).toEqual([
      { files: ['src/a.ts', 'src/b.ts'], testIds: ['test-shared'], coveredLines: 3 },
    ]);
  });

  it('handles empty reports and empty changed files without inventing links', () => {
    const changes = [
      { path: 'z.ts', lines: [{ start: 1, end: 2 }] },
      { path: 'a.ts', lines: [{ start: 1, end: 3 }] },
    ];

    expect(buildTestpilotCoverageIslands(binding, changes, [])).toEqual({
      binding,
      summary: {
        changedLines: 5,
        coveredLines: 0,
        changedFiles: 2,
        linkedFiles: 0,
        unlinkedFiles: 2,
        testsWithHits: 0,
        islands: 0,
      },
      islands: [],
      unlinkedFiles: ['a.ts', 'z.ts'],
    });

    expect(buildTestpilotCoverageIslands(binding, [], [])).toEqual({
      binding,
      summary: {
        changedLines: 0,
        coveredLines: 0,
        changedFiles: 0,
        linkedFiles: 0,
        unlinkedFiles: 0,
        testsWithHits: 0,
        islands: 0,
      },
      islands: [],
      unlinkedFiles: [],
    });
  });

  it('computes unique covered line counts for large ranges without expanding lines', () => {
    const changes = [{ path: 'big.ts', lines: [{ start: 1, end: 200_000 }] }];
    const cobertura = report(
      'test-big',
      [
        '<coverage><packages><package><classes>',
        '<class filename="big.ts"><lines>',
        '<line number="1" hits="1"/>',
        '<line number="200000" hits="1"/>',
        '</lines></class>',
        '</classes></package></packages></coverage>',
      ].join(''),
      'cobertura-xml',
    );

    const result = buildTestpilotCoverageIslands(binding, changes, [cobertura]);
    expect(result.summary.changedLines).toBe(200_000);
    expect(result.summary.coveredLines).toBe(2);
    expect(result.islands).toEqual([{ files: ['big.ts'], testIds: ['test-big'], coveredLines: 2 }]);
  });

  it('rejects mismatched bindings, invalid attribution, duplicate test ids and malformed inputs', () => {
    const changes = [{ path: 'a.ts', lines: [{ start: 1, end: 1 }] }];
    const valid = report('test-a', 'SF:a.ts\nDA:1,1\nend_of_record\n');
    const staleHead: TestCoverageReport = {
      ...valid,
      binding: { ...binding, head: 'b'.repeat(40) },
    };
    const otherRepo: TestCoverageReport = {
      ...valid,
      binding: { ...binding, repository: 'other/repo' },
    };

    expect(() => buildTestpilotCoverageIslands(binding, changes, [staleHead])).toThrow(
      TestpilotBindingMismatchError,
    );
    expect(() => buildTestpilotCoverageIslands(binding, changes, [otherRepo])).toThrow(
      TestpilotBindingMismatchError,
    );
    expect(() =>
      buildTestpilotCoverageIslands({ repository: 'bad', head: 'a'.repeat(40) }, changes, [valid]),
    ).toThrow(NormalizationError);
    expect(() =>
      buildTestpilotCoverageIslands(binding, changes, [
        { ...valid, attribution: 'merged' as 'per-test' },
      ]),
    ).toThrow(NormalizationError);
    expect(() => buildTestpilotCoverageIslands(binding, changes, [valid, valid])).toThrow(
      NormalizationError,
    );
    expect(() =>
      buildTestpilotCoverageIslands(binding, changes, [
        report('test-bad', 'SF:a.ts\nDA:not-a-number,1\nend_of_record\n'),
      ]),
    ).toThrow(NormalizationError);
  });
});
