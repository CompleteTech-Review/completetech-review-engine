import { describe, expect, it } from 'vitest';
import {
  buildTestpilotLineMap,
  TestpilotBindingMismatchError,
  type TestCoverageReport,
} from '../src/testpilot-line-map.js';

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
  it('snapshots getter-backed bindings without copying metadata', () => {
    class GetterBinding {
      readonly metadata = 'not part of the binding';
      repositoryReads = 0;
      headReads = 0;
      get repository() {
        this.repositoryReads++;
        return this.repositoryReads === 1 ? binding.repository : 'other/repo';
      }
      get head() {
        this.headReads++;
        return this.headReads === 1 ? binding.head : 'b'.repeat(40);
      }
    }
    const input = new GetterBinding();
    const reportBinding = new GetterBinding();
    const result = buildTestpilotLineMap(input, changes, [{ ...first, binding: reportBinding }]);
    expect(result.binding).toEqual(binding);
    expect([input.repositoryReads, input.headReads]).toEqual([1, 1]);
    expect([reportBinding.repositoryReads, reportBinding.headReads]).toEqual([1, 1]);
  });
  it('reads each report binding only once', () => {
    let reads = 0;
    const changing = {
      ...first,
      get binding() {
        reads++;
        return reads === 1
          ? { repository: binding.repository, head: 'b'.repeat(40) }
          : { repository: 'other/repo', head: binding.head };
      },
    };
    expect(() => buildTestpilotLineMap(binding, changes, [changing])).toThrow();
    expect(reads).toBe(1);
  });
  it('distinguishes valid mismatched report bindings from malformed data', () => {
    for (const mismatch of [
      { ...binding, head: 'b'.repeat(40) },
      { ...binding, repository: 'other/repo' },
    ])
      expect(() =>
        buildTestpilotLineMap(binding, changes, [{ ...first, binding: mismatch }]),
      ).toThrow(TestpilotBindingMismatchError);
    try {
      buildTestpilotLineMap(binding, changes, [{ ...first, binding: { ...binding, head: 'bad' } }]);
      throw new Error('expected invalid data');
    } catch (error) {
      expect(error).not.toBeInstanceOf(TestpilotBindingMismatchError);
      expect(error).toMatchObject({ reason: 'invalid_input' });
    }
  });
  it('uses the validated report entries, IDs and buffers throughout', () => {
    const a = report('a', 'SF:a.ts\nDA:1,1\nDA:2,1\nend_of_record\n');
    const b = report('b', 'SF:a.ts\nDA:2,1\nDA:3,1\nend_of_record\n');
    let entryReads = 0;
    let idReads = 0;
    let byteReads = 0;
    const changing = {
      ...b,
      get testId() {
        return ++idReads === 1 ? 'b' : 'a';
      },
      get bytes() {
        return ++byteReads === 1 ? b.bytes : Buffer.alloc(16 * 1024 * 1024);
      },
    };
    const reports = [a, changing];
    Object.defineProperty(reports, 1, {
      get() {
        return ++entryReads === 1 ? changing : a;
      },
    });
    const result = buildTestpilotLineMap(binding, changes, reports);
    expect([entryReads, idReads, byteReads]).toEqual([1, 1, 1]);
    expect(result.files[0]?.covered).toEqual([
      { start: 1, end: 1, testIds: ['a'] },
      { start: 2, end: 2, testIds: ['a', 'b'] },
      { start: 3, end: 3, testIds: ['b'] },
    ]);
  });
  it('counts the actual buffer size against the remaining report budget', () => {
    const bytes = Buffer.alloc(16 * 1024 * 1024, '#');
    bytes.set(second.bytes);
    Object.defineProperty(bytes, 'byteLength', { value: 1 });
    const large = { ...second, bytes };
    expect(buildTestpilotLineMap(binding, changes, [large]).summary.coveredLines).toBe(3);
    expect(() => buildTestpilotLineMap(binding, changes, [first, large])).toThrow('size_limit');
  });
  it('uses the first path and lines from a changed file', () => {
    let paths = 0;
    let lines = 0;
    const file = {
      get path() {
        return ++paths === 1 ? 'a.ts' : 'b.ts';
      },
      get lines() {
        return [{ start: 1, end: ++lines }];
      },
    };
    const result = buildTestpilotLineMap(
      binding,
      [file],
      [report('b', 'SF:b.ts\nDA:1,1\nend_of_record\n')],
    );
    expect(result.files[0]?.path).toBe('a.ts');
    expect(result.summary).toEqual({ changedLines: 1, coveredLines: 0 });
    expect([paths, lines]).toEqual([1, 1]);
  });
  it('counts only the validated range endpoints even without reports', () => {
    let starts = 0;
    let ends = 0;
    const range = {
      get start() {
        return ++starts === 1 ? 1 : 2;
      },
      get end() {
        return ++ends <= 2 ? 2 : -1;
      },
    };
    const result = buildTestpilotLineMap(binding, [{ path: 'a.ts', lines: [range] }], []);
    expect(result.summary.changedLines).toBe(2);
    expect([starts, ends]).toEqual([1, 1]);
  });
  it('visits only the files and ranges counted against the input limits', () => {
    const lines = [{ start: 1, end: 1 }];
    const files = [{ path: 'a.ts', lines }];
    Object.defineProperty(lines, 0, {
      get() {
        lines.push({ start: 2, end: 2 });
        files.push({ path: 'b.ts', lines: [] });
        return { start: 1, end: 1 };
      },
    });
    const result = buildTestpilotLineMap(binding, files, []);
    expect(result.summary.changedLines).toBe(1);
    expect(result.files).toHaveLength(1);
  });
  it('copies each report before another getter reuses its buffer', () => {
    const scratch = Buffer.alloc(64);
    const shared = (testId: string, line: number): TestCoverageReport => ({
      ...first,
      testId,
      get bytes() {
        const length = scratch.write(`SF:a.ts\nDA:${line},1\nend_of_record\n`);
        return scratch.subarray(0, length);
      },
    });
    const a = shared('a', 1);
    const b = shared('b', 2);
    for (const reports of [
      [a, b],
      [b, a],
    ]) {
      expect(buildTestpilotLineMap(binding, changes, reports).files[0]?.covered).toEqual([
        { start: 1, end: 1, testIds: ['a'] },
        { start: 2, end: 2, testIds: ['b'] },
      ]);
    }
  });
  it('validates the original provenance when later reports reuse it', () => {
    const shared = { ...provenance, toolName: '' };
    const later = {
      ...second,
      get provenance() {
        shared.toolName = 'coverage';
        return shared;
      },
    };
    expect(() =>
      buildTestpilotLineMap(binding, changes, [{ ...first, provenance: shared }, later]),
    ).toThrow('invalid_provenance');
  });
  it('shares the association limit across all emitted range types and files', () => {
    const odd = Array.from({ length: 50_000 }, (_, i) => `DA:${2 * i + 1},0`).join('\n');
    const input = report('a', `SF:a.ts\n${odd}\nend_of_record\nSF:b.ts\nDA:1,1\nend_of_record\n`);
    const build = (end: number) =>
      buildTestpilotLineMap(
        binding,
        [
          { path: 'a.ts', lines: [{ start: 1, end }] },
          { path: 'b.ts', lines: [{ start: 1, end: 1 }] },
          { path: 'missing.ts', lines: [{ start: 1, end: 1 }] },
        ],
        [input],
      );
    const result = build(99_999);
    expect(result.files[0]?.reports[0]?.uncovered).toHaveLength(50_000);
    expect(result.files[0]?.reports[0]?.notInstrumented).toHaveLength(49_999);
    expect(result.summary.coveredLines).toBe(1);
    expect(() => build(100_000)).toThrow('size_limit');
  });
  it('normalizes against the indexed changed files, even when an input entry changes', () => {
    const files = [{ path: 'a.ts', lines: [{ start: 1, end: 1 }] }];
    let reads = 0;
    Object.defineProperty(files, 0, {
      get() {
        return ++reads === 1
          ? { path: 'a.ts', lines: [{ start: 1, end: 1 }] }
          : { path: 'b.ts', lines: [{ start: 1, end: 1 }] };
      },
    });
    const result = buildTestpilotLineMap(binding, files, [
      report('b', 'SF:b.ts\nDA:1,1\nend_of_record\n'),
    ]);
    expect(reads).toBe(1);
    expect(result.files[0]?.path).toBe('a.ts');
    expect(result.files[0]?.covered).toEqual([]);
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
  it.each([5.5, -1, NaN, Number.MAX_SAFE_INTEGER + 1])(
    'rejects an invalid report count of %s before calculating work',
    (length) => {
      const entries = Array.from({ length: 6 }, (_, i) => ({ ...first, testId: `test-${i}` }));
      const reports = new Proxy(entries, {
        get(target, key) {
          return key === 'length' ? length : Reflect.get(target, key);
        },
      });
      const files = [{ path: 'missing.ts', lines: [{ start: 1, end: 180_000 }] }];
      expect(() => buildTestpilotLineMap(binding, files, reports)).toThrow('invalid_input');
    },
  );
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
