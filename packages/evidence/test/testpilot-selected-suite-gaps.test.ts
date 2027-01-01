import { describe, expect, it } from 'vitest';
import {
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';
import { buildTestpilotSelectedSuiteGaps } from '../src/testpilot-selected-suite-gaps.js';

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

describe('TestPilot selected suite coverage gaps', () => {
  it('keeps surviving witnesses, jointly omitted witnesses and unobserved ranges distinct per file', () => {
    const changes = [
      { path: 'a.ts', lines: [{ start: 1, end: 6 }] },
      { path: 'b.ts', lines: [{ start: 1, end: 2 }] },
    ];
    const first = report('test-a', 'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\n');
    const second = report('test-b', 'SF:a.ts\nDA:2,1\nDA:3,1\nend_of_record\n');
    const third = report('test-c', 'SF:a.ts\nDA:3,1\nDA:4,1\nend_of_record\n');

    const result = buildTestpilotSelectedSuiteGaps(
      binding,
      changes,
      [third, first, second],
      ['test-a'],
    );
    expect(result.selectedTestIds).toEqual(['test-a']);
    expect(result.summary).toEqual({
      changedLines: 8,
      coveredLines: 4,
      selectedCoveredLines: 2,
      coveredOnlyByOmittedLines: 2,
      noPositiveObservationLines: 4,
    });
    expect(result.files).toEqual([
      {
        path: 'a.ts',
        coveredBySelected: [
          { start: 1, end: 1, testIds: ['test-a'] },
          { start: 2, end: 2, testIds: ['test-a', 'test-b'] },
        ],
        coveredOnlyByOmitted: [
          { start: 3, end: 3, testIds: ['test-b', 'test-c'] },
          { start: 4, end: 4, testIds: ['test-c'] },
        ],
        noPositiveObservation: [{ start: 5, end: 6 }],
      },
      {
        path: 'b.ts',
        coveredBySelected: [],
        coveredOnlyByOmitted: [],
        noPositiveObservation: [{ start: 1, end: 2 }],
      },
    ]);
  });

  it('handles empty and full selections, empty reports, partial instrumentation and empty changes', () => {
    const changes = [{ path: 'a.ts', lines: [{ start: 1, end: 4 }] }];
    const partial = report('test-a', 'SF:a.ts\nDA:1,1\nDA:3,0\nend_of_record\n');
    const second = report('test-b', 'SF:a.ts\nDA:2,1\nDA:4,1\nend_of_record\n');

    const empty = buildTestpilotSelectedSuiteGaps(binding, changes, [partial, second], []);
    expect(empty.files[0]).toEqual({
      path: 'a.ts',
      coveredBySelected: [],
      coveredOnlyByOmitted: [
        { start: 1, end: 1, testIds: ['test-a'] },
        { start: 2, end: 2, testIds: ['test-b'] },
        { start: 4, end: 4, testIds: ['test-b'] },
      ],
      noPositiveObservation: [{ start: 3, end: 3 }],
    });
    const full = buildTestpilotSelectedSuiteGaps(
      binding,
      changes,
      [partial, second],
      ['test-a', 'test-b'],
    );
    expect(full.files[0]?.coveredOnlyByOmitted).toEqual([]);
    expect(full.files[0]?.coveredBySelected).toHaveLength(3);
    expect(full.files[0]?.noPositiveObservation).toEqual([{ start: 3, end: 3 }]);
    expect(
      buildTestpilotSelectedSuiteGaps(binding, changes, [], []).files[0]?.noPositiveObservation,
    ).toEqual([{ start: 1, end: 4 }]);
    expect(buildTestpilotSelectedSuiteGaps(binding, [], [partial], ['test-a']).files).toEqual([]);
  });

  it('rejects unknown and duplicate selections and delegates mismatched heads and work limits', () => {
    const changes = [{ path: 'a.ts', lines: [{ start: 1, end: 1 }] }];
    const one = report('test-a', 'SF:a.ts\nDA:1,1\nend_of_record\n');
    expect(() => buildTestpilotSelectedSuiteGaps(binding, changes, [one], ['unknown'])).toThrow(
      'invalid_input',
    );
    expect(() =>
      buildTestpilotSelectedSuiteGaps(binding, changes, [one], ['test-a', 'test-a']),
    ).toThrow('invalid_input');
    expect(() =>
      buildTestpilotSelectedSuiteGaps(
        binding,
        changes,
        [{ ...one, binding: { ...binding, head: 'b'.repeat(40) } }],
        [],
      ),
    ).toThrow(TestpilotBindingMismatchError);

    const largeChange = [{ path: 'a.ts', lines: [{ start: 1, end: 20_000 }] }];
    const many = Array.from({ length: 51 }, (_, index) => report(`test-${index}`, ''));
    expect(() => buildTestpilotSelectedSuiteGaps(binding, largeChange, many, [])).toThrow(
      'size_limit',
    );
  });
});
