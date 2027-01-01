import { describe, expect, it } from 'vitest';
import { buildTestpilotLineMap, type TestCoverageReport } from '../src/testpilot-line-map.js';
import { buildTestpilotCoveringTestSets } from '../src/testpilot-covering-test-sets.js';

const binding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };
const report = (testId: string, content: string): TestCoverageReport => ({
  binding,
  testId,
  attribution: 'per-test',
  format: 'lcov',
  provenance,
  bytes: Buffer.from(content),
});

describe('TestPilot covering test sets', () => {
  it('lists a test that covers every requested line', () => {
    const changes = [{ path: 'src/a.ts', lines: [{ start: 3, end: 5 }] }];
    const map = buildTestpilotLineMap(
      binding,
      changes,
      [report('test-all', 'SF:src/a.ts\nDA:3,1\nDA:4,1\nDA:5,1\nend_of_record\n')],
    );
    expect(
      buildTestpilotCoveringTestSets(map, changes, [
        { path: 'src/a.ts', lines: [{ start: 3, end: 5 }] },
      ]).selections[0]?.fullyCoveringTestIds,
    ).toEqual(['test-all']);
  });

  it('finds full and partial test sets from their union across a selected range', () => {
    const changes = [{ path: 'src/a.ts', lines: [{ start: 1, end: 8 }] }];
    const first = report('test-a', 'SF:src/a.ts\nDA:1,1\nDA:2,1\nend_of_record\n');
    const second = report('test-b', 'SF:src/a.ts\nDA:3,1\nDA:4,1\nend_of_record\n');
    const map = buildTestpilotLineMap(binding, changes, [second, first]);
    const result = buildTestpilotCoveringTestSets(map, changes, [
      { path: 'src/a.ts', lines: [{ start: 1, end: 4 }] },
    ]);

    expect(result.binding).toEqual(binding);
    expect(result.selections).toEqual([
      {
        path: 'src/a.ts',
        range: { start: 1, end: 4 },
        fullyCoveringTestIds: [],
        partiallyCoveringTestIds: ['test-a', 'test-b'],
        noCoverage: [],
        missingReportTestIds: [],
        explicitlyUncoveredTestIds: [],
        notInstrumentedTestIds: [],
      },
    ]);
    expect(
      buildTestpilotCoveringTestSets(
        buildTestpilotLineMap(binding, changes, [first, second]),
        changes,
        [{ path: 'src/a.ts', lines: [{ start: 1, end: 4 }] }],
      ),
    ).toEqual(result);
  });

  it('keeps disjoint hunks, files, no-coverage gaps, missing reports and explicit uncovered evidence distinct', () => {
    const changes = [
      { path: 'alpha.ts', lines: [{ start: 1, end: 2 }, { start: 5, end: 6 }] },
      { path: 'beta.ts', lines: [{ start: 1, end: 2 }] },
      { path: 'unreported.ts', lines: [{ start: 1, end: 2 }] },
    ];
    const coverage = report(
      'test-a',
      'SF:alpha.ts\nDA:1,1\nDA:2,0\nend_of_record\nSF:beta.ts\nDA:1,1\nend_of_record\n',
    );
    const map = buildTestpilotLineMap(binding, changes, [coverage]);
    const result = buildTestpilotCoveringTestSets(map, changes, [
      { path: 'alpha.ts', lines: [{ start: 1, end: 2 }, { start: 5, end: 6 }] },
      { path: 'beta.ts', lines: [{ start: 1, end: 2 }] },
      { path: 'unreported.ts', lines: [{ start: 1, end: 2 }] },
    ]);

    expect(result.selections).toEqual([
      {
        path: 'alpha.ts',
        range: { start: 1, end: 2 },
        fullyCoveringTestIds: [],
        partiallyCoveringTestIds: ['test-a'],
        noCoverage: [{ start: 2, end: 2 }],
        missingReportTestIds: [],
        explicitlyUncoveredTestIds: ['test-a'],
        notInstrumentedTestIds: [],
      },
      {
        path: 'alpha.ts',
        range: { start: 5, end: 6 },
        fullyCoveringTestIds: [],
        partiallyCoveringTestIds: [],
        noCoverage: [{ start: 5, end: 6 }],
        missingReportTestIds: ['test-a'],
        explicitlyUncoveredTestIds: [],
        notInstrumentedTestIds: ['test-a'],
      },
      {
        path: 'beta.ts',
        range: { start: 1, end: 2 },
        fullyCoveringTestIds: [],
        partiallyCoveringTestIds: ['test-a'],
        noCoverage: [{ start: 2, end: 2 }],
        missingReportTestIds: [],
        explicitlyUncoveredTestIds: [],
        notInstrumentedTestIds: ['test-a'],
      },
      {
        path: 'unreported.ts',
        range: { start: 1, end: 2 },
        fullyCoveringTestIds: [],
        partiallyCoveringTestIds: [],
        noCoverage: [{ start: 1, end: 2 }],
        missingReportTestIds: ['test-a'],
        explicitlyUncoveredTestIds: [],
        notInstrumentedTestIds: [],
      },
    ]);
  });

  it('rejects requested ranges outside the indexed changed hunks', () => {
    const changes = [{ path: 'a.ts', lines: [{ start: 2, end: 3 }, { start: 8, end: 9 }] }];
    const map = buildTestpilotLineMap(binding, changes, []);
    expect(() =>
      buildTestpilotCoveringTestSets(map, changes, [
        { path: 'a.ts', lines: [{ start: 2, end: 8 }] },
      ]),
    ).toThrow('invalid_changed_lines');
    expect(() =>
      buildTestpilotCoveringTestSets(map, changes, [{ path: 'other.ts', lines: [{ start: 1, end: 1 }] }]),
    ).toThrow('invalid_changed_lines');
  });
});
