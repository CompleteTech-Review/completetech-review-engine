import { describe, expect, it } from 'vitest';
import type { LineRange } from '../src/changed-lines.js';
import type { TestCoverageReport } from '../src/testpilot-line-map.js';
import {
  buildTestpilotCoverageHandoffs,
  type TestpilotSourceSpanMapping,
} from '../src/testpilot-coverage-handoffs.js';

const previousBinding = { repository: 'org/repo', head: 'a'.repeat(40) };
const currentBinding = { repository: 'org/repo', head: 'b'.repeat(40) };
const provenance = { toolName: 'coverage', toolVersion: '1', tier: 1 as const };
const report = (
  binding: typeof previousBinding,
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
const coverage = (path: string, ranges: readonly LineRange[]) =>
  `SF:${path}\n${ranges.map(({ start, end }) => Array.from({ length: end - start + 1 }, (_, i) => `DA:${start + i},1`).join('\n')).join('\n')}\nend_of_record\n`;
const mapping = (
  previousPath: string,
  previous: LineRange,
  currentPath = previousPath,
  current = previous,
): TestpilotSourceSpanMapping => ({
  previous: { path: previousPath, ...previous },
  current: { path: currentPath, ...current },
});
const build = (
  mappings: readonly TestpilotSourceSpanMapping[],
  previousReports: readonly TestCoverageReport[],
  currentReports: readonly TestCoverageReport[],
) =>
  buildTestpilotCoverageHandoffs({
    previous: { binding: previousBinding, reports: previousReports },
    current: { binding: currentBinding, reports: currentReports },
    mappings,
  });

describe('TestPilot coverage handoffs', () => {
  it('finds disjoint responsibility over shifted and partially overlapping spans', () => {
    const result = build(
      [mapping('src/a.ts', { start: 10, end: 16 }, 'src/a.ts', { start: 30, end: 36 })],
      [report(previousBinding, 'old', coverage('src/a.ts', [{ start: 10, end: 14 }]))],
      [report(currentBinding, 'new', coverage('src/a.ts', [{ start: 32, end: 36 }]))],
    );
    expect(result.handoffs).toEqual([
      {
        previous: { path: 'src/a.ts', start: 12, end: 14 },
        current: { path: 'src/a.ts', start: 32, end: 34 },
        previousTestIds: ['old'],
        currentTestIds: ['new'],
      },
    ]);
    expect(result.handoffLines).toBe(3);
  });

  it('keeps shared responsibility, one-sided coverage, and uncovered ranges out; merges adjacent equal results', () => {
    const prev = [
      report(
        previousBinding,
        'old',
        coverage('a.ts', [
          { start: 1, end: 2 },
          { start: 5, end: 6 },
        ]),
      ),
      report(previousBinding, 'shared', coverage('a.ts', [{ start: 2, end: 2 }])),
    ];
    const curr = [
      report(
        currentBinding,
        'new',
        coverage('a.ts', [
          { start: 1, end: 2 },
          { start: 5, end: 6 },
        ]),
      ),
      report(currentBinding, 'shared', coverage('a.ts', [{ start: 2, end: 2 }])),
    ];
    const result = build([mapping('a.ts', { start: 1, end: 8 })], prev, curr);
    expect(result.handoffs).toEqual([
      {
        previous: { path: 'a.ts', start: 1, end: 1 },
        current: { path: 'a.ts', start: 1, end: 1 },
        previousTestIds: ['old'],
        currentTestIds: ['new'],
      },
      {
        previous: { path: 'a.ts', start: 5, end: 6 },
        current: { path: 'a.ts', start: 5, end: 6 },
        previousTestIds: ['old'],
        currentTestIds: ['new'],
      },
    ]);
  });

  it('accepts mixed LCOV and Cobertura and orders output deterministically', () => {
    const cobertura =
      '<coverage><packages><package><classes><class filename="a.ts"><lines><line number="1" hits="1"/><line number="2" hits="1"/></lines></class></classes></package></packages></coverage>';
    const prev = [
      report(previousBinding, 'z-old', coverage('a.ts', [{ start: 1, end: 2 }])),
      report(previousBinding, 'a-old', coverage('a.ts', [{ start: 1, end: 2 }])),
    ];
    const curr = [report(currentBinding, 'z-new', cobertura, 'cobertura-xml')];
    const args = [mapping('a.ts', { start: 1, end: 2 }), mapping('b.ts', { start: 1, end: 2 })];
    const a = build(args, prev, curr);
    const b = build([...args].reverse(), [...prev].reverse(), [...curr].reverse());
    expect(a).toEqual(b);
    expect(a.handoffs[0]?.previousTestIds).toEqual(['a-old', 'z-old']);
  });

  it('coalesces adjacent mappings when both identity sets stay identical', () => {
    const result = build(
      [mapping('a.ts', { start: 1, end: 2 }), mapping('a.ts', { start: 3, end: 4 })],
      [report(previousBinding, 'old', coverage('a.ts', [{ start: 1, end: 4 }]))],
      [report(currentBinding, 'new', coverage('a.ts', [{ start: 1, end: 4 }]))],
    );
    expect(result.handoffs).toEqual([
      {
        previous: { path: 'a.ts', start: 1, end: 4 },
        current: { path: 'a.ts', start: 1, end: 4 },
        previousTestIds: ['old'],
        currentTestIds: ['new'],
      },
    ]);
  });

  it('rejects ambiguous and unequal mappings and head binding mismatches', () => {
    const r = report(previousBinding, 'old', coverage('a.ts', [{ start: 1, end: 4 }]));
    const c = report(currentBinding, 'new', coverage('a.ts', [{ start: 1, end: 4 }]));
    expect(() =>
      build(
        [mapping('a.ts', { start: 1, end: 3 }), mapping('a.ts', { start: 3, end: 4 })],
        [r],
        [c],
      ),
    ).toThrow('invalid_input');
    expect(() =>
      build([mapping('a.ts', { start: 1, end: 3 }, 'a.ts', { start: 1, end: 2 })], [r], [c]),
    ).toThrow('invalid_input');
    expect(() =>
      build(
        [mapping('a.ts', { start: 1, end: 4 })],
        [r],
        [
          report(
            { ...currentBinding, head: 'c'.repeat(40) },
            'new',
            coverage('a.ts', [{ start: 1, end: 4 }]),
          ),
        ],
      ),
    ).toThrow();
  });

  it('intersects large compressed ranges without expanding the comparison', () => {
    const end = 100_000;
    const result = build(
      [mapping('a.ts', { start: 1, end }, 'a.ts', { start: 500_001, end: 600_000 })],
      [report(previousBinding, 'old', 'SF:a.ts\nDA:1,1\nend_of_record\n')],
      [report(currentBinding, 'new', 'SF:a.ts\nDA:500001,1\nend_of_record\n')],
    );
    expect(result.handoffs).toEqual([
      {
        previous: { path: 'a.ts', start: 1, end: 1 },
        current: { path: 'a.ts', start: 500_001, end: 500_001 },
        previousTestIds: ['old'],
        currentTestIds: ['new'],
      },
    ]);
  });
});
