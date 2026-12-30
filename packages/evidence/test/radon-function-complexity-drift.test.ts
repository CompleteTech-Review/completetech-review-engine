import { describe, expect, it } from 'vitest';
import {
  compareRadonFunctionComplexity,
  type RadonFunctionReference,
} from '../src/radon-function-complexity-drift.js';
import type { RadonComplexityInput } from '../src/radon-complexity-evidence.js';

const fn = (name: string, line: number, endLine: number, complexity: number) => ({
  name,
  line,
  column: 0,
  endLine,
  endColumn: 8,
  complexity,
});
const report = (
  version: string,
  observations: ReturnType<typeof fn>[],
  path = 'src/a.py',
): RadonComplexityInput => ({
  radonVersion: version,
  reviewedFiles: [path],
  changedFiles: [],
  threshold: 100,
  reports: [{ path, status: 'measured' as const, observations }],
});
const ref = (
  path: string,
  name: string,
  line: number,
  endLine: number,
): RadonFunctionReference => ({ path, name, line, column: 0, endLine, endColumn: 8 });
const compare = (
  before: RadonComplexityInput,
  after: RadonComplexityInput,
  correspondence: {
    identity: string;
    before: RadonFunctionReference | null;
    after: RadonFunctionReference | null;
  }[],
) => compareRadonFunctionComplexity({ before, after, correspondence });

describe('Radon function complexity drift', () => {
  it('pairs nested same-name methods by explicit spans after line movement', () => {
    const before = report('6.0.1', [fn('run', 2, 8, 5), fn('run', 12, 18, 2)]);
    const after = report('6.0.1', [fn('run', 20, 26, 7), fn('run', 30, 36, 0)]);
    expect(
      compare(before, after, [
        {
          identity: 'outer.run',
          before: ref('src/a.py', 'run', 2, 8),
          after: ref('src/a.py', 'run', 20, 26),
        },
        {
          identity: 'inner.run',
          before: ref('src/a.py', 'run', 12, 18),
          after: ref('src/a.py', 'run', 30, 36),
        },
      ]),
    ).toMatchObject({
      status: 'complete',
      evidenceLevel: 'static_tool',
      functions: [
        { identity: 'inner.run', before: 2, after: 0, change: -2 },
        { identity: 'outer.run', before: 5, after: 7, change: 2 },
      ],
    });
  });

  it('attributes an increase even when another matched function improves equally', () => {
    const before = report('6.0.1', [fn('grow', 1, 4, 3), fn('shrink', 6, 9, 8)]);
    const after = report('6.0.1', [fn('grow', 11, 14, 5), fn('shrink', 16, 19, 6)]);
    expect(
      compare(before, after, [
        {
          identity: 'grow',
          before: ref('src/a.py', 'grow', 1, 4),
          after: ref('src/a.py', 'grow', 11, 14),
        },
        {
          identity: 'shrink',
          before: ref('src/a.py', 'shrink', 6, 9),
          after: ref('src/a.py', 'shrink', 16, 19),
        },
      ]).functions.map(({ identity, change }) => [identity, change]),
    ).toEqual([
      ['grow', 2],
      ['shrink', -2],
    ]);
  });

  it('does not attribute an untouched high score as drift', () => {
    const before = report('6.0.1', [fn('stable', 1, 4, 99)]);
    const after = report('6.0.1', [fn('stable', 1, 4, 99)]);
    expect(
      compare(before, after, [
        {
          identity: 'stable',
          before: ref('src/a.py', 'stable', 1, 4),
          after: ref('src/a.py', 'stable', 1, 4),
        },
      ]).functions[0]?.change,
    ).toBe(0);
  });

  it('marks parsing failures incomplete and rejects incompatible versions and conflicting correspondence', () => {
    const base = report('6.0.1', [fn('f', 1, 2, 1)]);
    const error = {
      ...base,
      reports: [{ path: 'src/a.py', status: 'parsing_error' as const, error: 'bad input' }],
    };
    expect(compare(error, base, []).status).toBe('incomplete');
    expect(() => compare(base, report('6.0.2', [fn('f', 1, 2, 1)]), [])).toThrow(
      'incompatible Radon reports',
    );
    const one = ref('src/a.py', 'f', 1, 2);
    expect(() =>
      compare(base, base, [
        { identity: 'a', before: one, after: one },
        { identity: 'b', before: one, after: one },
      ]),
    ).toThrow('conflicting Radon function correspondence');
  });
});
