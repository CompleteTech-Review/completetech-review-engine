import { describe, expect, it } from 'vitest';
import { buildTestpilotLineMap, type TestCoverageReport } from '../src/testpilot-line-map.js';

const binding = { repository: 'org/repo', head: 'a'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };
const changes = [
  { path: 'a.ts', lines: [{ start: 1, end: 4 }] },
  { path: 'b.ts', lines: [{ start: 1, end: 1 }] },
  { path: 'missing.ts', lines: [{ start: 1, end: 1 }] },
];
const report = (testId: string, content: string): TestCoverageReport => ({
  binding,
  testId,
  attribution: 'per-test',
  format: 'lcov',
  provenance,
  bytes: Buffer.from(content),
});
const first = report('test-a', 'SF:a.ts\nDA:1,1\nDA:2,1\nDA:3,0\nend_of_record\n');
const second = report(
  'test-b',
  'SF:a.ts\nDA:2,1\nDA:3,1\nend_of_record\nSF:b.ts\nDA:1,1\nend_of_record\n',
);

describe('per-test changed line map', () => {
  it('preserves overlap, missing files, uncovered and uninstrumented ranges deterministically', () => {
    const result = buildTestpilotLineMap(binding, changes, [second, first]);
    expect(result).toEqual(buildTestpilotLineMap(binding, changes, [first, second]));
    expect(result.summary).toEqual({ changedLines: 6, coveredLines: 4 });
    expect(result.files[0]).toEqual({
      path: 'a.ts',
      covered: [
        { start: 1, end: 1, testIds: ['test-a'] },
        { start: 2, end: 2, testIds: ['test-a', 'test-b'] },
        { start: 3, end: 3, testIds: ['test-b'] },
      ],
      reports: [
        {
          testId: 'test-a',
          reported: true,
          uncovered: [{ start: 3, end: 3 }],
          notInstrumented: [{ start: 4, end: 4 }],
        },
        {
          testId: 'test-b',
          reported: true,
          uncovered: [],
          notInstrumented: [
            { start: 1, end: 1 },
            { start: 4, end: 4 },
          ],
        },
      ],
    });
    expect(result.files[1]?.covered).toEqual([{ start: 1, end: 1, testIds: ['test-b'] }]);
    expect(result.files[1]?.reports[0]).toEqual({
      testId: 'test-a',
      reported: false,
      uncovered: [],
      notInstrumented: [],
    });
    expect(result.files[2]?.reports.every((r) => !r.reported)).toBe(true);
    expect(buildTestpilotLineMap(binding, changes, []).files[0]?.reports).toEqual([]);
  });
  it('accepts independently attributed Cobertura', () => {
    const xml =
      '<coverage><packages><package><classes><class filename="a.ts"><lines><line number="1" hits="1"/></lines></class></classes></package></packages></coverage>';
    const result = buildTestpilotLineMap(binding, changes, [
      { ...first, format: 'cobertura-xml', bytes: Buffer.from(xml) },
    ]);
    expect(result.files[0]?.covered[0]?.testIds).toEqual(['test-a']);
  });
  it('rejects stale bindings, duplicate or untrusted identities and aggregate reports', () => {
    for (const reports of [
      [{ ...first, binding: { ...binding, head: 'b'.repeat(40) } }],
      [{ ...first, binding: { ...binding, repository: 'other/repo' } }],
      [first, first],
      [{ ...first, testId: '' }],
      [{ ...first, attribution: 'aggregate' }],
    ])
      expect(() =>
        buildTestpilotLineMap(binding, changes, reports as TestCoverageReport[]),
      ).toThrow();
  });
  it('rejects excessive inputs and malformed ranges before normalization', () => {
    expect(() => buildTestpilotLineMap(binding, changes, Array(65).fill(first))).toThrow();
    expect(() =>
      buildTestpilotLineMap(
        binding,
        [{ path: 'a.ts', lines: [{ start: 1, end: 200001 }] }],
        [first],
      ),
    ).toThrow();
    expect(() =>
      buildTestpilotLineMap(
        binding,
        [
          {
            path: 'a.ts',
            lines: [{ start: Number.MAX_SAFE_INTEGER, end: Number.MAX_SAFE_INTEGER }],
          },
        ],
        [first],
      ),
    ).toThrow();
    expect(() =>
      buildTestpilotLineMap(binding, changes, [
        { ...first, bytes: Buffer.alloc(16 * 1024 * 1024 + 1) },
      ]),
    ).toThrow();
  });
});
